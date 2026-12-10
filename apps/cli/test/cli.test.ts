import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CLI = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`../../../packages/config/test/fixtures/${name}`, import.meta.url));

/** Lanza la CLI real como proceso; los argumentos van en arreglo (la ruta tiene espacios). */
function jarvis(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    ['--conditions=jarvis-source', '--import', 'tsx', CLI, ...args],
    {
      cwd: ROOT,
      encoding: 'utf8',
      // Ninguna prueba automática toca el Administrador de credenciales.
      env: { ...process.env, JARVIS_SIN_ALMACEN_DEL_SISTEMA: '1' },
    },
  );
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const example = 'config/jarvis.config.example.yaml';

describe('jarvis config validate', () => {
  it('sale con 0 y avisos con la configuración de ejemplo', () => {
    const result = jarvis('config', 'validate', '--file', example);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('configuración válida (6 avisos)');
  });

  it('en modo estricto el ejemplo sale con 1', () => {
    expect(jarvis('config', 'validate', '--strict', '--file', example).code).toBe(1);
  });

  it('la demo pasa en modo estricto sin avisos', () => {
    const result = jarvis('config', 'validate', '--strict', '--file', 'config/demo.config.yaml');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('configuración válida (0 avisos)');
  });

  it('sale con 1 y nombra el error', () => {
    const result = jarvis('config', 'validate', '--file', fixture('zona-invalida.yaml'));
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      'error installation.timezone: zona horaria inválida: America/Guayakil',
    );
  });

  it('sale con 2 si el archivo no existe', () => {
    const result = jarvis('config', 'validate', '--file', 'no-existe.yaml');
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('no se pudo leer no-existe.yaml');
  });

  it.each([[['config', 'validate', '--desconocido']], [['otra', 'cosa']], [[]]])(
    'sale con 2 con argumentos incorrectos %j',
    (args) => {
      expect(jarvis(...args).code).toBe(2);
    },
  );

  it('--json produce JSON válido', () => {
    const result = jarvis('config', 'validate', '--json', '--file', example);
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['errors', 'ok', 'warnings']);
    expect(parsed.ok).toBe(true);
  });
});

describe('jarvis doctor', () => {
  it('se ejecuta como proceso e informa cada comprobación', () => {
    const result = jarvis('doctor', '--file', 'config/demo.config.yaml');
    for (const name of ['node', 'pnpm', 'git', 'gitleaks', 'hooks', 'configuración', 'clave']) {
      expect(result.stdout).toMatch(new RegExp(`^(ok|aviso|error) ${name}: `, 'm'));
    }
  });
});

describe('jarvis skill render (proceso real)', () => {
  it('imprime el modelo y rechaza opciones de otro comando', () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['--conditions=jarvis-source', '--import', 'tsx', CLI, ...args], {
        cwd: ROOT,
        encoding: 'utf8',
      });
    const ok = run('skill', 'render', '--file', 'config/demo.config.yaml');
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout).interactionModel.languageModel.invocationName).toBe(
      'asistente jarvis',
    );
    expect(run('skill', 'render', '--strict').status).toBe(2);
    expect(run('skill').status).toBe(2);
  });
});

describe('jarvis gateway (proceso real)', () => {
  it('exige --db y rechaza la configuración de demostración sin abrir nada', () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['--conditions=jarvis-source', '--import', 'tsx', CLI, ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, JARVIS_SIN_ALMACEN_DEL_SISTEMA: '1' },
      });
    expect(run('gateway', '--file', 'config/demo.config.yaml').status).toBe(2);
    const demo = run('gateway', '--db', 'no-se-crea.db', '--file', 'config/demo.config.yaml');
    expect(demo.status).toBe(1);
    expect(demo.stderr).toContain('mode: demo no admite el gateway');
  });
});

describe('jarvis pair y calibrate (proceso real)', () => {
  it('exigen --db y no aceptan opciones de otro comando', () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['--conditions=jarvis-source', '--import', 'tsx', CLI, ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, JARVIS_SIN_ALMACEN_DEL_SISTEMA: '1' },
      });
    expect(run('pair').status).toBe(2);
    expect(run('pair', 'status').status).toBe(2);
    expect(run('pair', 'revoke', '--db', 'x.db').status).toBe(2);
    expect(run('pair', 'revoke', '--db', 'x.db', '--strict').status).toBe(2);
    expect(run('calibrate', 'start').status).toBe(2);
    expect(run('calibrate', 'report', '--db', 'x.db').status).toBe(2);
    const demo = run('calibrate', 'report', '--file', 'config/demo.config.yaml');
    expect(demo.status).toBe(0);
    expect(demo.stdout).toContain('frases cumplen');
  });
});

describe('jarvis google (proceso real)', () => {
  it('exige --db, no mezcla resoluciones y rechaza opciones de otro comando', () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['--conditions=jarvis-source', '--import', 'tsx', CLI, ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, JARVIS_SIN_ALMACEN_DEL_SISTEMA: '1' },
      });
    expect(run('google').status).toBe(2);
    expect(run('google', 'login').status).toBe(2);
    expect(run('google', 'status').status).toBe(2);
    expect(run('google', 'revoke').status).toBe(2);
    expect(run('google', 'login', '--db', 'x.db', '--crear-nuevo', '--asociar', 'a').status).toBe(
      2,
    );
    expect(run('google', 'status', '--db', 'x.db', '--crear-nuevo').status).toBe(2);
    expect(run('google', 'revoke', '--db', 'x.db', '--verificar').status).toBe(2);
    expect(run('calendar', 'list', '--asociar', 'a').status).toBe(2);
    // Con la configuración de ejemplo (backend fake) no se abre el navegador ni se toca la red.
    const fake = run(
      'google',
      'login',
      '--db',
      'no-se-crea.db',
      '--file',
      'config/demo.config.yaml',
    );
    expect(fake.status).toBe(1);
  });
});
