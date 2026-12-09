import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CalibrationFileError,
  loadCalibrationData,
  PHRASE_INTENTS,
  readCalibration,
  saveCalibrationData,
} from '../src/calibration.js';
import { validateConfigFile, validateConfigText } from '../src/load.js';
import { normalizePhrase } from '../src/phrases.js';
import { baseConfig, errorMessages, toYaml } from './helpers.js';

const check = (config: unknown) => validateConfigText(toYaml(config));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const BLOCKED = (name: string) =>
  `la vía de IA ${name} no puede habilitarse: no hay verificación aprobada (docs/PLAN.md §6.1.1)`;

describe('vías de IA', () => {
  it.each(['anthropic', 'openai', 'google', 'gemini_api_free'] as const)(
    'no permite habilitar %s',
    (name) => {
      const config = baseConfig();
      config.providers[name].enabled = true;
      expect(errorMessages(check(config))).toEqual([BLOCKED(name)]);
    },
  );

  it('solo admite el modelo sonnet', () => {
    const config = baseConfig();
    config.providers.anthropic.model = 'fable';
    expect(errorMessages(check(config))).toEqual(['modelo no permitido: fable']);
  });
});

describe('reglas por modo', () => {
  const demo = () => {
    const config = baseConfig();
    config.installation.mode = 'demo';
    return config;
  };

  it('la demo base es válida y no genera avisos', () => {
    expect(validateConfigText(toYaml(demo()), { strict: true })).toEqual({
      ok: true,
      errors: [],
      warnings: [],
    });
  });

  it('la demo no admite integraciones reales', () => {
    const config = demo();
    config.calendar.backend = 'google';
    config.github.enabled = true;
    config.alexa.skillId = `amzn1.ask.skill.${randomUUID()}`;
    expect(errorMessages(check(config))).toEqual(
      ['calendar.backend', 'github.enabled', 'alexa.skillId'].map(
        (path) => `el modo demo no admite integraciones reales: ${path}`,
      ),
    );
  });

  it('la inyección de fallos solo vale en la demo', () => {
    const config = baseConfig();
    config.testing.faultInjection = ['after_insert'];
    expect(errorMessages(check(config))).toEqual([
      'la inyección de fallos solo se admite en el modo demo',
    ]);
    config.installation.mode = 'demo';
    expect(check(config).errors).toEqual([]);
  });

  it('rechaza el modo nube', () => {
    const config = baseConfig();
    config.installation.mode = 'cloud';
    expect(errorMessages(check(config))).toEqual(['el modo nube se habilita en PR-15']);
  });

  it('el puente exige el modo local', () => {
    const config = demo();
    config.alexa.ingress = 'bridge';
    expect(errorMessages(check(config))).toEqual([
      'valor inválido en alexa.ingress: bridge exige el modo local',
    ]);
  });

  it.each([
    [{ funnelPort: 443 }, 'puerto inválido en remote.funnelPort: debe ser 8443 o 10000'],
    [{ inboxPort: 80 }, 'puerto inválido en remote.inboxPort: debe estar entre 1024 y 65535'],
    [
      { gatewayPort: 70000 },
      'puerto inválido en remote.gatewayPort: debe estar entre 1024 y 65535',
    ],
    [{ inboxPort: 7001 }, 'puerto inválido en remote.gatewayPort: no puede repetir inboxPort'],
  ])('comprueba los puertos %o', (ports, message) => {
    const config = baseConfig();
    Object.assign(config.remote, ports);
    expect(errorMessages(check(config))).toEqual([message]);
  });

  it.each([
    ['proveedor-habilitado.yaml', BLOCKED('anthropic')],
    ['demo-con-integracion.yaml', 'el modo demo no admite integraciones reales: calendar.backend'],
    ['funnel-puerto-443.yaml', 'puerto inválido en remote.funnelPort: debe ser 8443 o 10000'],
  ])('el fixture %s produce su error', (name, message) => {
    expect(errorMessages(validateConfigFile(fixture(name)))).toEqual([message]);
  });
});

