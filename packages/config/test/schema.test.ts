import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ConfigReadError, validateConfigFile, validateConfigText } from '../src/load.js';
import { formatPath, formatResult } from '../src/report.js';
import { baseConfig, errorMessages, toYaml } from './helpers.js';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const check = (config: unknown) => validateConfigText(toYaml(config));

describe('esquema de la instalación', () => {
  it('acepta la configuración base', () => {
    expect(check(baseConfig()).errors).toEqual([]);
  });

  it.each([
    'America/Guayaquil',
    'America/New_York',
    'UTC',
    'Asia/Kolkata',
    'Europe/Kyiv',
    'America/Argentina/Buenos_Aires',
  ])('acepta la zona %s', (zone) => {
    const config = baseConfig();
    config.installation.timezone = zone;
    expect(check(config).ok).toBe(true);
  });

  it.each([
    'America/Guayakil',
    'EST',
    // Desfases fijos, en cualquiera de sus formas.
    'GMT-5',
    'UTC+5',
    '+05:00',
    '-05:00',
    '+05',
    '-0500',
    'Etc/GMT+5',
    'Etc/GMT-14',
  ])('rechaza la zona %s', (zone) => {
    const config = baseConfig();
    config.installation.timezone = zone;
    expect(errorMessages(check(config))).toContain(`zona horaria inválida: ${zone}`);
  });

  it('rechaza un idioma no soportado', () => {
    const config = baseConfig();
    config.installation.locale = 'en-US';
    expect(errorMessages(check(config))).toContain(
      'idioma no soportado: en-US (soportados: es-US)',
    );
  });

  it('informa una clave mal escrita con su ruta', () => {
    const config = baseConfig();
    Object.assign(config.providers.openai, { enabeld: false });
    expect(errorMessages(check(config))).toContain('clave desconocida: providers.openai.enabeld');
  });

  it('rechaza un pathPrefix que sale de la carpeta', () => {
    for (const prefix of ['../fuera', '/raiz']) {
      const config = baseConfig();
      config.github.pathPrefix = prefix;
      expect(errorMessages(check(config))).toContain(
        'valor inválido en github.pathPrefix: no puede contener .. ni empezar por /',
      );
    }
  });

  it('rechaza un nombre de perfil con mayúsculas o espacios', () => {
    const config = baseConfig();
    config.providers.openai.profiles = ['Mi Cuenta'];
    expect(errorMessages(check(config))).toContain(
      'valor inválido en providers.openai.profiles[0]: usa de 1 a 32 caracteres a-z, 0-9 o guion',
    );
  });

  it.each([
    ['limits', 'jobsPerDayPerProvider', 0, '1–50'],
    ['limits', 'maxPromptChars', 999, '1000–50000'],
    ['limits', 'jobTimeoutSec', 1801, '30–1800'],
    ['retention', 'draftHours', 169, '1–168'],
    ['retention', 'resultDays', 91, '1–90'],
    ['retention', 'auditDays', 6, '7–365'],
  ] as const)('limita %s.%s', (section, key, value, range) => {
    const config = baseConfig();
    Object.assign(config[section], { [key]: value });
    expect(errorMessages(check(config))).toContain(`fuera de rango en ${section}.${key}: ${range}`);
  });

  it('limita los recordatorios', () => {
    const config = baseConfig();
    config.calendar.reminders.entrega = [40321];
    expect(errorMessages(check(config))).toContain(
      'fuera de rango en calendar.reminders.entrega[0]: 0–40320',
    );
  });

  it('acepta calendar.google y rechaza claves o audiencias desconocidas', () => {
    const config = baseConfig();
    Object.assign(config.calendar, {
      google: { clientFile: 'data/google-client.json', audience: 'testing' },
    });
    expect(check(config).errors).toEqual([]);
    Object.assign(config.calendar, { google: { audience: 'publica' } });
    expect(errorMessages(check(config))).toEqual([
      'valor inválido en calendar.google.audience: valores admitidos: personal, testing',
    ]);
    Object.assign(config.calendar, { google: { calendarId: 'primary' } });
    expect(check(config).errors).toHaveLength(1);
    Object.assign(config.calendar, { google: { clientFile: '' } });
    expect(check(config).errors).toHaveLength(1);
  });

  it('acepta la IA simulada (testing.fakeAi) y rechaza valores o claves incorrectos', () => {
    const config = baseConfig();
    Object.assign(config.testing, { fakeAi: { enabled: true, delaySec: 20 } });
    expect(check(config).errors).toEqual([]);
    Object.assign(config.testing, { fakeAi: { enabled: false } });
    expect(check(config).errors).toEqual([]);
    Object.assign(config.testing, { fakeAi: { enabled: true, delaySec: 601 } });
    expect(errorMessages(check(config))).toEqual([
      'fuera de rango en testing.fakeAi.delaySec: 0–600',
    ]);
    Object.assign(config.testing, { fakeAi: { enabled: true, modelo: 'x' } });
    expect(check(config).errors).toHaveLength(1);
    Object.assign(config.testing, { fakeAi: { delaySec: 5 } });
    expect(check(config).errors).toHaveLength(1);
  });

  it('la IA simulada no habilita ninguna vía real', () => {
    const config = baseConfig();
    Object.assign(config.testing, { fakeAi: { enabled: true } });
    expect(check(config).errors).toEqual([]);
    config.providers.anthropic.enabled = true;
    expect(errorMessages(check(config))).toEqual([
      expect.stringContaining('la vía de IA anthropic no puede habilitarse'),
    ]);
  });

  it('distingue una clave ausente, un valor no admitido y un tipo incorrecto', () => {
    const config = baseConfig();
    config.installation.mode = 'hibrido';
    Reflect.deleteProperty(config.github, 'owner');
    Object.assign(config.calendar, { name: 7 });
    expect(errorMessages(check(config))).toEqual(
      expect.arrayContaining([
        'valor inválido en installation.mode: valores admitidos: local, cloud, demo',
        'valor inválido en github.owner: falta la clave obligatoria',
        'valor inválido en calendar.name: tipo o formato no admitido',
      ]),
    );
  });

  it('rechaza un ID de instalación con otro formato', () => {
    const config = baseConfig();
    config.installation.id = 'jv-corto';
    expect(check(config).errors[0]?.path).toBe('installation.id');
  });

  it('rechaza un documento vacío', () => {
    expect(validateConfigText('').errors[0]?.path).toBe('(raíz)');
  });
});

