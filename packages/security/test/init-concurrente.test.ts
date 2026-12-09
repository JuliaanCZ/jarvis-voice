import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fileLock } from '../src/init-lock.js';
import { KeyUnavailableError } from '../src/key-provider.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CHILD = fileURLToPath(new URL('./fixtures/init-child.ts', import.meta.url));

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jarvis init '));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Outcome {
  resultado?: 'creada' | 'existente';
  error?: string;
}

function child(storeFile: string, lockFile: string): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      ['--conditions=jarvis-source', '--import', 'tsx', CHILD, storeFile, lockFile, '400'],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let out = '';
    let err = '';
    proc.stdout.on('data', (chunk) => (out += chunk));
    proc.stderr.on('data', (chunk) => (err += chunk));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) reject(new Error(`el proceso terminó con ${code}: ${err}`));
      else resolve(JSON.parse(out.trim().split('\n').pop() as string) as Outcome);
    });
  });
}

/** Dos procesos reales empiezan a la vez contra el mismo almacén simulado. */
async function race(name: string, lockFile: string) {
  const store = join(dir, `${name}.json`);
  const outcomes = await Promise.all([child(store, lockFile), child(store, lockFile)]);
  const events = readFileSync(`${store}.eventos`, 'utf8').trim().split('\n');
  const stored = JSON.parse(readFileSync(store, 'utf8')) as number[] | null;
  return { outcomes, events, stored };
}

describe('dos keys init a la vez', () => {
  it('con el bloqueo, uno crea la clave y el otro la respeta', async () => {
    const { outcomes, events, stored } = await race('con', join(dir, 'con.lock'));
    expect(outcomes.map((o) => o.resultado).sort()).toEqual(['creada', 'existente']);
    expect(outcomes.some((o) => o.error)).toBe(false);
    // Una sola escritura, ningún borrado, y la clave sigue ahí.
    expect(events.filter((e) => e === 'escribe')).toHaveLength(1);
    expect(events).not.toContain('borra');
    expect(stored).toHaveLength(32);
  }, 60_000);

  it('control: sin el bloqueo, las dos ejecuciones escriben su clave y una pisa a la otra', async () => {
    const { events } = await race('sin', 'sin-bloqueo');
    // Es justo lo que el bloqueo impide: ambas leyeron «no hay clave» y ambas escribieron.
    expect(events.filter((e) => e === 'lee:vacio')).toHaveLength(2);
    expect(events.filter((e) => e === 'escribe')).toHaveLength(2);
  }, 60_000);
});

describe('fileLock', () => {
  const lockPath = (name: string) => join(dir, `${name}.lock`);

  it('el segundo espera a que el primero termine y no se pisan', async () => {
    const withLock = fileLock(lockPath('turnos'), { pollMs: 5 });
    const order: string[] = [];
    const first = withLock(async () => {
      order.push('a:entra');
      await new Promise((resolve) => setTimeout(resolve, 60));
      order.push('a:sale');
    });
    const second = withLock(async () => {
      order.push('b:entra');
    });
    await Promise.all([first, second]);
    expect(order).toEqual(['a:entra', 'a:sale', 'b:entra']);
  });

  it('libera el bloqueo aunque el trabajo falle', async () => {
    const withLock = fileLock(lockPath('falla'), { timeoutMs: 200, pollMs: 5 });
    await expect(withLock(() => Promise.reject(new Error('falla')))).rejects.toThrow('falla');
    await expect(withLock(async () => 'libre')).resolves.toBe('libre');
  });

  it('si el turno no llega, falla sin ejecutar nada ni quitar el bloqueo ajeno', async () => {
    const path = lockPath('ocupado');
    writeFileSync(path, `${process.pid}:ajeno`);
    let ran = false;
    const withLock = fileLock(path, { timeoutMs: 100, pollMs: 5 });
    await expect(
      withLock(async () => {
        ran = true;
      }),
    ).rejects.toThrow(KeyUnavailableError);
    expect(ran).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(`${process.pid}:ajeno`);
  });

  it('no puede crear el bloqueo: falla con un error de la clave maestra', async () => {
    const withLock = fileLock(join(dir, 'no-existe', 'x.lock'), { timeoutMs: 50 });
    mkdirSync(join(dir, 'otra'), { recursive: true });
    await expect(withLock(async () => 1)).rejects.toThrow('no se pudo crear el bloqueo');
  });
});

/** Un PID que existió y ya terminó: su bloqueo quedó abandonado. */
function deadPid(): number {
  return spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
}

describe('un bloqueo abandonado no se toca', () => {
  const contents: [string, () => string][] = [
    ['de un proceso que ya terminó', () => `${deadPid()}:viejo`],
    ['de un proceso que sigue vivo', () => `${process.pid}:vivo`],
    ['vacío', () => ''],
    ['con contenido ilegible', () => 'basura'],
  ];

  it.each(contents)('%s: espera el límite, falla y deja el archivo intacto', async (_, make) => {
    const path = join(dir, `abandonado-${randomBytes(4).toString('hex')}.lock`);
    const content = make();
    writeFileSync(path, content);
    // Vieja de hace un minuto: ni la antigüedad ni el proceso cambian lo que se hace.
    const old = new Date(Date.now() - 60_000);
    utimesSync(path, old, old);
    const before = statSync(path).mtimeMs;
    let ran = false;

    const started = Date.now();
    const attempt = fileLock(path, { timeoutMs: 150, pollMs: 10 })(async () => {
      ran = true;
    });
    await expect(attempt).rejects.toThrow(KeyUnavailableError);
    await expect(attempt).rejects.toThrow('sigue en curso o quedó un bloqueo abandonado');
    await expect(attempt).rejects.toThrow(`borra ${path} a mano`);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);

    expect(ran).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(content);
    expect(statSync(path).mtimeMs).toBe(before);
    // Ni se movió ni se dejaron copias: el único archivo con ese nombre es el mismo.
    expect(readdirSync(dir).filter((name) => name.startsWith(basename(path)))).toEqual([
      basename(path),
    ]);
  });

  it('cuando la persona lo retira a mano, el siguiente init entra', async () => {
    const path = join(dir, 'retirado-a-mano.lock');
    writeFileSync(path, `${deadPid()}:viejo`);
    await expect(fileLock(path, { timeoutMs: 50, pollMs: 5 })(async () => 1)).rejects.toThrow(
      'sigue en curso',
    );
    unlinkSync(path);
    await expect(fileLock(path, { timeoutMs: 50, pollMs: 5 })(async () => 'ok')).resolves.toBe(
      'ok',
    );
    expect(existsSync(path)).toBe(false);
  });
});
