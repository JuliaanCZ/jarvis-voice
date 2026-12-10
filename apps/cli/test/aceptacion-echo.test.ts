/**
 * El guion de aceptación del Echo (encargo PR-4, pasos 1 a 4) con datos sintéticos, el gateway real
 * en el bucle local y firmas simuladas. No sustituye la prueba física: la complementa.
 */
import { rmSync } from 'node:fs';

import { openPairing } from '@jarvis/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ended, intent, launch, say } from '../../../packages/alexa/test/envelopes.js';
import { calendarList } from '../src/commands/calendar-list.js';
import { statusCommand } from '../src/commands/status.js';
import { openGateway, type RunningGateway } from '../src/commands/gateway.js';
import {
  installation,
  MY_SKILL,
  postAlexa,
  speech,
  testDeps,
  withStorage,
} from './gateway-helpers.js';

const NOW = Date.parse('2026-12-14T15:00:00.000Z');
const directories: string[] = [];
const running: RunningGateway[] = [];

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(running.splice(0).map((gateway) => gateway.stop()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function echo() {
  const home = installation();
  directories.push(home.directory);
  const deps = await testDeps();
  const silent = { out: () => undefined, err: () => undefined };
  const lines: string[] = [];
  const logged = { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) };

  const code = await withStorage(
    home.file,
    home.db,
    deps.provider,
    async ({ store, fingerprint }) =>
      (
        await openPairing({
          store,
          fingerprint,
          clock: { now: Date.now },
          newId: (kind) => `${kind}-x`,
        })
      ).code,
  );
  let port = 0;
  let gateway: RunningGateway;
  const boot = async () => {
    const opened = await openGateway({ file: home.file, db: home.db, port: 0 }, logged, deps);
    if (!opened.ok) throw new Error('no abrió');
    gateway = opened.gateway;
    running.push(gateway);
    port = gateway.port;
  };
  await boot();

  let tick = 0;
  const post = async (build: (at: number) => unknown) => {
    vi.setSystemTime(NOW + (tick += 1_500));
    return postAlexa(port, build(Date.now()));
  };
  const open = async (sessionId: string) =>
    speech(await post((at) => launch({ at, skillId: MY_SKILL, sessionId })));
  const speak = async (text: string, sessionId: string, requestId?: string) =>
    speech(
      await post((at) =>
        say(text, { at, skillId: MY_SKILL, sessionId, ...(requestId ? { requestId } : {}) }),
      ),
    );
  const jobs = () =>
    withStorage(home.file, home.db, deps.provider, ({ store }) =>
      store.transaction((tx) => tx.listJobs()),
    );

  return {
    home,
    deps,
    lines,
    silent,
    code,
    open,
    speak,
    post,
    jobs,
    restart: async () => {
      await gateway.stop();
      running.pop();
      await boot();
    },
    stop: async () => {
      await gateway.stop();
      running.pop();
    },
  };
}

describe('guion del Echo, paso 1: emparejar y sobrevivir a un reinicio', () => {
  it('empareja con el código y sigue emparejado tras reiniciar el gateway', async () => {
    const e = await echo();
    expect(await e.speak('hola', 's-0')).toContain('todavía no está emparejada');
    expect(await e.speak(e.code.split('').join(' '), 's-0')).toContain('quedó emparejado');
    await e.restart();
    expect(await e.open('s-1')).toBe('Hola. ¿Qué necesitas?');
  });
});

describe('guion del Echo, pasos 2 a 4', () => {
  async function paired() {
    const e = await echo();
    await e.speak(e.code, 's-0');
    return e;
  }

  it('paso 2: dictado por partes, silencio y retomar', async () => {
    const e = await paired();
    await e.open('s-1');
    await e.speak('organizar una mudanza pequeña', 's-1');
    await e.speak('es el viernes', 's-1');
    const closed = await e.post((at) => ended({ at, skillId: MY_SKILL, sessionId: 's-1' }));
    expect(closed.status).toBe(200);
    expect(JSON.parse(closed.text).response.outputSpeech).toBeUndefined();

    await e.restart();
    expect(await e.open('s-2')).toContain('borrador');
    expect(await e.speak('qué entendiste', 's-2')).toContain(
      '1. organizar una mudanza pequeña 2. es el viernes',
    );
    expect(await e.jobs()).toEqual([]);
  });

  it('paso 3: «sí», «listo» y las frases dentro de un dictado no autorizan; la doble orden envía una vez', async () => {
    const e = await paired();
    await e.open('s-1');
    await e.speak('organizar una mudanza', 's-1');
    for (const text of [
      'sí',
      'listo',
      'la caja dice listo procesa en la tapa',
      'listo procesa los datos',
    ]) {
      await e.speak(text, 's-1');
    }
    await e.post((at) =>
      intent('AMAZON.YesIntent', {}, { at, skillId: MY_SKILL, sessionId: 's-1' }),
    );
    expect(await e.jobs()).toEqual([]);

    // Sin una elección explícita, Jarvis pregunta aunque solo haya una IA habilitada.
    expect(await e.speak('listo, procesa', 's-1')).toContain('¿Lo hago con IA simulada?');
    expect(await e.jobs()).toEqual([]);
    expect(await e.speak('con ia simulada', 's-1')).toContain('Lo haré con IA simulada');
    expect(await e.speak('listo, procesa', 's-1')).toContain('Enviado a IA simulada');
    expect(await e.jobs()).toHaveLength(1);
    // La misma orden otra vez, sea el mismo `requestId` o uno nuevo: sin un segundo envío.
    await e.speak('listo, procesa', 's-1', 'amzn1.echo-api.request.repetida');
    await e.speak('listo, procesa', 's-1', 'amzn1.echo-api.request.repetida');
    await e.speak('listo, procesa', 's-1');
    expect(await e.jobs()).toHaveLength(1);
    await e.stop();
    const report: string[] = [];
    await statusCommand(
      { file: e.home.file, db: e.home.db },
      { out: (t) => report.push(t), err: (t) => report.push(t) },
      () => e.deps.provider,
    );
    expect(report.join('\n')).toMatch(/trabajos: 1 \(/);
  });

  it('paso 4: una entrega de ejemplo y «sí, guárdalo» repetido dejan un solo evento', async () => {
    const e = await paired();
    await e.open('s-1');
    expect(await e.speak('agrega 1 entrega', 's-1')).toBe('¿Cuál es el título?');
    await e.speak('informe de laboratorio', 's-1');
    const read = await e.speak('el 22 de diciembre a las 8 de la noche', 's-1');
    expect(read).toContain('informe de laboratorio');
    expect(await e.speak('sí, guárdalo', 's-1', 'amzn1.echo-api.request.guardar')).toBe(
      'Guardada.',
    );
    await e.speak('sí, guárdalo', 's-1', 'amzn1.echo-api.request.guardar');
    expect(await e.speak('sí, guárdalo', 's-1')).toContain('ya quedó guardado');
    await e.stop();

    const lines: string[] = [];
    const code = await calendarList(
      { db: e.home.db, file: e.home.file },
      { out: (t) => lines.push(t), err: (t) => lines.push(t) },
      () => e.deps.provider,
    );
    expect(code).toBe(0);
    const listing = lines.join('\n');
    expect(listing).toContain('informe de laboratorio');
    expect(listing.match(/informe de laboratorio/g)).toHaveLength(1);
    // `jarvis status` cuenta lo mismo sin mostrar contenido.
    const report: string[] = [];
    const status = await statusCommand(
      { file: e.home.file, db: e.home.db },
      { out: (t) => report.push(t), err: (t) => report.push(t) },
      () => e.deps.provider,
    );
    expect(status).toBe(0);
    expect(report.join('\n')).toContain('identidades activas: 1 de 1');
    expect(report.join('\n')).toContain('propuestas de calendario: 1');
    expect(report.join('\n')).toContain('eventos en el calendario simulado «Jarvis Pruebas»: 1');
    expect(report.join('\n')).not.toContain('informe de laboratorio');
    // Los registros del gateway no traen lo dicho.
    expect(e.lines.join('\n')).not.toContain('informe de laboratorio');
  });
});

describe('calendar list --file', () => {
  it('rechaza una configuración inválida o inexistente', async () => {
    const e = await echo();
    await e.stop();
    const lines: string[] = [];
    const output = { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) };
    expect(
      await calendarList({ db: e.home.db, file: 'no-existe.yaml' }, output, () => e.deps.provider),
    ).toBe(2);
    const calendarFileOnly = await calendarList(
      { db: e.home.db, file: e.home.file },
      output,
      () => e.deps.provider,
    );
    expect(calendarFileOnly).toBe(0);
    expect(lines.join('\n')).toContain('Jarvis Pruebas');
  });
});

describe('jarvis status', () => {
  it('cuenta sin contenido y rechaza archivos inexistentes o inválidos', async () => {
    const e = await echo();
    await e.stop();
    const lines: string[] = [];
    const output = { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) };
    expect(
      await statusCommand({ file: e.home.file, db: e.home.db }, output, () => e.deps.provider),
    ).toBe(0);
    expect(lines).toEqual([
      'identidades activas: 0 de 0',
      'borradores: 0',
      'trabajos: 0',
      'propuestas de calendario: 0',
      'acciones del calendario: 0',
      expect.stringContaining('eventos en el calendario simulado «Jarvis Pruebas»: 0'),
    ]);
    expect(
      await statusCommand({ file: 'no-existe.yaml', db: 'x.db' }, output, () => e.deps.provider),
    ).toBe(2);
    expect(
      await statusCommand(
        { file: 'config/demo.config.yaml', db: e.home.db },
        output,
        () => e.deps.provider,
      ),
    ).toBe(0);
  });
});
