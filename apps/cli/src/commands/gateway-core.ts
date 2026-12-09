/** El núcleo conectado al gateway: reloj del sistema, calendario simulado y ejecutor ficticio. */
import { randomUUID } from 'node:crypto';

import type { FakeCalendar } from '@jarvis/calendar-fake';
import type { JarvisConfig } from '@jarvis/config';
import {
  createTurno,
  Outbox,
  Runtime,
  type CoreDependencies,
  type Entrada,
  type Executor,
  type ProviderRef,
  type Salida,
  type Store,
} from '@jarvis/core';

const FICTIONAL: ProviderRef = { id: 'ficticio', profile: 'demo' };

export interface GatewayCore {
  turno(entrada: Entrada): Promise<Salida>;
  /** Cada 5 s: detecta suspensiones, vence lo caducado y atiende las colas. */
  tick(): Promise<void>;
  deps: CoreDependencies;
}

export interface GatewayCoreSettings {
  store: Store;
  fingerprint: CoreDependencies['fingerprint'];
  config: JarvisConfig;
  calendar: { fake: FakeCalendar; save(): void };
  now?: () => number;
}

/**
 * El ejecutor es ficticio hasta que lleguen los proveedores reales: no hace nada fuera del
 * proceso y no registra el contenido.
 */
const executor: Executor = { ejecutar: async () => 'hecho' };

export async function createGatewayCore(settings: GatewayCoreSettings): Promise<GatewayCore> {
  const { store, config } = settings;
  const deps: CoreDependencies = {
    store,
    clock: { now: settings.now ?? Date.now },
    newId: (kind) => `${kind}-${randomUUID()}`,
    fingerprint: settings.fingerprint,
  };
  const runtime = new Runtime(deps);
  await runtime.arrancar();
  const outbox = new Outbox(deps, runtime, settings.calendar.fake, {
    deliveryReminders: config.calendar.reminders.entrega,
  });
  const calendarName = config.calendar.name;
  const turno = createTurno(deps, runtime, {
    provider: () => FICTIONAL,
    providerName: () => 'Proveedor ficticio',
    timeZone: config.installation.timezone,
    phrases: config.alexa.phrases,
    maxPromptChars: config.limits.maxPromptChars,
    calendar: { name: calendarName, destino: 'fake' },
    duplicates: {
      exists: async (key) =>
        (await settings.calendar.fake.findByDedupe(calendarName, key)).length > 0,
    },
  });

  async function drain(): Promise<void> {
    await runtime.despachar(executor);
    await outbox.procesar();
    settings.calendar.save();
  }

  return {
    deps,
    async turno(entrada) {
      await runtime.observarReloj();
      const salida = await turno(entrada);
      await drain();
      return salida;
    },
    async tick() {
      await runtime.tick();
      await drain();
    },
  };
}
