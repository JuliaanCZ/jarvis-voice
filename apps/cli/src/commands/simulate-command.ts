import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

import { FakeCalendar } from '@jarvis/calendar-fake';
import { EXAMPLE_INSTALLATION_ID } from '@jarvis/config';
import { StoreConflictError, TICK_MS, type Store } from '@jarvis/core';
import {
  DecryptionError,
  deriveKeys,
  KeyUnavailableError,
  MemoryKeyProvider,
  type KeyProvider,
} from '@jarvis/security';
import { createMemoryStore } from '@jarvis/store-memory';

import { systemKeyProvider } from '../system-key.js';
import { calendarFile, loadCalendar, saveCalendar } from './calendar-file.js';
import type { Output } from './config-validate.js';
import { createSimulator, runScript, SIMULATOR_HEADER } from './simulate.js';

export interface SimulateCommand {
  script?: string | undefined;
  /** Archivo SQLite persistente; exige la clave maestra de Windows. */
  db?: string | undefined;
}

async function openStorage(db: string | undefined, persistentKey: () => KeyProvider) {
  const keyProvider = db ? persistentKey() : new MemoryKeyProvider();
  if (!db) await keyProvider.init();
  const { fingerprint, cipher } = deriveKeys(await keyProvider.getKey(), EXAMPLE_INSTALLATION_ID);
  let store: Store;
  if (db) {
    const { openSqliteStore } = await import('@jarvis/store-sqlite');
    store = await openSqliteStore({
      file: db,
      installationId: EXAMPLE_INSTALLATION_ID,
      keyProvider,
    });
  } else {
    store = createMemoryStore(EXAMPLE_INSTALLATION_ID);
  }
  // Con --db el calendario simulado se comparte entre procesos; sin él, empieza vacío.
  const file = db ? calendarFile(db) : undefined;
  const calendar = file ? loadCalendar(file, cipher, EXAMPLE_INSTALLATION_ID) : new FakeCalendar();
  const save = file
    ? () => saveCalendar(file, cipher, EXAMPLE_INSTALLATION_ID, calendar)
    : () => undefined;
  return { store, fingerprint, calendar: { fake: calendar, save } };
}

async function interactive(storage: Awaited<ReturnType<typeof openStorage>>, output: Output) {
  output.out(`${SIMULATOR_HEADER}\nEscribe /ayuda para ver los controles y /salir para terminar.`);
  const simulator = await createSimulator({
    ...storage,
    baseTime: () => Date.now(),
    write: (line) => output.out(line),
  });
  const timer = setInterval(() => {
    simulator.tick().catch(() => output.err('no se pudo actualizar el estado'));
  }, TICK_MS);
  const input = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  // Con la entrada redirigida el fin del archivo cierra la lectura mientras se atiende la última
  // línea; entonces ya no hay a quién mostrarle el indicador.
  let closed = false;
  input.once('close', () => {
    closed = true;
  });
  const prompt = () => {
    if (!closed) input.prompt();
  };
  try {
    prompt();
    for await (const line of input) {
      if ((await simulator.line(line)) === 'salir') break;
      prompt();
    }
  } finally {
    clearInterval(timer);
    input.close();
  }
}

/** Códigos de salida: 0 bien, 1 almacenamiento no disponible, 2 guion ilegible o incorrecto. */
export async function simulateCommand(
  command: SimulateCommand,
  output: Output,
  persistentKey: () => KeyProvider = systemKeyProvider,
): Promise<number> {
  let script: string | undefined;
  if (command.script !== undefined) {
    try {
      script = readFileSync(command.script, 'utf8').replace(/^\uFEFF/, '');
    } catch {
      output.err(`no se pudo leer ${command.script}`);
      return 2;
    }
  }

  let storage: Awaited<ReturnType<typeof openStorage>>;
  try {
    storage = await openStorage(command.db, persistentKey);
  } catch (error) {
    const known = [KeyUnavailableError, DecryptionError, StoreConflictError];
    if (known.some((kind) => error instanceof kind)) output.err((error as Error).message);
    else output.err('no se pudo abrir el almacenamiento');
    return 1;
  }

  try {
    if (script === undefined) {
      await interactive(storage, output);
      return 0;
    }
    const ok = await runScript(script, { ...storage, write: (line) => output.out(line) });
    return ok ? 0 : 2;
  } finally {
    await storage.store.close();
  }
}
