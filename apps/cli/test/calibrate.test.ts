import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CALIBRATION_NO_TARGET, CALIBRATION_OVER, UNKNOWN_IDENTITY } from '@jarvis/alexa';
import { loadCalibrationData } from '@jarvis/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { launch, say } from '../../../packages/alexa/test/envelopes.js';
import { calendarFile } from '../src/commands/calendar-file.js';
import { calibrateReport, calibrateStart, parseTarget } from '../src/commands/calibrate.js';
import { openGateway } from '../src/commands/gateway.js';
import {
  installation,
  MY_SKILL,
  pairUser,
  postAlexa,
  speech,
  testDeps,
  withStorage,
} from './gateway-helpers.js';

/** Las frases parecidas que pide §4.7: las del plan para procesar y, para el resto, cada palabra y el orden inverso. */
const PHRASES_FOR_TESTS = {
  process: ['listo', 'procesa', 'lista', 'listo para procesar'],
  save: ['si', 'guardalo', 'guardalo si'],
  discard: ['si', 'descartalo', 'descartalo si'],
  confirmSwitch: ['si', 'cambia', 'cambia si'],
};

const NOW = Date.parse('2026-12-14T15:00:00.000Z');
const directories: string[] = [];

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(() => {
  vi.useRealTimers();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** Las líneas que «escribe la persona»: se empujan desde la prueba. */
function typing() {
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let done = false;
  return {
    lines: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const next = queue.shift();
          if (next !== undefined) yield next;
          else if (done) return;
          else await new Promise<void>((resume) => (wake = resume));
        }
      },
    },
    push: (line: string) => {
      queue.push(line);
      wake?.();
    },
    end: () => {
      done = true;
      wake?.();
    },
  };
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (check()) return;
    await new Promise((resume) => setTimeout(resume, 5));
  }
  throw new Error(`no ocurrió: ${what}`);
}

async function session(options: { paired?: boolean; durationMs?: number } = {}) {
  const home = installation({ calibrated: false });
  directories.push(home.directory);
  const deps = await testDeps();
  if (options.paired !== false) await pairUser(home.file, home.db, deps.provider);
  const input = typing();
  const lines: string[] = [];
  const output = { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) };
  const finished = calibrateStart({ file: home.file, db: home.db, port: 0 }, output, {
    ...deps,
    lines: input.lines,
    ...(options.durationMs === undefined ? {} : { durationMs: options.durationMs }),
  });
  await until(() => lines.some((l) => l.startsWith('Modo de calibración en')), 'arranque');
  const port = Number(/127\.0\.0\.1:(\d+)/.exec(lines.join('\n'))?.[1]);
  let tick = 0;
  const speak = async (text: string, extra: Parameters<typeof say>[1] = {}) => {
    vi.setSystemTime(NOW + (tick += 2_000));
    return speech(
      await postAlexa(port, say(text, { at: Date.now(), skillId: MY_SKILL, ...extra })),
    );
  };
  const target = async (command: string) => {
    const before = lines.length;
    input.push(command);
    await until(() => lines.length > before, command);
  };
  return { home, deps, input, lines, finished, port, speak, target, tick: () => tick };
}