describe('lectura del archivo', () => {
  it('informa la posición de un error de sintaxis sin citar el texto', () => {
    const result = validateConfigText('installation:\n  id: "sin cerrar\n');
    expect(result.ok).toBe(false);
    expect(errorMessages(result)[0]).toMatch(
      /^YAML con errores de sintaxis \(línea \d+, columna \d+\)$/,
    );
  });

  it('trata un exceso de alias como error de sintaxis', () => {
    const bomb = 'a: &a [x,x,x,x,x,x,x,x,x,x]\nb: [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\n';
    const nested = `${bomb}c: &c [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]\n`;
    expect(errorMessages(validateConfigText(nested))).toEqual(['YAML con errores de sintaxis']);
  });

  it('lanza ConfigReadError si el archivo no existe', () => {
    expect(() => validateConfigFile('no-existe.yaml')).toThrow(ConfigReadError);
    expect(() => validateConfigFile('no-existe.yaml')).toThrow('no se pudo leer no-existe.yaml');
  });

  it.each([
    ['zona-invalida.yaml', 'zona horaria inválida: America/Guayakil'],
    ['idioma-invalido.yaml', 'idioma no soportado: en-US (soportados: es-US)'],
    ['clave-desconocida.yaml', 'clave desconocida: providers.openai.enabeld'],
  ])('el fixture %s produce su error', (name, message) => {
    expect(errorMessages(validateConfigFile(fixture(name)))).toContain(message);
  });
});

describe('formato del informe', () => {
  it('escribe una línea por hallazgo y el veredicto', () => {
    expect(
      formatResult({
        ok: false,
        errors: [{ path: 'a.b', message: 'mal' }],
        warnings: [{ path: 'c', message: 'ojo' }],
      }),
    ).toBe('error a.b: mal\naviso c: ojo\nconfiguración inválida (1 errores)');
    expect(formatResult({ ok: true, errors: [], warnings: [] })).toBe(
      'configuración válida (0 avisos)',
    );
  });

  it('formatea rutas con índices', () => {
    expect(formatPath(['a', 0, 'b'])).toBe('a[0].b');
    expect(formatPath([])).toBe('(raíz)');
  });
});
