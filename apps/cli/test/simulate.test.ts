import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MemoryKeyProvider, type KeyProvider } from '@jarvis/security';
import { afterAll, describe, expect, it } from 'vitest';

import { keysInit } from '../src/commands/keys-init.js';
import { calendarList } from '../src/commands/calendar-list.js';
import { calendarFile } from '../src/commands/calendar-file.js';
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

  it('la entrega ambigua reproduce la salida esperada y lista un solo evento', () => {
    const scenario = 'test/e2e/escenarios/entrega-ambigua';
    const result = jarvis(['simulate', '--script', `${scenario}.txt`]);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const expected = readFileSync(join(ROOT, `${scenario}.esperado.txt`), 'utf8');
    const text = result.stdout.replaceAll('\r\n', '\n');
    expect(text).toBe(expected.replaceAll('\r\n', '\n'));
    // Repetir «sí, guárdalo» no creó otro evento y no hubo ninguna llamada a la IA.
    expect(text).toContain('Calendario simulado «Jarvis Pruebas»: 1 evento.');
    expect(text).not.toContain('ejecutor de prueba: solicitud');
    expect(text).toContain('envíos al ejecutor de prueba: 0');
  });

  it('los trabajos de IA reproducen la salida esperada y cuentan cada ejecución', () => {
    const scenario = 'test/e2e/escenarios/trabajos-ia';
    const result = jarvis(['simulate', '--script', `${scenario}.txt`]);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const expected = readFileSync(join(ROOT, `${scenario}.esperado.txt`), 'utf8');
    const text = result.stdout.replaceAll('\r\n', '\n');
    expect(text).toBe(expected.replaceAll('\r\n', '\n'));
    // La elección es explícita aunque haya una sola IA, y una no habilitada no se sustituye.
    expect(text).toContain('Jarvis: ¿Lo hago con IA simulada? Dime «con IA simulada».');
    expect(text).toContain('Claude no está habilitado');
    // Un pedido en curso, la desconexión antes de ejecutar y la confirmación nueva.
    expect(text).toContain('está en curso');
    expect(text).toContain('requiere_confirmacion (cambio_de_epoca)');
    expect(text).toContain('el mismo trabajo reconfirmado');
    // Los cuatro envíos que llegaron al ejecutor son los cuatro autorizados: ninguno se duplicó.
    expect(text.match(/→ hecho; no se hizo nada fuera del simulador/g)).toHaveLength(4);
    expect(text).toContain('resultado tardío descartado: el trabajo 3');
    expect(text).toContain('envíos al ejecutor de prueba: 4');
    expect(text).toContain('Ninguna IA está habilitada');
  });

  it('un pedido en espera con la elección pendiente no sale hasta elegir de nuevo', async () => {
    const file = script(
      'aclarar.txt',
      '/pausar',
      'organizar la mudanza',
      'con ia simulada',
      'listo, procesa',
      '/desconectar',
      '/inicio',
      'con claude',
      'listo, procesa',
      'listo, procesa',
      'continúa',
      '/reanudar',
      '/estado',
      'con ia simulada',
      'listo, procesa',
      '/estado',
    );
    const { lines, output } = capture();
    expect(await simulateCommand({ script: file }, output)).toBe(0);
    const text = lines.join('\n');
    const [blocked, resolved] = text.split('> con ia simulada\n').slice(-2) as [string, string];
    // Antes de volver a elegir: cero envíos y el mismo trabajo, todavía sin confirmar.
    expect(blocked).toContain('Claude no está habilitado');
    expect(blocked.match(/¿Lo hago con IA simulada\? Dime «con IA simulada»\./g)).toHaveLength(3);
    expect(blocked).toContain('trabajo 1: requiere_confirmacion (proveedor_sin_aclarar)');
    expect(blocked).toContain('envíos al ejecutor de prueba: 0');
    expect(blocked).not.toContain('ejecutor de prueba: solicitud');
    // Tras elegir y confirmar la lectura: el mismo trabajo, enviado una vez.
    expect(resolved).toContain('Pedido pendiente para IA simulada');
    expect(resolved).toContain('el mismo trabajo reconfirmado');
    expect(resolved.match(/ejecutor de prueba: solicitud 1 /g)).toHaveLength(1);
    expect(resolved).toContain('envíos al ejecutor de prueba: 1');
    expect(resolved).not.toContain('trabajo 2:');
  });

  it('los controles de la IA simulada rechazan lo que no entienden', () => {
    const result = jarvis(['simulate'], '/demora\n/demora mucho\n/demora 5s\n/liberar\n/salir\n');
    expect(result.code).toBe(0);
    expect(result.stdout.match(/control desconocido/g)).toHaveLength(2);
    expect(result.stdout).toContain('la IA simulada tardará 5s en terminar cada envío');
    expect(result.stdout).toContain('respondió a 0 envío(s) colgado(s)');
  });

  it('en modo interactivo lee frases hasta «/salir»', () => {
    const result = jarvis(
      ['simulate'],
      'comprar pan\ncon ia simulada\nlisto, procesa\n/salir\nno se lee\n',
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Enviado a IA simulada');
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
      'con ia simulada',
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
    expect(text).toContain('Ninguna IA está habilitada');
    expect(text).toContain('¿Lo hago con IA simulada?');
    expect(text).toContain('requiere_confirmacion (cambio_de_epoca)');
    expect(text).not.toContain('ejecutor de prueba: solicitud');
    expect(text).not.toContain('después de salir');
  });

  it.each([
    '/no-existe',
    '/proveedor claude',
    '/avanzar mucho',
    '/tarde',
    '/repetir',
    '/calendario-falla otra',
    '/calendario-borra 1',
    '/calendario-borra uno',
  ])('un control incorrecto en un guion (%s) sale con 2', async (line) => {
    const { output } = capture();
    expect(await simulateCommand({ script: script('mal.txt', line) }, output)).toBe(2);
  });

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

  it('los controles del calendario simulado fallan, se recuperan y borran eventos', async () => {
    const { lines, output } = capture();
    const file = script(
      'calendario.txt',
      'agrega una entrega',
      'informe',
      'el 22 de diciembre a las 8 de la noche',
      '/calendario-falla red',
      'sí, guárdalo',
      '/calendario',
      '/calendario-sano',
      '/avanzar 10s',
      '/calendario',
      '/calendario-falla timeout',
      '/calendario-borra 1',
      '/calendario',
    );
    expect(await simulateCommand({ script: file }, output)).toBe(0);
    const text = lines.join('\n');
    expect(text).toContain('no tiene red hasta /calendario-sano');
    expect(text).toContain('pendiente → incierta (sin_red)');
    expect(text).toContain('incierta → hecha');
    expect(text).toContain('la persona borró el evento 1 desde su calendario');
    expect(text.match(/sin eventos\./g)).toHaveLength(2);
    expect(text.match(/Calendario simulado «Jarvis Pruebas»: 1 evento\./g)).toHaveLength(1);
  });
});