describe('jarvis calibrate start: lo que mide y lo que nunca hace', () => {
  it('registra intent y texto normalizado, repite lo recibido y escribe calibration.json', async () => {
    const s = await session();
    expect(await s.speak('listo procesa')).toBe(CALIBRATION_NO_TARGET);
    expect(existsSync(join(s.home.directory, 'calibration.json'))).toBe(false);

    await s.target('/probar process 1m');
    expect(s.lines.at(-1)).toContain('Probando process a 1m: di «listo procesa»');
    expect(await s.speak('Listo, procesa.')).toBe('Recibí Dictar con el texto: listo procesa.');
    expect(s.lines.join('\n')).toContain(
      'muestra 1 [process 1m]: Alexa entregó «listo procesa» (DictarIntent) → bien',
    );
    const saved = loadCalibrationData(join(s.home.directory, 'calibration.json'));
    expect(saved.samples).toEqual([
      expect.objectContaining({
        intent: 'process',
        trial: '1m',
        heard: 'listo procesa',
        alexaIntent: 'DictarIntent',
        activated: 'process',
      }),
    ]);
    s.input.push('/salir');
    expect(await s.finished).toBe(0);
  });

  it('un requestId repetido es una sola muestra, aunque lleguen dos copias a la vez', async () => {
    const s = await session();
    await s.target('/probar process 1m');
    const send = (requestId: string) => {
      vi.setSystemTime(NOW + (s.tick() + 2_000));
      const body = say('listo procesa', { at: Date.now(), skillId: MY_SKILL, requestId });
      return postAlexa(s.port, body);
    };
    const samples = () => loadCalibrationData(join(s.home.directory, 'calibration.json')).samples;

    const together = await Promise.all([send('r-1'), send('r-1')]);
    expect(together.map((r) => r.status)).toEqual([200, 200]);
    expect(together.map((r) => speech(r)).sort()).toEqual([
      'Esa solicitud ya la había recibido; no hice nada más.',
      'Recibí Dictar con el texto: listo procesa.',
    ]);
    expect(samples()).toHaveLength(1);

    await send('r-1');
    expect(samples()).toHaveLength(1);
    await Promise.all([send('r-2'), send('r-3')]);
    expect(samples()).toHaveLength(3);
    s.input.push('/salir');
    await s.finished;
  });

  it('una copia con firma inválida o de otra skill no gasta el ID ni mide', async () => {
    const s = await session();
    await s.target('/probar process 1m');
    vi.setSystemTime(NOW + 2_000);
    const body = say('listo procesa', { at: Date.now(), skillId: MY_SKILL, requestId: 'r-1' });
    expect((await postAlexa(s.port, body, { sign: false })).status).toBe(400);
    const foreign = say('listo procesa', { at: Date.now(), requestId: 'r-1' });
    expect((await postAlexa(s.port, foreign)).status).toBe(400);
    expect(existsSync(join(s.home.directory, 'calibration.json'))).toBe(false);
    expect(speech(await postAlexa(s.port, body))).toContain('Recibí');
    expect(loadCalibrationData(join(s.home.directory, 'calibration.json')).samples).toHaveLength(1);
    s.input.push('/salir');
    await s.finished;
  });

  it('un desconocido no mide aunque repita el ID de una muestra', async () => {
    const s = await session();
    await s.target('/probar process 1m');
    vi.setSystemTime(NOW + 2_000);
    const body = say('listo procesa', {
      at: Date.now(),
      skillId: MY_SKILL,
      userId: 'otra',
      requestId: 'r-1',
    });
    expect(speech(await postAlexa(s.port, body))).toBe(UNKNOWN_IDENTITY);
    expect(existsSync(join(s.home.directory, 'calibration.json'))).toBe(false);
    s.input.push('/salir');
    await s.finished;
  });

  it('sin núcleo: nada de lo dicho crea trabajos, borradores, propuestas ni eventos', async () => {
    const s = await session();
    await s.target('/probar process 1m');
    for (const text of [
      'agrega una entrega',
      'informe',
      'listo procesa',
      'sí, guárdalo',
      'listo procesa',
    ]) {
      await s.speak(text);
    }
    await s.target('/probar process dictado la caja dice listo procesa');
    await s.speak('la caja dice listo procesa en la tapa');
    s.input.push('/salir');
    expect(await s.finished).toBe(0);

    const state = await withStorage(s.home.file, s.home.db, s.deps.provider, async ({ store }) =>
      store.transaction((tx) => ({
        drafts: tx.listDrafts(),
        jobs: tx.listJobs(),
        captures: tx.listCaptures(),
        proposals: tx.listProposals(),
        approvals: tx.listApprovals(),
        actions: tx.listActions(),
      })),
    );
    expect(state).toEqual({
      drafts: [],
      jobs: [],
      captures: [],
      proposals: [],
      approvals: [],
      actions: [],
    });
    expect(existsSync(calendarFile(s.home.db))).toBe(false);
  });

  it('mantiene las verificaciones de identidad: un desconocido no mide, solo puede emparejar', async () => {
    const s = await session();
    await s.target('/probar process 1m');
    const stranger = await s.speak('listo procesa', { userId: 'otra-persona' });
    expect(stranger).toBe(UNKNOWN_IDENTITY);
    const unsigned = await postAlexa(s.port, say('listo procesa', { skillId: MY_SKILL }), {
      sign: false,
    });
    expect(unsigned.status).toBe(400);
    const foreign = await postAlexa(s.port, say('hola', { at: Date.now() }));
    expect(foreign.status).toBe(400);
    expect(existsSync(join(s.home.directory, 'calibration.json'))).toBe(false);
    s.input.push('/salir');
    await s.finished;
  });

  it('el modo es temporal: pasado el tiempo ya no mide y el proceso termina solo', async () => {
    const s = await session({ durationMs: 60_000 });
    await s.target('/probar process 1m');
    expect(await s.speak('listo procesa')).toContain('Recibí');
    vi.setSystemTime(NOW + 61_000 + s.tick());
    expect(
      speech(await postAlexa(s.port, say('listo procesa', { at: Date.now(), skillId: MY_SKILL }))),
    ).toBe(CALIBRATION_OVER);
    expect(loadCalibrationData(join(s.home.directory, 'calibration.json')).samples).toHaveLength(1);
    s.input.push('/salir');
    await s.finished;

    const quick = await session({ durationMs: 60 });
    expect(await quick.finished).toBe(0);
    expect(quick.lines.join('\n')).toContain('Modo de calibración terminado. Informe:');
  });

  it('abrir la skill saluda y el fin de sesión no dice nada', async () => {
    const s = await session();
    expect(
      speech(await postAlexa(s.port, launch({ at: Date.now(), skillId: MY_SKILL }))),
    ).toContain('Modo de calibración');
    s.input.push('/salir');
    await s.finished;
  });

  it('atiende los controles de la terminal', async () => {
    const s = await session();
    await s.target('/estado');
    expect(s.lines.at(-1)).toBe('Sin objetivo elegido. Muestras: 0.');
    await s.target('/probar nada 1m');
    expect(s.lines.at(-1)).toContain('uso: /probar');
    await s.target('/probar process cercana');
    expect(s.lines.at(-1)).toContain('hay que escribir lo que vas a decir');
    await s.target('/probar process 3m otra frase');
    expect(s.lines.at(-1)).toContain('no es una frase configurada');
    await s.target('/probar save 3m');
    await s.target('/estado');
    expect(s.lines.at(-1)).toBe('Probando save a 3m: «si guardalo». Muestras: 0.');
    await s.target('/informe');
    await s.target('/ayuda');
    expect(s.lines.at(-1)).toContain('/salir');
    await s.target('/otra');
    expect(s.lines.at(-1)).toContain('control desconocido');
    s.input.push('');
    s.input.end();
    expect(await s.finished).toBe(0);
  });
});

