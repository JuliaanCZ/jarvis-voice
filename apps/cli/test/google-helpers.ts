/** Instalación de prueba con Google simulado: la comparten las pruebas de google y de límites. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { loadConfigFile } from '@jarvis/config';
import type { Entrada } from '@jarvis/core';
import { vi } from 'vitest';

import { FakeGoogle } from '../../../packages/calendar-google/test/fake-google.js';
import { openBinding } from '../src/commands/calendar-binding.js';
import { createGatewayCore } from '../src/commands/gateway-core.js';
import { openStorage } from '../src/commands/gateway.js';
import { googleLogin } from '../src/commands/google.js';
import type { GoogleCliDeps } from '../src/commands/google.js';
import { installation, testDeps } from './gateway-helpers.js';

/** Carpetas temporales a borrar al terminar cada prueba. */
export const directories: string[] = [];

export const sink = () => {
  const lines: string[] = [];
  return {
    lines,
    output: { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) },
    text: () => lines.join('\n'),
  };
};

export async function world(options: { backend?: 'google' | 'fake'; client?: boolean } = {}) {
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

export type World = Awaited<ReturnType<typeof world>>;

export async function login(w: World, resolution?: Parameters<typeof googleLogin>[1]) {
  const out = sink();
  const code = await googleLogin(w.target, resolution, out.output, w.cli);
  return { code, text: out.text() };
}

/**
 * Un gateway ya vinculado a Google con el reloj de la prueba (`vi.useFakeTimers` con `Date`):
 * cada frase avanza un segundo. Quien lo pide cierra los almacenes de `opened` al terminar.
 */
export async function startGateway(
  opened: { store: { close(): Promise<void> } }[],
  options: { budgetMs?: number; fakeAi?: boolean } = {},
) {
  const w = await world();
  await login(w);
  const loaded = loadConfigFile(w.home.file);
  const config = loaded.config!;
  if (options.fakeAi === false) delete config.testing?.fakeAi;
  const storage = await openStorage(config, w.home.db, w.deps.provider);
  opened.push(storage);
  const binding = await openBinding({
    config,
    baseDir: loaded.baseDir,
    db: w.home.db,
    cipher: storage.cipher,
    fake: storage.calendar.fake,
    saveFake: storage.calendar.save,
    google: w.cli.google,
  });
  const gateway = await createGatewayCore({
    store: storage.store,
    fingerprint: storage.fingerprint,
    config,
    binding,
    now: Date.now,
    ...(options.budgetMs !== undefined ? { budgetMs: options.budgetMs } : {}),
  });
  let counter = 0;
  const entry = (extra: Partial<Entrada>): Entrada => ({
    tipo: 'texto',
    usuario: 'persona-demo',
    sesion: 's-1',
    solicitud: `solicitud-${(counter += 1)}`,
    hora: Date.now(),
    ...extra,
  });
  const say = async (texto: string, sesion = 's-1') => {
    vi.setSystemTime(Date.now() + 1_000);
    return (await gateway.turno(entry({ texto, sesion }))).respuesta;
  };
  /** Todo hasta la lectura: solo falta «sí, guárdalo». */
  const dictate = async (title: string, date: string, sesion = 's-1') => {
    await say('agrega 1 entrega', sesion);
    await say(title, sesion);
    return say(date, sesion);
  };
  const readyToSave = (sesion = 's-1') =>
    dictate('informe de laboratorio', 'el 22 de diciembre a las 8 de la noche', sesion);
  const actions = () => storage.store.transaction((tx) => tx.listActions());
  const proposals = () => storage.store.transaction((tx) => tx.listProposals());
  const events = () =>
    w.google.allEvents(w.google.calendarIds()[0]!).filter((e) => e.status !== 'cancelled');
  return { w, gateway, binding, entry, say, dictate, readyToSave, actions, proposals, events };
}
