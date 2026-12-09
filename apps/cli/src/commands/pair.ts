/**
 * `jarvis pair`: abre una ventana de emparejamiento explícita y espera a que un Echo la use.
 * `pair status` muestra las identidades (sin huellas) y `pair revoke` retira una.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import { ConfigReadError, formatResult, loadConfigFile } from '@jarvis/config';
import {
  closePairing,
  openPairing,
  pairingStatus,
  PAIRING_TTL_MS,
  revokeIdentity,
  type PairingDeps,
} from '@jarvis/core';
import type { KeyProvider } from '@jarvis/security';

import { systemKeyProvider } from '../system-key.js';
import type { Output } from './config-validate.js';
import { openStorage, reportOpenError } from './gateway.js';

export interface PairCommand {
  file: string;
  db: string;
}

export interface PairRuntime {
  keyProvider(): KeyProvider;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Solo pruebas: un código fijo. */
  random?: () => number;
  /** Termina la espera (Ctrl+C). */
  signal?: AbortSignal;
}

export const productionPair: PairRuntime = {
  keyProvider: systemKeyProvider,
  now: Date.now,
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
};

const POLL_MS = 1_000;

async function withInstallation(
  command: PairCommand,
  output: Output,
  runtime: PairRuntime,
  use: (deps: PairingDeps, storage: Awaited<ReturnType<typeof openStorage>>) => Promise<number>,
): Promise<number> {
  let config;
  try {
    const loaded = loadConfigFile(command.file);
    if (!loaded.config) {
      output.err(formatResult(loaded.result));
      return 1;
    }
    config = loaded.config;
  } catch (error) {
    if (error instanceof ConfigReadError) {
      output.err(error.message);
      return 2;
    }
    throw error;
  }
  if (config.installation.mode === 'demo') {
    output.err('installation.mode: demo no admite emparejar: usa un archivo con mode: local');
    return 1;
  }
  let storage;
  try {
    storage = await openStorage(config, resolve(command.db), runtime.keyProvider());
  } catch (error) {
    return reportOpenError(error, output);
  }
  try {
    const deps: PairingDeps = {
      store: storage.store,
      clock: { now: runtime.now },
      fingerprint: storage.fingerprint,
      newId: (kind) => `${kind}-${randomUUID()}`,
    };
    return await use(deps, storage);
  } finally {
    await storage.store.close();
  }
}

const time = (at: number) => new Date(at).toLocaleTimeString('es-US');

/** Códigos de salida: 0 emparejado, 1 la ventana terminó sin emparejar o hay un problema, 2 uso. */
export async function pairOpen(
  command: PairCommand,
  output: Output,
  runtime: PairRuntime = productionPair,
): Promise<number> {
  return withInstallation(command, output, runtime, async (deps) => {
    const opened = await openPairing(deps, runtime.random);
    output.out(
      `Ventana de emparejamiento abierta hasta las ${time(opened.expiresAt)} ` +
        `(${PAIRING_TTL_MS / 60_000} minutos, un solo uso, cinco intentos).`,
    );
    output.out(`Código: ${opened.code}`);
    output.out(
      'En el Echo: «Alexa, abre asistente jarvis» y di el código dígito por dígito. ' +
        'Esperando…',
    );
    for (;;) {
      if (runtime.signal?.aborted) {
        await closePairing(deps);
        output.out('Ventana cerrada sin emparejar.');
        return 1;
      }
      const state = await pairingStatus(deps);
      if (state.status === 'consumida') {
        const identities = await deps.store.transaction((tx) => tx.listIdentities());
        const latest = identities.reduce((a, b) => (b.pairedAt >= a.pairedAt ? b : a));
        const person = latest.personSeen ? 'sí' : 'no';
        output.out(`Emparejado: identidad ${latest.id} (Alexa entregó personId: ${person}).`);
        return 0;
      }
      if (state.status === 'cerrada') {
        output.out(
          'La ventana se cerró sin emparejar (cinco intentos fallidos o una ventana nueva).',
        );
        return 1;
      }
      if (state.status === 'vencida') {
        output.out('La ventana venció sin emparejar. Vuelve a ejecutar «jarvis pair».');
        return 1;
      }
      await runtime.sleep(POLL_MS);
    }
  });
}

export async function pairStatus(
  command: PairCommand,
  output: Output,
  runtime: PairRuntime = productionPair,
): Promise<number> {
  return withInstallation(command, output, runtime, async (deps) => {
    const window = await pairingStatus(deps);
    const detail =
      window.expiresAt === null
        ? ''
        : ` (vence ${time(window.expiresAt)}, intentos fallidos: ${window.failedAttempts})`;
    output.out(`Ventana de emparejamiento: ${window.status}${detail}`);
    const identities = await deps.store.transaction((tx) => tx.listIdentities());
    if (identities.length === 0) output.out('Sin identidades emparejadas.');
    for (const identity of identities) {
      const state = identity.revokedAt === null ? 'activa' : 'revocada';
      output.out(
        `${identity.id}  ${state}  alta ${new Date(identity.pairedAt).toISOString()}  ` +
          `personId: ${identity.personSeen ? 'visto' : 'no visto'}`,
      );
    }
    return 0;
  });
}

export async function pairRevoke(
  command: PairCommand & { id: string },
  output: Output,
  runtime: PairRuntime = productionPair,
): Promise<number> {
  return withInstallation(command, output, runtime, async (deps) => {
    if (await revokeIdentity(deps, command.id)) {
      output.out(
        `Identidad ${command.id} revocada: ya no abre nada. Para volver a usarla, «jarvis pair».`,
      );
      return 0;
    }
    output.err('No hay una identidad activa con ese identificador. Mira «jarvis pair status».');
    return 1;
  });
}
