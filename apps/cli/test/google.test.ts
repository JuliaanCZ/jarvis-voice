/**
 * Google Calendar de punta a punta con Google simulado: `jarvis google login/status/revoke`, el
 * gateway real en el bucle local y el guion del Echo. Ninguna prueba sale a la red de verdad.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { openPairing } from '@jarvis/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { launch, say } from '../../../packages/alexa/test/envelopes.js';
import { FakeGoogle } from '../../../packages/calendar-google/test/fake-google.js';
import { calendarList } from '../src/commands/calendar-list.js';
import {
  googleDoctorCheck,
  googleLogin,
  googleRevoke,
  googleStatus,
} from '../src/commands/google.js';
import type { GoogleCliDeps } from '../src/commands/google.js';
import { openGateway, type RunningGateway } from '../src/commands/gateway.js';
import { statusCommand } from '../src/commands/status.js';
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

const sink = () => {
  const lines: string[] = [];
  return {
    lines,
    output: { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) },
    text: () => lines.join('\n'),
  };
};

async function world(options: { backend?: 'google' | 'fake'; client?: boolean } = {}) {
  const home = installation();
  directories.push(home.directory);
  const config = readFileSync(home.file, 'utf8').replace(
    'backend: fake',
    `backend: ${options.backend ?? 'google'}`,
  );
  writeFileSync(home.file, config);
  const google = new FakeGoogle({ now: () => Date.now() });
  const clientFile = join(home.directory, 'data', 'google-client.json');
  const writeClient = () => {
    mkdirSync(dirname(clientFile), { recursive: true });
    writeFileSync(
      clientFile,
      JSON.stringify({
        installed: {
          client_id: google.clientId,
          client_secret: google.clientSecret,
          token_uri: 'https://oauth2.googleapis.com/token',
        },
      }),
    );
  };
  if (options.client !== false) writeClient();
  const deps = await testDeps();
  const account = { id: 'cuenta-A' };
  const opened: string[] = [];
  const cli: GoogleCliDeps = {
    keyProvider: () => deps.provider,
    google: { transport: () => google, now: () => Date.now() },
    openBrowser: async (authorizationUrl) => {
      opened.push(authorizationUrl);
      const url = new URL(authorizationUrl);
      if (account.id === 'deniega') {
        const back = new URL(url.searchParams.get('redirect_uri')!);
        back.search = new URLSearchParams({
          error: 'access_denied',
          state: url.searchParams.get('state')!,
        }).toString();
        await fetch(back);
        return;
      }
      const code = google.consent(url, { id: account.id });
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.search = new URLSearchParams({ code, state: url.searchParams.get('state')! }).toString();
      await fetch(back);
    },
  };
  const target = { file: home.file, db: home.db };
  const gatewayDeps = { ...deps, google: cli.google };
  return { home, google, deps, cli, target, account, opened, writeClient, gatewayDeps, clientFile };
}

type World = Awaited<ReturnType<typeof world>>;

async function login(w: World, resolution?: Parameters<typeof googleLogin>[1]) {
  const out = sink();
  const code = await googleLogin(w.target, resolution, out.output, w.cli);
  return { code, text: out.text() };
}

describe('jarvis google login / status / revoke', () => {
  it('vincula, crea «Jarvis Pruebas» y no muestra ningún secreto', async () => {
    const w = await world();
    const result = await login(w);
    expect(result.code).toBe(0);
    expect(result.text).toContain('Creé el calendario «Jarvis Pruebas»');
    expect(w.google.calendarIds()).toHaveLength(1);
    // Ni el secreto del cliente, ni los tokens, ni el verificador salen en pantalla.
    const state = new URL(w.opened[0]!);
    for (const secret of [w.google.clientSecret, w.google.calendarIds()[0]!]) {
      expect(result.text).not.toContain(secret);
    }
    expect(state.searchParams.get('scope')).toBe(
      'https://www.googleapis.com/auth/calendar.app.created',
    );
    expect(state.searchParams.get('code_challenge_method')).toBe('S256');

    const status = sink();
    expect(await googleStatus(w.target, { verify: false }, status.output, w.cli)).toBe(0);
    expect(status.text()).toContain('google: activo');
    expect(status.text()).toContain('calendario vinculado: «Jarvis Pruebas»');
    expect(status.text()).toContain('acciones abiertas: 0');
    // Un segundo login reutiliza el calendario.
    expect((await login(w)).text).toContain('Quedó vinculado el calendario «Jarvis Pruebas»');
    expect(w.google.calendarIds()).toHaveLength(1);
  });

  it('explica cada problema sin mostrar el archivo de cliente', async () => {
    const missing = await world({ client: false });
    const noFile = await login(missing);
    expect(noFile.code).toBe(1);
    expect(noFile.text).toContain('No encuentro el archivo de cliente OAuth');
    expect(missing.opened).toHaveLength(0);

    const web = await world();
    writeFileSync(
      web.clientFile,
      JSON.stringify({ web: { client_id: 'x', client_secret: 'SECRETO' } }),
    );
    const wrongType = await login(web);
    expect(wrongType.text).toContain('Aplicación de escritorio');
    expect(wrongType.text).not.toContain('SECRETO');

    const fake = await world({ backend: 'fake' });
    expect((await login(fake)).text).toContain('calendar.backend debe ser «google»');

    const denied = await world();
    denied.account.id = 'deniega';
    expect((await login(denied)).text).toContain('No se concedió el permiso');
    expect(denied.google.calendarIds()).toHaveLength(0);
  });

  it('con una creación incierta pide resolver; --asociar y --crear-nuevo la resuelven', async () => {
    const w = await world();
    w.google.fail('calendars.insert', { kind: 'lose' });
    expect((await login(w)).text).toContain('--asociar');
    const status = sink();
    await googleStatus(w.target, { verify: false }, status.output, w.cli);
    expect(status.text()).toContain('creación del calendario incierta');

    const before = w.opened.length;
    expect((await login(w)).code).toBe(1);
    expect(w.opened).toHaveLength(before);

    const id = w.google.calendarIds()[0]!;
    expect(
      (await login(w, { kind: 'asociar', calendarId: 'otro@group.calendar.google.com' })).code,
    ).toBe(1);
    expect((await login(w, { kind: 'asociar', calendarId: id })).code).toBe(0);
    expect(w.google.calendarIds()).toHaveLength(1);

    const other = await world();
    other.google.fail('calendars.insert', { kind: 'lose' });
    await login(other);
    expect((await login(other, { kind: 'crear_nuevo' })).code).toBe(0);
    expect(other.google.calendarIds()).toHaveLength(2);
  });

  it('status --verificar detecta un calendario borrado y revoke lo deja todo en su sitio', async () => {
    const w = await world();
    await login(w);
    const id = w.google.calendarIds()[0]!;
    w.google.dropCalendar(id);
    const status = sink();
    await googleStatus(w.target, { verify: true }, status.output, w.cli);
    expect(status.text()).toContain('no es accesible');

    const fresh = await world();
    await login(fresh);
    const revoked = sink();
    expect(await googleRevoke(fresh.target, revoked.output, fresh.cli)).toBe(0);
    expect(revoked.text()).toContain('Google confirmó la revocación');
    expect(revoked.text()).toContain('siguen en tu cuenta');
    expect(fresh.google.calendarIds()).toHaveLength(1);
    const after = sink();
    await googleStatus(fresh.target, { verify: false }, after.output, fresh.cli);
    expect(after.text()).toContain('google: revocado');
    const again = sink();
    await googleRevoke(fresh.target, again.output, fresh.cli);
    expect(again.text()).toContain('No había ningún acceso');
  });

  it('revoke sin conexión deshabilita en local y avisa de lo pendiente', async () => {
    const w = await world();
    await login(w);
    w.google.fail('revoke', { kind: 'network' });
    const out = sink();
    expect(await googleRevoke(w.target, out.output, w.cli)).toBe(1);
    expect(out.text()).toContain('Acceso deshabilitado en esta computadora');
    expect(out.text()).toContain('Google no confirmó la revocación');
    const status = sink();
    await googleStatus(w.target, { verify: false }, status.output, w.cli);
    expect(status.text()).toContain('revocación pendiente en Google');
    expect(await googleRevoke(w.target, sink().output, w.cli)).toBe(0);
  });
});

describe('jarvis doctor: comprobación de Google (sin red)', () => {
  it('solo aplica con backend google y lo dice sin tocar la red', async () => {
    const fake = await world({ backend: 'fake' });
    expect(
      await googleDoctorCheck(
        { file: fake.home.file, db: fake.home.db },
        NOW,
        fake.cli.keyProvider,
      ),
    ).toBeUndefined();
    expect(await googleDoctorCheck({ file: 'no-existe.yaml', db: undefined }, NOW)).toBeUndefined();

    const w = await world();
    const call = (db: string | undefined = w.home.db, now = NOW) =>
      googleDoctorCheck({ file: w.home.file, db }, now, w.cli.keyProvider);
    expect(
      await googleDoctorCheck({ file: w.home.file, db: undefined }, NOW, w.cli.keyProvider),
    ).toMatchObject({
      level: 'aviso',
      detail: expect.stringContaining('--db'),
    });
    expect(await call()).toMatchObject({
      level: 'aviso',
      detail: expect.stringContaining('sin acceso'),
    });
    await login(w);
    expect(await call()).toEqual({ level: 'ok', detail: 'activo, calendario «Jarvis Pruebas»' });
    rmSync(w.clientFile);
    expect(await call()).toMatchObject({
      level: 'aviso',
      detail: expect.stringContaining('archivo de cliente'),
    });
    w.writeClient();
    await googleRevoke(w.target, sink().output, w.cli);
    const afterRevoke = w.google.requests.length;
    expect(await call()).toMatchObject({
      level: 'aviso',
      detail: expect.stringContaining('revocado'),
    });
    // Ninguna de estas comprobaciones llamó a Google (revoke es lo único que lo hizo).
    expect(w.google.requests.length - afterRevoke).toBe(0);
  });

  it('avisa antes de que caduque el modo Testing', async () => {
    const w = await world();
    writeFileSync(
      w.home.file,
      readFileSync(w.home.file, 'utf8').replace(
        'reminders:',
        'google: { audience: testing }, reminders:',
      ),
    );
    await login(w);
    const week = 7 * 24 * 3_600_000;
    const call = (now: number) =>
      googleDoctorCheck({ file: w.home.file, db: w.home.db }, now, w.cli.keyProvider);
    expect(await call(NOW + 3_600_000)).toMatchObject({ level: 'ok' });
    expect(await call(NOW + week - 3_600_000)).toMatchObject({
      level: 'aviso',
      detail: expect.stringContaining('caduca en menos de un día'),
    });
    expect(await call(NOW + week + 1)).toMatchObject({
      level: 'aviso',
      detail: expect.stringContaining('ya caducó'),
    });
  });
});

/* ---------- el guion del Echo con Google ---------- */

