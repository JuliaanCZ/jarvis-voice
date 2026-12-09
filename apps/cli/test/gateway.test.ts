import { rmSync } from 'node:fs';

import { loadConfigFile } from '@jarvis/config';
import { openPairing } from '@jarvis/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { say, launch, USER_ID } from '../../../packages/alexa/test/envelopes.js';
import { calendarFile } from '../src/commands/calendar-file.js';
import { openGateway, type RunningGateway } from '../src/commands/gateway.js';
import {
  installation,
  MY_SKILL,
  pairUser,
  postAlexa,
  speech,
  testDeps,
  withStorage,
} from './gateway-helpers.js';

const mine = { skillId: MY_SKILL };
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

const capture = () => {
  const lines: string[] = [];
  return {
    lines,
    output: { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) },
  };
};

async function start(options: Parameters<typeof installation>[0] = {}) {
  const home = installation(options);
  directories.push(home.directory);
  const deps = await testDeps();
  const { lines, output } = capture();
  const open = () => openGateway({ file: home.file, db: home.db, port: 0 }, output, deps);
  return { home, deps, lines, output, open };
}

describe('jarvis gateway: arranque', () => {
  it('rechaza el modo demo, aunque su configuración sea válida', async () => {
    const context = await start();
    const { lines, output } = capture();
    const opened = await openGateway(
      { file: 'config/demo.config.yaml', db: context.home.db, port: 0 },
      output,
      context.deps,
    );
    expect(opened).toEqual({ ok: false, code: 1 });
    expect(lines.join('\n')).toContain('mode: demo no admite el gateway');
  });

  it('un archivo con mode: demo y un skillId real tampoco arranca', async () => {
    const { open, lines } = await start({ mode: 'demo' });
    expect(await open()).toEqual({ ok: false, code: 1 });
    expect(lines.join('\n')).toContain('configuración inválida');
  });

  it('rechaza una configuración con frases sin calibrar y señala cómo calibrarlas', async () => {
    const { open, lines } = await start({ calibrated: false });
    expect(await open()).toEqual({ ok: false, code: 1 });
    const text = lines.join('\n');
    expect(text).toContain('frase de control sin calibrar');
    expect(text).toContain('exige una configuración válida con --strict');
    expect(text).toContain('jarvis calibrate start');
  });

  it('rechaza un archivo inexistente con 2', async () => {
    const deps = await testDeps();
    const { output } = capture();
    const opened = await openGateway({ file: 'no-existe.yaml', db: 'x.db', port: 0 }, output, deps);
    expect(opened).toEqual({ ok: false, code: 2 });
  });

  it('con la configuración y la calibración en regla, escucha en el bucle local', async () => {
    const { open } = await start();
    const opened = await open();
    expect(opened.ok).toBe(true);
    if (opened.ok) running.push(opened.gateway);
  });
});

describe('jarvis gateway: de punta a punta con identidad emparejada', () => {
  async function ready() {
    const context = await start();
    await pairUser(context.home.file, context.home.db, context.deps.provider);
    const opened = await context.open();
    if (!opened.ok) throw new Error('no abrió');
    running.push(opened.gateway);
    return { ...context, port: opened.gateway.port, gateway: opened.gateway };
  }

  it('solo POST /alexa es operativa', async () => {
    const { port } = await ready();
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/alexa`)).status).toBe(405);
    expect((await fetch(`${base}/alexa`, { method: 'POST', body: '{}' })).status).toBe(400);
    expect((await fetch(`${base}/otra`, { method: 'POST', body: '{}' })).status).toBe(404);
  });

  it('dicta por partes, retoma tras reiniciar y guarda un evento una sola vez', async () => {
    const { port, gateway, home, deps, open, lines } = await ready();
    const speak = async (text: string, extra: Parameters<typeof say>[1] = {}) => {
      vi.setSystemTime(Date.now() + 1_000);
      return speech(await postAlexa(port, say(text, { at: Date.now(), ...mine, ...extra })));
    };
    expect(speech(await postAlexa(port, launch({ at: Date.now(), ...mine })))).toBe(
      'Hola. ¿Qué necesitas?',
    );
    expect(await speak('agrega una entrega')).toBeTruthy();
    await speak('informe de laboratorio');

    // El proceso se reinicia: el borrador sigue en la base.
    await gateway.stop();
    running.pop();
    const reopened = await open();
    if (!reopened.ok) throw new Error('no reabrió');
    running.push(reopened.gateway);
    const next = reopened.gateway.port;
    const again = async (text: string, extra: Parameters<typeof say>[1] = {}) => {
      vi.setSystemTime(Date.now() + 1_000);
      return speech(await postAlexa(next, say(text, { at: Date.now(), ...mine, ...extra })));
    };
    expect(await again('el 22 de diciembre a las 8 de la noche')).toContain('22 de diciembre');
    const requestId = 'amzn1.echo-api.request.fija';
    expect(await again('sí, guárdalo', { requestId })).toBe('Guardada.');
    // La misma solicitud repetida no guarda otro evento.
    await again('sí, guárdalo', { requestId });
    await vi.advanceTimersByTimeAsync(0);

    const { config } = loadConfigFile(home.file, { strict: true });
    await reopened.gateway.stop();
    running.pop();
    const events = await withStorage(home.file, home.db, deps.provider, async ({ calendar }) =>
      calendar.fake.all().filter((e) => e.calendarId === config?.calendar.name),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.summary).toContain('informe de laboratorio');
    expect(calendarFile(home.db)).toContain('.calendario');
    // Los registros solo traen estado y motivo.
    const logged = lines.join('\n');
    expect(logged).not.toContain('informe de laboratorio');
    expect(logged).not.toContain(USER_ID);
  });
});

describe('jarvis gateway: emparejar por voz y sobrevivir a un reinicio', () => {
  it('el código abre la identidad y el reinicio del gateway la conserva', async () => {
    const context = await start();
    const code = await withStorage(
      context.home.file,
      context.home.db,
      context.deps.provider,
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
    const first = await context.open();
    if (!first.ok) throw new Error('no abrió');
    running.push(first.gateway);
    const talk = async (port: number, build: (at: number) => unknown) => {
      vi.setSystemTime(Date.now() + 1_000);
      return speech(await postAlexa(port, build(Date.now())));
    };

    expect(await talk(first.gateway.port, (at) => launch({ at, ...mine }))).toContain(
      'todavía no está emparejada',
    );
    expect(await talk(first.gateway.port, (at) => say('0000', { at, ...mine }))).toContain(
      'todavía no',
    );
    expect(await talk(first.gateway.port, (at) => say(code, { at, ...mine }))).toContain(
      'quedó emparejado',
    );

    await first.gateway.stop();
    running.pop();
    const second = await context.open();
    if (!second.ok) throw new Error('no reabrió');
    running.push(second.gateway);
    expect(await talk(second.gateway.port, (at) => launch({ at, ...mine }))).toBe(
      'Hola. ¿Qué necesitas?',
    );
    // El código ya se usó: no vuelve a servir aunque el gateway se haya reiniciado.
    expect(
      await talk(second.gateway.port, (at) => say(code, { at, userId: 'otra', ...mine })),
    ).toContain('todavía no');
    expect(context.lines.join('\n')).not.toContain(code);
  });
});