describe('transición: calibrar todas las frases y arrancar el gateway operativo', () => {
  it('sin calibración el gateway no arranca; tras calibrar sí, con --strict', async () => {
    const s = await session();
    const { output } = { output: { out: () => undefined, err: () => undefined } };
    expect(
      (await openGateway({ file: s.home.file, db: s.home.db, port: 0 }, output, s.deps)).ok,
    ).toBe(false);

    const run = async (command: string, texts: string[]) => {
      await s.target(command);
      for (const text of texts) await s.speak(text);
    };
    const phrases: Array<[string, string, string[], string[]]> = [
      [
        'process',
        'listo procesa',
        PHRASES_FOR_TESTS.process,
        ['la caja dice listo procesa en la tapa'],
      ],
      ['save', 'si guardalo', PHRASES_FOR_TESTS.save, ['anota que si guardalo es una frase']],
      [
        'discard',
        'si descartalo',
        PHRASES_FOR_TESTS.discard,
        ['dile que si descartalo no pasa nada'],
      ],
      [
        'confirmSwitch',
        'si cambia',
        PHRASES_FOR_TESTS.confirmSwitch,
        ['recuerda que si cambia el plan avisa'],
      ],
    ];
    for (const [intent, phrase, near, dictation] of phrases) {
      for (const trial of ['1m', '3m']) {
        await run(`/probar ${intent} ${trial} ${phrase}`, Array(10).fill(phrase) as string[]);
      }
      for (const word of near) await run(`/probar ${intent} cercana ${word}`, [word]);
      for (const text of dictation) {
        for (let i = 0; i < 3; i += 1) await run(`/probar ${intent} dictado ${text}`, [text]);
      }
    }
    s.input.push('/salir');
    expect(await s.finished).toBe(0);
    expect(s.lines.join('\n')).toContain('Todas las frases están aprobadas');

    const report: string[] = [];
    expect(
      calibrateReport(s.home.file, { out: (t) => report.push(t), err: (t) => report.push(t) }),
    ).toBe(0);
    expect(report.at(-1)).toMatch(/^4 de 4 frases cumplen §4.7 \(\d+ muestras\)\.$/);

    const opened = await openGateway({ file: s.home.file, db: s.home.db, port: 0 }, output, s.deps);
    expect(opened.ok).toBe(true);
    if (opened.ok) await opened.gateway.stop();
  }, 60_000);
});