async function echo(options: Parameters<typeof world>[0] & { budgetMs?: number } = {}) {
  const w = await world(options);
  const lines: string[] = [];
  const logged = { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) };
  await login(w);
  const code = await withStorage(
    w.home.file,
    w.home.db,
    w.deps.provider,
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
  let gateway: RunningGateway | undefined;
  const boot = async () => {
    const opened = await openGateway({ file: w.home.file, db: w.home.db, port: 0 }, logged, {
      ...w.gatewayDeps,
      ...(options.budgetMs !== undefined ? { budgetMs: options.budgetMs } : {}),
    });
    if (!opened.ok) throw new Error(`no abrió: ${lines.join(' | ')}`);
    gateway = opened.gateway;
    running.push(gateway);
    port = gateway.port;
  };
  await boot();
  let tick = 0;
  const post = async (build: (at: number) => unknown) => {
    vi.setSystemTime(Date.now() + (tick += 1_500));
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
  await speak(code, 's-0');
  const stop = async () => {
    if (!gateway) return;
    await gateway.stop();
    running.pop();
    gateway = undefined;
  };
  let lastRead = '';
  const dictate = async (session: string, requestId?: string) => {
    await open(session);
    await speak('agrega 1 entrega', session);
    await speak('informe de laboratorio', session);
    lastRead = await speak('el 22 de diciembre a las 8 de la noche', session);
    return speak('sí, guárdalo', session, requestId);
  };
  const actions = () =>
    withStorage(w.home.file, w.home.db, w.deps.provider, ({ store }) =>
      store.transaction((tx) => tx.listActions()),
    );
  return {
    ...w,
    lines,
    open,
    speak,
    dictate,
    read: () => lastRead,
    actions,
    stop,
    restart: async () => {
      await stop();
      await boot();
    },
    calendarId: () => w.google.calendarIds()[0]!,
    events: () =>
      w.google.allEvents(w.google.calendarIds()[0]!).filter((e) => e.status !== 'cancelled'),
  };
}

describe('guion del Echo con Google', () => {
  it('guarda en «Jarvis Pruebas», repetir «sí, guárdalo» no duplica y nunca toca el principal', async () => {
    const e = await echo();
    expect(await e.dictate('s-1', 'amzn1.echo-api.request.guardar')).toBe('Guardada.');
    await e.speak('sí, guárdalo', 's-1', 'amzn1.echo-api.request.guardar');
    expect(await e.speak('sí, guárdalo', 's-1')).toContain('ya quedó guardado');
    expect(e.events()).toHaveLength(1);
    expect(e.google.count('events.insert')).toBe(1);

    // Dictarlo de nuevo en otra sesión lo reconoce como duplicado en Google.
    await e.dictate('s-2');
    expect(e.read()).toContain('Ya tienes');
    expect(e.google.count('events.insert')).toBe(1);

    // Solo el calendario vinculado: nada de «primary» ni de otros IDs, y nunca calendarList.
    for (const request of e.google.requests) {
      expect(request.path).not.toMatch(/\/calendars\/primary|calendarList|users\/me/);
    }
    await e.stop();
    const listing = sink();
    expect(
      await calendarList(
        { db: e.home.db, file: e.home.file },
        listing.output,
        () => e.deps.provider,
        e.cli.google,
      ),
    ).toBe(0);
    expect(listing.text()).toContain('informe de laboratorio');
    expect(listing.text().match(/informe de laboratorio/g)).toHaveLength(1);
    const status = sink();
    expect(
      await statusCommand(
        { file: e.home.file, db: e.home.db },
        status.output,
        () => e.deps.provider,
      ),
    ).toBe(0);
    expect(status.text()).toContain('calendario: Google');
    expect(status.text()).not.toContain('informe de laboratorio');
    expect(e.lines.join('\n')).not.toContain('informe de laboratorio');
  });

  it('sin conexión no dice «Guardada»: queda incierta y se confirma después', async () => {
    const e = await echo();
    e.google.fail('events.insert', { kind: 'network' });
    const reply = await e.dictate('s-1');
    expect(reply).toContain('todavía no está confirmado');
    expect(reply).not.toContain('Guardada');
    expect(e.events()).toHaveLength(0);
    expect((await e.actions()).map((a) => a.status)).toEqual(['incierta']);

    // Vuelve la conexión: el siguiente turno lo reintenta tras la espera (1 s) y queda un solo evento.
    await e.open('s-2');
    expect(e.events()).toHaveLength(1);
    expect((await e.actions()).map((a) => a.status)).toEqual(['hecha']);
  });

  it('si la respuesta se pierde pero el evento sí se creó, se reconcilia sin duplicar', async () => {
    const e = await echo();
    e.google.fail('events.insert', { kind: 'lose' });
    expect(await e.dictate('s-1')).toContain('todavía no está confirmado');
    expect(e.events()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 10_000);
    await e.open('s-2');
    expect(e.events()).toHaveLength(1);
    expect((await e.actions()).map((a) => a.status)).toEqual(['hecha']);
    expect(e.google.count('events.insert')).toBe(1);
  });

  it('una llamada que se cuelga no retiene al Echo: pasado el plazo queda incierta', async () => {
    const e = await echo({ budgetMs: 40 });
    e.google.fail('events.insert', { kind: 'hang', apply: false });
    const started = performance.now();
    const reply = await e.dictate('s-1');
    expect(reply).toContain('todavía no está confirmado');
    expect(performance.now() - started).toBeLessThan(5_000);
    expect((await e.actions()).map((a) => a.status)).toEqual(['incierta']);
    expect(e.events()).toHaveLength(0);
  });

  it('con el acceso revocado o el calendario perdido no se guarda y se avisa', async () => {
    const revoked = await echo();
    await revoked.stop();
    await googleRevoke(revoked.target, sink().output, revoked.cli);
    await revoked.restart();
    expect(revoked.lines.join('\n')).toContain('Google Calendar no está disponible (revocado)');
    await revoked.open('s-1');
    expect(await revoked.speak('agrega 1 entrega', 's-1')).toContain(
      'no puedo guardar en tu calendario',
    );
    expect(revoked.google.count('events.insert')).toBe(0);

    const lost = await echo();
    await lost.stop();
    lost.google.dropCalendar(lost.calendarId());
    await lost.restart();
    expect(lost.lines.join('\n')).toContain('calendario_inaccesible');
    await lost.open('s-1');
    expect(await lost.speak('agrega 1 entrega', 's-1')).toContain(
      'no puedo guardar en tu calendario',
    );
  });

  it('cambiar de calendario con acciones abiertas no las mueve ni las escribe en el nuevo', async () => {
    const e = await echo();
    e.google.fail('events.insert', { kind: 'network' });
    await e.dictate('s-1');
    expect((await e.actions()).map((a) => a.status)).toEqual(['incierta']);
    await e.stop();

    // Se vuelve al calendario simulado: la acción abierta es de Google y no se toca.
    writeFileSync(
      e.home.file,
      readFileSync(e.home.file, 'utf8').replace('backend: google', 'backend: fake'),
    );
    const out = sink();
    await e.restart();
    vi.setSystemTime(Date.now() + 60_000);
    await e.open('s-2');
    vi.setSystemTime(Date.now() + 10_000);
    await e.open('s-3');
    expect((await e.actions()).map((a) => a.status)).toEqual(['incierta']);
    expect(e.events()).toHaveLength(0);
    await e.stop();
    await googleStatus(e.target, { verify: false }, out.output, e.cli);
    expect(out.text()).toContain('1 para otro calendario');
    const listing = sink();
    await calendarList(
      { db: e.home.db, file: e.home.file },
      listing.output,
      () => e.deps.provider,
      e.cli.google,
    );
    expect(listing.text()).not.toContain('informe de laboratorio');
  });
});
