/** El núcleo conectado al gateway: reloj del sistema, calendario simulado y ejecutor ficticio. */
import { randomUUID } from 'node:crypto';

import type { JarvisConfig } from '@jarvis/config';
import {
  createTurno,
  Outbox,
  Runtime,
  type CoreDependencies,
  type Entrada,
  type Executor,
  type Salida,
  type Store,
} from '@jarvis/core';

import type { CalendarBinding } from './calendar-binding.js';
import { isEnabledIn, providerCatalog } from './providers.js';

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
  binding: CalendarBinding;
  now?: () => number;
  /** Lo que se espera al calendario dentro de un turno (§5.4); por omisión 2,5 s. */
  budgetMs?: number;
}

/** El Echo no espera más: pasado esto la acción queda incierta y se verifica después. */
export const TURN_BUDGET_MS = 2_500;

const PENDING_REPLY =
  'Lo anoté, pero todavía no está confirmado en tu calendario. Lo sigo verificando; no lo repitas.';
const REFUSED_REPLY =
  'No pude guardarlo en tu calendario. Revisa Jarvis en tu computadora y vuelve a dictarlo.';

/**
 * El ejecutor es ficticio hasta que lleguen los proveedores reales: no hace nada fuera del
 * proceso y no registra el contenido.
 */
const executor: Executor = { ejecutar: async () => 'hecho' };

export async function createGatewayCore(settings: GatewayCoreSettings): Promise<GatewayCore> {
  const { store, config, binding } = settings;
  const deps: CoreDependencies = {
    store,
    clock: { now: settings.now ?? Date.now },
    newId: (kind) => `${kind}-${randomUUID()}`,
    fingerprint: settings.fingerprint,
  };
  const providers = providerCatalog(config);
  const runtime = new Runtime(deps, {
    jobTimeoutMs: config.limits.jobTimeoutSec * 1000,
    providerEnabled: isEnabledIn(providers),
  });
  await runtime.arrancar();
  const outbox = new Outbox(deps, runtime, binding.port, {
    deliveryReminders: config.calendar.reminders.entrega,
    // Solo se escribe al calendario vinculado y mientras la integración esté disponible.
    serves: (destination) => binding.available() && destination === binding.destination,
  });

  /** El tiempo del turno en curso: la consulta de duplicados y la escritura comparten el plazo. */
  let budget: AbortController | null = null;

  const turno = createTurno(deps, runtime, {
    providers,
    timeZone: config.installation.timezone,
    phrases: config.alexa.phrases,
    maxPromptChars: config.limits.maxPromptChars,
    calendar: {
      name: binding.name,
      destino: binding.backend,
      ...(binding.id ? { id: binding.id } : {}),
    },
    calendarAvailable: () => binding.available(),
    duplicates: {
      exists: (key) => binding.exists(key, budget ? { signal: budget.signal } : undefined),
    },
  });

  async function drain(signal?: AbortSignal): Promise<void> {
    await runtime.despachar(executor);
    await outbox.procesar(signal ? { signal } : {});
    binding.save();
  }

  /** Lo que se dice de lo recién aprobado: nunca «guardada» si no se confirmó. */
  async function honest(salida: Salida): Promise<Salida> {
    const approved = salida.efectos.flatMap((e) =>
      e.tipo === 'evento_aprobado' ? [e.propuesta] : [],
    );
    if (approved.length === 0) return salida;
    const states = await store.transaction((tx) =>
      approved.map((id) => tx.getActionByProposal(id)?.status),
    );
    if (states.every((state) => state === 'hecha')) return salida;
    const refused = states.some(
      (state) =>
        state === 'requiere_aprobacion' || state === 'fallida' || state === 'cancelada_por_usuario',
    );
    return { ...salida, respuesta: refused ? REFUSED_REPLY : PENDING_REPLY };
  }

  return {
    deps,
    async turno(entrada) {
      await runtime.observarReloj();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), settings.budgetMs ?? TURN_BUDGET_MS);
      budget = controller;
      try {
        const salida = await turno(entrada);
        await drain(controller.signal);
        return await honest(salida);
      } finally {
        clearTimeout(timer);
        budget = null;
      }
    },
    async tick() {
      await runtime.tick();
      await drain();
    },
  };
}
