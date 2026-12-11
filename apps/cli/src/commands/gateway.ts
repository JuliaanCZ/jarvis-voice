/**
 * `jarvis gateway`: el servicio que recibe las solicitudes de Alexa en 127.0.0.1. Es el modo
 * operativo: exige una configuración válida con `--strict` (también las frases calibradas) y solo
 * funciona con una base persistente.
 */
import { resolve } from 'node:path';

import { Endpoint, AlexaService, officialVerifiers, RequestVerifier } from '@jarvis/alexa';
import type { Verifier } from 'ask-sdk-express-adapter';
import { ConfigReadError, formatResult, loadConfigFile, type JarvisConfig } from '@jarvis/config';
import { StoreConflictError, TICK_MS } from '@jarvis/core';
import { Gateway, SlidingWindowLimiter, startListener } from '@jarvis/gateway';
import {
  DecryptionError,
  deriveKeys,
  KeyUnavailableError,
  type KeyProvider,
} from '@jarvis/security';

import { systemKeyProvider } from '../system-key.js';
import { openBinding, productionGoogleDeps, type GoogleDeps } from './calendar-binding.js';
import { calendarFile, loadCalendar, saveCalendar } from './calendar-file.js';
import type { Output } from './config-validate.js';
import { createGatewayCore } from './gateway-core.js';
import { fakeAiSettings } from './providers.js';

/** Muy por encima de lo que genera un Echo, muy por debajo de lo que sirve a un atacante. */
export const RATE_LIMIT = { max: 60, windowMs: 60_000 } as const;

export interface GatewayCommand {
  file: string;
  db: string;
  /** Solo pruebas: 0 pide un puerto libre. */
  port?: number | undefined;
}

export interface GatewayDeps {
  keyProvider(): KeyProvider;
  /** Producción usa los verificadores oficiales; las pruebas inyectan una firma simulada. */
  verifiers(): { signature: Verifier; timestamp?: Verifier };
  now?: () => number;
  /** Solo con `calendar.backend: google`. Producción habla con Google; las pruebas, con uno simulado. */
  google?: GoogleDeps;
  /** Lo que se espera al calendario dentro de un turno; por omisión 2,5 s. Solo pruebas. */
  budgetMs?: number;
}

export const productionDeps: GatewayDeps = {
  keyProvider: systemKeyProvider,
  verifiers: officialVerifiers,
};

export interface RunningGateway {
  port: number;
  stop(): Promise<void>;
}

export type Opened = { ok: true; gateway: RunningGateway } | { ok: false; code: number };

/** Lo que el gateway comparte con los demás modos: configuración, almacenamiento y calendario. */
export async function openStorage(config: JarvisConfig, db: string, provider: KeyProvider) {
  const { fingerprint, cipher } = deriveKeys(await provider.getKey(), config.installation.id);
  const { openSqliteStore } = await import('@jarvis/store-sqlite');
  const store = await openSqliteStore({
    file: db,
    installationId: config.installation.id,
    keyProvider: provider,
  });
  const file = calendarFile(db);
  const fake = loadCalendar(file, cipher, config.installation.id);
  return {
    store,
    fingerprint,
    cipher,
    calendar: { fake, save: () => saveCalendar(file, cipher, config.installation.id, fake) },
  };
}

export function reportOpenError(error: unknown, output: Output): number {
  if (error instanceof ConfigReadError) {
    output.err(error.message);
    return 2;
  }
  const known = [KeyUnavailableError, DecryptionError, StoreConflictError];
  if (known.some((kind) => error instanceof kind)) output.err((error as Error).message);
  else output.err('no se pudo abrir el almacenamiento');
  return 1;
}