describe('avisos y modo estricto', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis config '));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const writeConfig = (config: unknown) => {
    const file = join(dir, 'jarvis.yaml');
    writeFileSync(file, toYaml(config));
    return file;
  };
  const writeCalibration = (content: unknown) =>
    writeFileSync(join(dir, 'calibration.json'), JSON.stringify(content));
  const approvals = (config: ReturnType<typeof baseConfig>) => ({
    version: 1,
    approved: PHRASE_INTENTS.map((intent) => ({
      phrase: config.alexa.phrases[intent][0],
      intent,
      approvedAt: '2026-12-08T10:00:00-05:00',
    })),
  });
  const ownConfig = () => {
    const config = baseConfig();
    config.installation.id = `jv-${'abcdefghijklmnopqrstuvwxyz'}`;
    config.alexa.skillId = `amzn1.ask.skill.${randomUUID()}`;
    return config;
  };

  it('sin calibración: válida con W1, W2 y W3, e inválida en modo estricto', () => {
    const file = writeConfig(baseConfig());
    const relaxed = validateConfigFile(file);
    expect(relaxed.ok).toBe(true);
    expect(relaxed.warnings.map((w) => w.message)).toEqual([
      'skillId de ejemplo: reemplázalo por el de tu skill',
      'installation.id de ejemplo: genera uno propio',
      'frase de control sin calibrar: «listo procesa»',
      'frase de control sin calibrar: «si guardalo»',
      'frase de control sin calibrar: «si descartalo»',
      'frase de control sin calibrar: «si cambia»',
    ]);

    const strict = validateConfigFile(file, { strict: true });
    expect(strict.ok).toBe(false);
    expect(strict.errors).toHaveLength(6);
    expect(strict.warnings).toEqual([]);
  });

  it('con calibración propia: válida en modo estricto y sin avisos', () => {
    const config = ownConfig();
    writeCalibration(approvals(config));
    expect(validateConfigFile(writeConfig(config), { strict: true })).toEqual({
      ok: true,
      errors: [],
      warnings: [],
    });
  });

  it('la aprobación vale para su intención, no para otra', () => {
    const config = ownConfig();
    writeCalibration(approvals(config));
    config.alexa.phrases.save = ['listo procesa'];
    expect(validateConfigFile(writeConfig(config)).warnings.map((w) => w.path)).toEqual([
      'alexa.phrases.save[0]',
    ]);
  });

  it('admite un archivo de calibración guardado con BOM', () => {
    const config = ownConfig();
    writeFileSync(join(dir, 'calibration.json'), `\uFEFF${JSON.stringify(approvals(config))}`);
    expect(validateConfigFile(writeConfig(config), { strict: true }).errors).toEqual([]);
  });

  it('un archivo de calibración mal formado es un error', () => {
    writeCalibration({ version: 2, approved: [] });
    expect(errorMessages(validateConfigFile(writeConfig(ownConfig())))).toEqual([
      'valor inválido en alexa.calibrationFile: el archivo de calibración no se puede leer o no cumple el formato',
    ]);
  });
});

describe('normalizePhrase', () => {
  it.each([
    ['¡Sí, guárdalo!', 'si guardalo'],
    ['Listo,   procesa.', 'listo procesa'],
    ['año', 'año'],
    ['¿Qué entendiste?', 'que entendiste'],
    ['pingüino', 'pinguino'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePhrase(input)).toBe(expected);
  });
});

describe('calibration.json con muestras', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis calibracion '));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'calibration.json');
  const at = '2026-12-14T10:00:00-05:00';
  const sample = {
    intent: 'process',
    trial: '1m',
    said: 'listo procesa',
    heard: 'listo procesa',
    alexaIntent: 'DictarIntent',
    activated: 'process',
    at,
  } as const;

  it('un archivo con solo aprobaciones sigue siendo válido y sin muestras', () => {
    writeFileSync(file, JSON.stringify({ version: 1, approved: [] }));
    expect(loadCalibrationData(file)).toEqual({ approved: [], samples: [] });
    expect(readCalibration(file).status).toBe('ok');
  });

  it('guarda y vuelve a leer muestras y aprobaciones; readCalibration las acepta', () => {
    const data = {
      approved: [{ intent: 'process' as const, phrase: 'listo procesa', approvedAt: at }],
      samples: [sample, { ...sample, trial: 'dictado' as const, activated: null }],
    };
    saveCalibrationData(file, data);
    expect(loadCalibrationData(file)).toEqual(data);
    expect(existsSync(`${file}.nuevo`)).toBe(false);
    const read = readCalibration(file);
    expect(read.status === 'ok' && read.approved.has('process:listo procesa')).toBe(true);
  });

  it('un archivo ausente es una calibración vacía y uno dañado lanza el error', () => {
    expect(loadCalibrationData(join(dir, 'no-existe.json'))).toEqual({ approved: [], samples: [] });
    writeFileSync(file, '{no es json');
    expect(() => loadCalibrationData(file)).toThrow(CalibrationFileError);
    writeFileSync(
      file,
      JSON.stringify({ version: 1, approved: [], samples: [{ ...sample, trial: '5m' }] }),
    );
    expect(() => loadCalibrationData(file)).toThrow(CalibrationFileError);
    expect(readCalibration(file).status).toBe('invalid');
    writeFileSync(file, JSON.stringify({ version: 1, approved: [], extra: 1 }));
    expect(() => loadCalibrationData(file)).toThrow(CalibrationFileError);
  });
});