describe('jarvis calibrate: arranque y errores', () => {
  const noInput = typing();
  const capture = () => {
    const lines: string[] = [];
    return {
      lines,
      output: { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) },
    };
  };

  it('rechaza el modo demo, un archivo inexistente y una calibración dañada', async () => {
    const deps = await testDeps();
    const { lines, output } = capture();
    const runtime = { ...deps, lines: noInput.lines };
    expect(
      await calibrateStart({ file: 'config/demo.config.yaml', db: 'x.db' }, output, runtime),
    ).toBe(1);
    expect(lines.join('\n')).toContain('mode: demo no admite calibrar');
    expect(await calibrateStart({ file: 'no-existe.yaml', db: 'x.db' }, output, runtime)).toBe(2);

    const home = installation({ calibrated: false });
    directories.push(home.directory);
    writeFileSync(join(home.directory, 'calibration.json'), '{dañado');
    lines.length = 0;
    expect(await calibrateStart({ file: home.file, db: home.db, port: 0 }, output, runtime)).toBe(
      1,
    );
    expect(lines.join('\n')).toContain('no cumple el formato');
    expect(calibrateReport(home.file, output)).toBe(1);
  });

  it('el informe sin muestras lista todas las frases como pendientes', () => {
    const home = installation({ calibrated: false });
    directories.push(home.directory);
    const { lines, output } = capture();
    expect(calibrateReport(home.file, output)).toBe(0);
    expect(lines.at(-1)).toBe('0 de 4 frases cumplen §4.7 (0 muestras).');
    expect(calibrateReport('no-existe.yaml', output)).toBe(2);
    expect(readFileSync(home.file, 'utf8')).toContain('invocationName');
  });
});

describe('parseTarget', () => {
  const phrases = {
    process: ['listo procesa'],
    save: ['si guardalo', 'si guarda'],
    discard: ['si descartalo'],
    confirmSwitch: ['si cambia'],
  };

  it('toma la única frase del intent y exige elegir si hay varias', () => {
    expect(parseTarget('process 1m', phrases)).toEqual({
      intent: 'process',
      trial: '1m',
      said: 'listo procesa',
    });
    expect(parseTarget('save 3m', phrases)).toContain('hay varias frases');
    expect(parseTarget('save 3m si guarda', phrases)).toEqual({
      intent: 'save',
      trial: '3m',
      said: 'si guarda',
    });
  });

  it('las parecidas y los dictados llevan la frase que se dirá', () => {
    expect(parseTarget('process dictado la caja dice listo procesa', phrases)).toEqual({
      intent: 'process',
      trial: 'dictado',
      said: 'la caja dice listo procesa',
    });
    expect(parseTarget('', phrases)).toContain('uso:');
  });
});
