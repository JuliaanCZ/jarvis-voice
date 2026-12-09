/**
 * El calendario al que escribe esta instalación: el simulado (con su archivo cifrado) o el de
 * Google, ya vinculado con `jarvis google login`. Todo lo demás (gateway, `calendar list`,
 * `google status`) habla con esto y no sabe cuál es.
 */
import { resolve } from 'node:path';

import { FakeCalendar } from '@jarvis/calendar-fake';
import {
  ClientFileError,
  fetchTransport,
  GoogleIntegration,
  GoogleStateStore,
  googleFile,
  readClientFile,
  type Transport,
  type Unavailable,
} from '@jarvis/calendar-google';
import type { JarvisConfig } from '@jarvis/config';
import {
  CalendarAuthError,
  type CalendarCall,
  type CalendarEvent,
  type CalendarPort,
} from '@jarvis/core';
import type { FieldCipher } from '@jarvis/security';

export const DEFAULT_CLIENT_FILE = 'data/google-client.json';

export interface GoogleDeps {
  /** Producción habla con Google; las pruebas inyectan un Google simulado. */
  transport(): Transport;
  now?: () => number;
}

export const productionGoogleDeps: GoogleDeps = { transport: fetchTransport };

export interface CalendarBinding {
  backend: 'fake' | 'google';
  port: CalendarPort;
  /** Lo que se guarda como destino de las propuestas: el ID del calendario, o el nombre si es el simulado. */
  destination: string;
  /** El nombre que se dice en voz alta. */
  name: string;
  /** Solo en Google. */
  id?: string;
  /** ¿Se puede escribir ahora? */
  available(): boolean;
  /** Por qué no, para decirlo al arrancar. */
  unavailableReason(): Unavailable | null;
  /** Persiste el simulado; en Google no hace nada. */
  save(): void;
  list(call?: CalendarCall): Promise<CalendarEvent[]>;
  exists(key: string, call?: CalendarCall): Promise<boolean>;
}

/** Un puerto que nunca escribe: ocupa el lugar del adaptador mientras la integración está detenida. */
const stopped: CalendarPort = {
  backend: 'google',
  serves: () => false,
  insert: () => Promise.reject(new CalendarAuthError()),
  get: () => Promise.reject(new CalendarAuthError()),
  findByDedupe: () => Promise.reject(new CalendarAuthError()),
  list: () => Promise.reject(new CalendarAuthError()),
};

/** La ruta del archivo de cliente OAuth, relativa a la carpeta del archivo de configuración. */
export function clientFilePath(config: JarvisConfig, baseDir: string): string {
  return resolve(baseDir, config.calendar.google?.clientFile ?? DEFAULT_CLIENT_FILE);
}

export interface BindingInput {
  config: JarvisConfig;
  baseDir: string;
  db: string;
  cipher: FieldCipher;
  fake: FakeCalendar;
  saveFake(): void;
  google: GoogleDeps;
}

export async function openBinding(input: BindingInput): Promise<CalendarBinding> {
  const { config } = input;
  const name = config.calendar.name;
  if (config.calendar.backend === 'fake') {
    const { fake } = input;
    return {
      backend: 'fake',
      port: fake,
      destination: name,
      name,
      available: () => true,
      unavailableReason: () => null,
      save: input.saveFake,
      list: (call) => fake.list(name, call),
      exists: async (key, call) => (await fake.findByDedupe(name, key, call)).length > 0,
    };
  }

  let client;
  try {
    client = readClientFile(clientFilePath(config, input.baseDir));
  } catch (error) {
    if (!(error instanceof ClientFileError)) throw error;
    client = { problem: error.problem };
  }
  const integration = await GoogleIntegration.open({
    store: new GoogleStateStore(googleFile(input.db), input.cipher, config.installation.id),
    transport: input.google.transport(),
    client,
    clock: { now: input.google.now ?? Date.now },
    audience: config.calendar.google?.audience ?? 'personal',
  });
  const port = integration.calendar ?? stopped;
  const id = integration.calendarId();
  return {
    backend: 'google',
    port,
    destination: id ?? name,
    name: integration.calendarName() ?? name,
    ...(id ? { id } : {}),
    available: () => integration.available(),
    unavailableReason: () => integration.unavailableReason(),
    save: () => undefined,
    list: (call) => (id ? port.list(id, call) : Promise.resolve([])),
    exists: async (key, call) => (id ? (await port.findByDedupe(id, key, call)).length > 0 : false),
  };
}