export async function openGateway(
  command: GatewayCommand,
  output: Output,
  deps: GatewayDeps = productionDeps,
): Promise<Opened> {
  let loaded;
  try {
    loaded = loadConfigFile(command.file, { strict: true });
  } catch (error) {
    return { ok: false, code: reportOpenError(error, output) };
  }
  const { result, config, baseDir } = loaded;
  if (!config) {
    output.err(formatResult(result));
    output.err(
      'El gateway operativo exige una configuración válida con --strict: todas las frases ' +
        'de control calibradas. Para calibrarlas usa «jarvis calibrate start».',
    );
    return { ok: false, code: 1 };
  }
  if (config.installation.mode === 'demo') {
    output.err(
      'installation.mode: demo no admite el gateway: la demostración no exige calibración. ' +
        'Usa un archivo con mode: local y tu propio skillId.',
    );
    return { ok: false, code: 1 };
  }
  if (config.alexa.ingress !== 'direct') {
    output.err('alexa.ingress: bridge todavía no está disponible; usa direct');
    return { ok: false, code: 1 };
  }

  let storage;
  try {
    storage = await openStorage(config, resolve(command.db), deps.keyProvider());
  } catch (error) {
    return { ok: false, code: reportOpenError(error, output) };
  }

  let binding;
  try {
    binding = await openBinding({
      config,
      baseDir,
      db: resolve(command.db),
      cipher: storage.cipher,
      fake: storage.calendar.fake,
      saveFake: storage.calendar.save,
      google: deps.google ?? productionGoogleDeps,
    });
  } catch (error) {
    await storage.store.close();
    return { ok: false, code: reportOpenError(error, output) };
  }
  if (!binding.available()) {
    output.err(
      `Google Calendar no está disponible (${binding.unavailableReason()}): no se guardará nada ` +
        'hasta resolverlo. Revisa «jarvis google status».',
    );
  }

  const core = await createGatewayCore({
    store: storage.store,
    fingerprint: storage.fingerprint,
    config,
    binding,
    now: deps.now,
    ...(deps.budgetMs !== undefined ? { budgetMs: deps.budgetMs } : {}),
  });
  const clock = { now: core.deps.clock.now };
  const service = new AlexaService({
    store: storage.store,
    fingerprint: storage.fingerprint,
    clock,
    newId: core.deps.newId,
    turno: core.turno,
  });
  const verifiers = deps.verifiers();
  const endpoint = new Endpoint({
    verifier: new RequestVerifier({
      signature: verifiers.signature,
      ...(verifiers.timestamp ? { timestamp: verifiers.timestamp } : {}),
      skillId: config.alexa.skillId,
      now: clock.now,
    }),
    service,
  });
  const gateway = new Gateway({
    endpoint,
    limiter: new SlidingWindowLimiter(RATE_LIMIT.max, RATE_LIMIT.windowMs, clock.now),
    // Solo estado y motivo: nunca cuerpos, cabeceras ni texto dictado.
    log: (status, reason) => output.out(`gateway: ${status} ${reason}`),
  });
  const listener = await startListener(gateway, {
    port: command.port ?? config.remote.gatewayPort,
  });
  if (fakeAiSettings(config).enabled) {
    output.out(
      'AVISO: la IA simulada está habilitada (testing.fakeAi): los pedidos «se envían» a una IA ' +
        'ficticia, sin red ni cuentas. Es solo para pruebas.',
    );
  }
  const timer = setInterval(() => {
    core.tick().catch(() => output.err('no se pudo actualizar el estado'));
  }, TICK_MS);

  return {
    ok: true,
    gateway: {
      port: listener.port,
      async stop() {
        clearInterval(timer);
        await listener.close();
        await storage.store.close();
      },
    },
  };
}

/** Códigos de salida: 0 bien, 1 configuración o almacenamiento no utilizable, 2 archivo ilegible. */
export async function gatewayCommand(
  command: GatewayCommand,
  output: Output,
  deps: GatewayDeps = productionDeps,
): Promise<number> {
  const opened = await openGateway(command, output, deps);
  if (!opened.ok) return opened.code;
  output.out(
    `Gateway operativo en 127.0.0.1:${opened.gateway.port} (solo POST /alexa). Ctrl+C para detenerlo.`,
  );
  await new Promise<void>((done) => {
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
  await opened.gateway.stop();
  output.out('Gateway detenido.');
  return 0;
}
