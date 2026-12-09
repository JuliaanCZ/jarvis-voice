/** Instalación de prueba con Google simulado: la comparten las pruebas de google y de límites. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { FakeGoogle } from '../../../packages/calendar-google/test/fake-google.js';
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
