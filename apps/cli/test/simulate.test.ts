import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MemoryKeyProvider, type KeyProvider } from '@jarvis/security';
import { afterAll, describe, expect, it } from 'vitest';

import { keysInit } from '../src/commands/keys-init.js';
import { simulateCommand } from '../src/commands/simulate-command.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CLI = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'jarvis simulate '));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function jarvis(args: string[], input = '') {
  const result = spawnSync(
    process.execPath,
    ['--conditions=jarvis-source', '--import', 'tsx', CLI, ...args],
    {
      cwd: ROOT,
      encoding: 'utf8',
      input,
      env: { ...process.env, JARVIS_SIN_ALMACEN_DEL_SISTEMA: '1' },
    },
  );
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const script = (name: string, ...lines: string[]) => {
  const file = join(directory, name);
  writeFileSync(file, `\uFEFF${lines.join('\r\n')}\r\n`);
  return file;
};

function capture() {
  const lines: string[] = [];
  return {
    lines,
    output: { out: (text: string) => lines.push(text), err: (text: string) => lines.push(text) },
  };
}

describe('jarvis simulate', () => {
  it('el guion básico reproduce la salida esperada', () => {
    const scenario = 'test/e2e/escenarios/borrador-basico';
    const result = jarvis(['simulate', '--script', `${scenario}.txt`]);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const expected = readFileSync(join(ROOT, `${scenario}.esperado.txt`), 'utf8');
    expect(result.stdout.replaceAll('\r\n', '\n')).toBe(expected.replaceAll('\r\n', '\n'));
  });

  it('en modo interactivo lee frases hasta «/salir»', () => {
    const result = jarvis(['simulate'], 'comprar pan\nlisto, procesa\n/salir\nno se lee\n');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Recibido;');
    expect(result.stdout).toContain('ejecutor de prueba: solicitud 1');
    // La línea que sigue a «/salir» no se atiende.
    expect(result.stdout.match(/Jarvis: Anotado/g)).toHaveLength(1);
  });

  it('cubre los controles del simulador', async () => {
    const { lines, output } = capture();
    const file = script(
      'controles.txt',
      '/ayuda',
      '/estado',
      '/proveedor ninguno',
      'uno',
      'listo, procesa',
      '/proveedor ficticio',
      'listo, procesa',
      '/pausar',
      'listo, procesa',
      '/suspender',
      '/desconectar',
      '/avanzar 20m',
      '/estado',
      '/silencio',
      '/salir',
      'después de salir no se lee',
    );
    expect(await simulateCommand({ script: file }, output)).toBe(0);
    const text = lines.join('\n');
    expect(text).toContain('No hay un proveedor configurado');
    expect(text).toContain('requiere_confirmacion (cambio_de_epoca)');
    expect(text).not.toContain('ejecutor de prueba: solicitud');
    expect(text).not.toContain('después de salir');
  });

  it.each(['/no-existe', '/proveedor claude', '/avanzar mucho', '/tarde', '/repetir'])(
    'un control incorrecto en un guion (%s) sale con 2',
    async (line) => {
      const { output } = capture();
      expect(await simulateCommand({ script: script('mal.txt', line) }, output)).toBe(2);
    },
  );

  it('sale con 2 si el guion no existe y con argumentos de otro comando', () => {
    expect(jarvis(['simulate', '--script', 'no-existe.txt']).code).toBe(2);
    expect(jarvis(['simulate', '--strict']).code).toBe(2);
    expect(jarvis(['keys', 'init']).code).toBe(2);
    expect(jarvis(['keys', 'init', '--backend', 'otro']).code).toBe(2);
  });

  it('sin la clave maestra, el almacenamiento persistente se rechaza', () => {
    const result = jarvis(['simulate', '--db', join(directory, 'sin-clave.db')]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('clave maestra no disponible');
  });

  it('con --db, el borrador se recupera en la ejecución siguiente', async () => {
    const key = new MemoryKeyProvider();
    await key.init();
    const db = join(directory, 'jarvis.db');
    const run = async (...lines: string[]) => {
      const captured = capture();
      const file = script('persistente.txt', ...lines);
      const code = await simulateCommand({ script: file, db }, captured.output, () => key);
      expect(code).toBe(0);
      return captured.lines.join('\n');
    };
    await run('texto que debe persistir');
    expect(await run('/inicio', 'continúa')).toContain('1. texto que debe persistir');
  });

  it('con otra clave, la base existente se rechaza', async () => {
    const db = join(directory, 'otra.db');
    const file = script('uno.txt', 'uno');
    const open = async (key: KeyProvider) => {
      const captured = capture();
      const code = await simulateCommand({ script: file, db }, captured.output, () => key);
      return { code, text: captured.lines.join('\n') };
    };
    const [first, second] = [new MemoryKeyProvider(), new MemoryKeyProvider()];
    await first.init();
    await second.init();
    expect((await open(first)).code).toBe(0);
    expect(await open(second)).toEqual({
      code: 1,
      text: 'no se pudo descifrar: clave distinta o dato alterado',
    });
  });
});

describe('jarvis keys init', () => {
  it('memory no guarda nada', () => {
    const result = jarvis(['keys', 'init', '--backend', 'memory']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('no se guarda');
  });

  it('informa si la crea, si ya existía o si no está disponible', async () => {
    const key = new MemoryKeyProvider();
    const { lines, output } = capture();
    expect(await keysInit('dpapi', output, () => key)).toBe(0);
    expect(await keysInit('dpapi', output, () => key)).toBe(0);
    expect(lines[0]).toContain('creada');
    expect(lines[1]).toContain('ya existía');
    const blocked = jarvis(['keys', 'init', '--backend', 'dpapi']);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('clave maestra no disponible');
  });
});
