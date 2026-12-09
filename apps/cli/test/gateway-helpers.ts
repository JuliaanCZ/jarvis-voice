/** Instalaciones de prueba: configuración propia, calibración aprobada y claves en memoria. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MemoryKeyProvider } from '@jarvis/security';

import { USER_ID } from '../../../packages/alexa/test/envelopes.js';
import { fakeSignature, signedHeaders } from '../../../packages/alexa/test/fakes.js';
import { openStorage, type GatewayDeps } from '../src/commands/gateway.js';
import { loadConfigFile } from '@jarvis/config';

/** Un ID de skill con forma real armado al ejecutar, para no dejar uno en el código. */
export const MY_SKILL = ['amzn1', 'ask', 'skill', '12345678-1234-1234-1234-123456789abc'].join('.');
export const INSTALLATION = 'jv-abcdefghijklmnopqrstuvwxyz';

export function installation(options: { calibrated?: boolean; mode?: string } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis gateway '));
  const demo = readFileSync('config/demo.config.yaml', 'utf8');
  const file = join(directory, 'jarvis.config.yaml');
  writeFileSync(
    file,
    demo
      .replace('id: jv-demodemodemodemodemodemode', `id: ${INSTALLATION}`)
      .replace('mode: demo', `mode: ${options.mode ?? 'local'}`)
      .replace('amzn1.ask.skill.00000000-0000-0000-0000-000000000000', MY_SKILL),
  );
  if (options.calibrated !== false) {
    const at = '2026-12-01T00:00:00-05:00';
    const approved = [
      ['process', 'listo procesa'],
      ['save', 'si guardalo'],
      ['discard', 'si descartalo'],
      ['confirmSwitch', 'si cambia'],
    ].map(([intent, phrase]) => ({ intent, phrase, approvedAt: at }));
    writeFileSync(join(directory, 'calibration.json'), JSON.stringify({ version: 1, approved }));
  }
  mkdirSync(join(directory, 'datos'));
  return { directory, file, db: join(directory, 'datos', 'jarvis.db') };
}

export const keyProvider = async () => {
  const provider = new MemoryKeyProvider();
  await provider.init();
  return provider;
};

/** Las dependencias de prueba: firma simulada y la misma clave en todas las aperturas. */
export async function testDeps(): Promise<GatewayDeps & { provider: MemoryKeyProvider }> {
  const provider = await keyProvider();
  return {
    provider,
    keyProvider: () => provider,
    verifiers: () => ({ signature: fakeSignature }),
  };
}

export async function withStorage<T>(
  file: string,
  db: string,
  provider: MemoryKeyProvider,
  use: (storage: Awaited<ReturnType<typeof openStorage>>) => Promise<T>,
): Promise<T> {
  const { config } = loadConfigFile(file, { strict: true });
  if (!config) throw new Error('configuración de prueba inválida');
  const storage = await openStorage(config, db, provider);
  try {
    return await use(storage);
  } finally {
    await storage.store.close();
  }
}

export async function pairUser(
  file: string,
  db: string,
  provider: MemoryKeyProvider,
  userId = USER_ID,
): Promise<void> {
  await withStorage(file, db, provider, async ({ store, fingerprint }) => {
    await store.transaction((tx) =>
      tx.insertIdentity({
        id: 'i-1',
        userHash: fingerprint('usuario', userId),
        personHash: null,
        personSeen: false,
        pairedAt: Date.now(),
        revokedAt: null,
      }),
    );
  });
}

export async function postAlexa(port: number, body: unknown, options: { sign?: boolean } = {}) {
  const text = JSON.stringify(body);
  const response = await fetch(`http://127.0.0.1:${port}/alexa`, {
    method: 'POST',
    body: text,
    headers: options.sign === false ? {} : (signedHeaders(text) as Record<string, string>),
  });
  return { status: response.status, text: await response.text() };
}

export const speech = (response: { text: string }): string =>
  (JSON.parse(response.text).response?.outputSpeech?.ssml ?? '').replace(/<\/?speak>/g, '');