describe('jarvis calendar list', () => {
  const sharedKey = async () => {
    const key = new MemoryKeyProvider();
    await key.init();
    return key;
  };
  const create = async (db: string, key: KeyProvider, ...lines: string[]) => {
    const { output } = capture();
    const file = script('crear.txt', ...lines);
    expect(await simulateCommand({ script: file, db }, output, () => key)).toBe(0);
  };
  const list = async (db: string | undefined, key: KeyProvider) => {
    const { lines, output } = capture();
    const code = await calendarList({ db }, output, () => key);
    return { code, text: lines.join('\n') };
  };
  const demo = [
    'agrega una entrega',
    'informe mensual',
    'el próximo martes a las 8',
    'el 22',
    'de la noche',
    'sí, guárdalo',
    'sí, guárdalo',
  ];

  it('con el mismo --db, otro proceso ve el evento creado y uno solo', async () => {
    const key = await sharedKey();
    const db = join(directory, 'compartido.db');
    await create(db, key, ...demo);
    const result = await list(db, key);
    expect(result.code).toBe(0);
    expect(result.text).toBe(
      'Calendario simulado «Jarvis Pruebas»: 1 evento.\n' +
        '1. [Entrega] informe mensual · vence el martes 22 de diciembre de 2026 a las 20:00, hora de Guayaquil',
    );
    // Una tercera ejecución también lo ve, y no vuelve a crearlo al repetir.
    await create(db, key, ...demo.slice(0, 0), '/calendario');
    expect((await list(db, key)).text).toContain('1 evento.');
  });

  it('el calendario guardado está cifrado y no revela lo dictado', async () => {
    const key = await sharedKey();
    const db = join(directory, 'cifrado.db');
    await create(db, key, ...demo);
    const bytes = readFileSync(calendarFile(db)).toString('latin1');
    expect(bytes).not.toContain('informe');
    expect(bytes).not.toContain('Entrega');
    expect(bytes).not.toContain('Jarvis Pruebas');
  });

  it('sin --db no hay nada que compartir: la memoria de otra ejecución empieza vacía', async () => {
    const key = await sharedKey();
    await create(join(directory, 'otro.db'), key, ...demo);
    const result = await list(undefined, key);
    expect(result.code).toBe(0);
    expect(result.text).toContain('Calendario simulado «Jarvis Pruebas»: sin eventos.');
    expect(result.text).toContain('empieza vacío');
    // Tampoco una simulación en memoria deja nada para la siguiente.
    const first = capture();
    await simulateCommand({ script: script('memoria.txt', ...demo, '/calendario') }, first.output);
    expect(first.lines.join('\n')).toContain('1 evento.');
    const second = capture();
    await simulateCommand({ script: script('memoria2.txt', '/calendario') }, second.output);
    expect(second.lines.join('\n')).toContain('sin eventos.');
  });

  it('una base sin calendario lista vacío', async () => {
    const key = await sharedKey();
    const result = await list(join(directory, 'nunca-creada.db'), key);
    expect(result).toEqual({
      code: 0,
      text: 'Calendario simulado «Jarvis Pruebas»: sin eventos.',
    });
  });

  it('con otra clave, o con el archivo alterado, no lista nada y sale con 1', async () => {
    const key = await sharedKey();
    const db = join(directory, 'protegido.db');
    await create(db, key, ...demo);
    expect(await list(db, await sharedKey())).toEqual({
      code: 1,
      text: 'no se pudo descifrar: clave distinta o dato alterado',
    });
    writeFileSync(calendarFile(db), 'basura');
    expect((await list(db, key)).code).toBe(1);
  });

  it('sin la clave maestra se rechaza, y las opciones de otro comando son un error de uso', () => {
    const result = jarvis(['calendar', 'list', '--db', join(directory, 'sin-clave.db')]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('el almacén del sistema está desactivado');
    expect(jarvis(['calendar', 'list', '--strict']).code).toBe(2);
    expect(jarvis(['calendar']).code).toBe(2);
    expect(jarvis(['calendar', 'list']).stdout).toContain('sin eventos.');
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
