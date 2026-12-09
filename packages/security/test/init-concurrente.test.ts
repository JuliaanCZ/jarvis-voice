import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  it('retira un bloqueo cuyo proceso ya no existe', async () => {
    const path = lockPath('abandonado');
    writeFileSync(path, '999999:viejo');
    const withLock = fileLock(path, {
      timeoutMs: 500,
      pollMs: 5,
      isProcessAlive: (pid) => pid !== 999999,
    });
    await expect(withLock(async () => 'ok')).resolves.toBe('ok');
  });

  it('no retira un bloqueo de un proceso vivo ni uno recién creado y vacío', async () => {
    const vivo = lockPath('vivo');
    writeFileSync(vivo, '4242:vivo');
    await expect(
      fileLock(vivo, { timeoutMs: 60, pollMs: 5, isProcessAlive: () => true })(async () => 1),
    ).rejects.toThrow('sigue en curso');

    const vacio = lockPath('vacio');
    writeFileSync(vacio, '');
    await expect(fileLock(vacio, { timeoutMs: 60, pollMs: 5 })(async () => 1)).rejects.toThrow(
      'sigue en curso',
    );
  });

  it('no puede crear el bloqueo: falla con un error de la clave maestra', async () => {
    const withLock = fileLock(join(dir, 'no-existe', 'x.lock'), { timeoutMs: 50 });
    mkdirSync(join(dir, 'otra'), { recursive: true });
    await expect(withLock(async () => 1)).rejects.toThrow('no se pudo crear el bloqueo');
  });
});
