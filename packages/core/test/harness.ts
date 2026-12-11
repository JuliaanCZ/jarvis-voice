/** Núcleo completo en memoria, con reloj manual y un ejecutor espía. Sin red. */
import { randomBytes, randomUUID } from 'node:crypto';

import { deriveKeys } from '../../security/src/cipher.js';
import { createMemoryStore } from '../../store-memory/src/index.js';
import type { ProviderRef } from '../src/draft/draft.js';
import { replies } from '../src/draft/replies.js';
import {
  FAKE_PROFILE,
  FAKE_PROVIDER,
  FAKE_PROVIDER_ID,
  REAL_PROVIDERS,
  type ProviderOption,
} from '../src/provider/catalog.js';
import { createTurno, type Entrada, type Salida, type TurnOptions } from '../src/draft/turn.js';
import { ManualClock } from '../src/runtime/clock.js';
import {
  Runtime,
  type CoreDependencies,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
} from '../src/runtime/runtime.js';
import type { Store } from '../src/store/port.js';

export const INSTALLATION = 'jv-demodemodemodemodemodemode';
/** Lunes 14 de diciembre de 2026, 10:00 en Guayaquil. */
export const START = Date.parse('2026-12-14T15:00:00Z');
export const PROVIDER: ProviderRef = { id: FAKE_PROVIDER_ID, profile: FAKE_PROFILE };
export const PROVIDER_NAME = FAKE_PROVIDER.name;
export const FAKE_OPTION: ProviderOption = { ...FAKE_PROVIDER, profiles: [FAKE_PROFILE] };
/** Lo que Jarvis dice al enviar a la IA simulada. */
export const SENT = replies.received(PROVIDER_NAME);
/** La frase que elige la IA simulada. */
export const CHOOSE = 'con ia simulada';

export async function harness(settings: { store?: Store; options?: Partial<TurnOptions> } = {}) {
  const clock = new ManualClock(START);
  const store = settings.store ?? createMemoryStore(INSTALLATION);
  let counter = 0;
  const deps: CoreDependencies = {
    store,
    clock,
    newId: (kind) => `${kind}-${(counter += 1)}`,
    fingerprint: deriveKeys(randomBytes(32), INSTALLATION).fingerprint,
  };
  const sent: ExecutionRequest[] = [];
  const state = {
    /** Las vías habilitadas ahora; solo la IA simulada, salvo que la prueba diga otra cosa. */
    enabled: [FAKE_OPTION] as ProviderOption[],
    session: randomUUID(),
    result: 'hecho' as ExecutionResult,
  };
  const options: TurnOptions = {
    providers: {
      known: () => [...REAL_PROVIDERS, FAKE_PROVIDER],
      enabled: () => state.enabled,
    },
    timeZone: 'America/Guayaquil',
    calendar: { name: 'Jarvis Pruebas', destino: 'fake' },
    ...settings.options,
  };

  /** La vía y el perfil siguen habilitados: lo que el gateway comprueba antes de enviar. */
  const providerEnabled = (provider: ProviderRef) =>
    state.enabled.some((o) => o.id === provider.id && o.profiles.includes(provider.profile));
  let runtime = new Runtime(deps, { providerEnabled });
  await runtime.arrancar();
  let turno = createTurno(deps, runtime, options);

  const entry = (extra: Partial<Entrada>): Entrada => ({
    tipo: 'texto',
    usuario: 'persona-demo',
    sesion: state.session,
    solicitud: randomUUID(),
    hora: clock.now(),
    ...extra,
  });

  async function send(extra: Partial<Entrada>): Promise<Salida> {
    clock.advance(1_000);
    await runtime.observarReloj();
    const output = await turno(entry(extra));
    if (output.efectos.some((e) => e.tipo === 'fin_sesion')) state.session = randomUUID();
    return output;
  }

  return {
    clock,
    store,
    deps,
    sent,
    state,
    entry,
    send,
    get runtime() {
      return runtime;
    },
    turno: (input: Entrada) => turno(input),
    say: async (texto: string) => (await send({ texto })).respuesta,
    /** Varias frases seguidas; devuelve la última respuesta. */
    async dialogue(...lines: string[]) {
      let reply = '';
      for (const texto of lines) reply = (await send({ texto })).respuesta;
      return reply;
    },
    silence: () => send({ tipo: 'silencio' }),
    async open() {
      state.session = randomUUID();
      return (await send({ tipo: 'inicio' })).respuesta;
    },
    async restart() {
      runtime = new Runtime(deps, { providerEnabled });
      await runtime.arrancar();
      turno = createTurno(deps, runtime, options);
    },
    /** Pasa el tiempo con el proceso encendido. */
    async wait(ms: number) {
      for (let left = ms; left > 0; left -= 30_000) {
        clock.advance(Math.min(left, 30_000));
        await runtime.observarReloj();
      }
      await runtime.tick();
    },
    /** El reloj salta sin que haya habido ticks: el equipo estuvo suspendido. */
    async jump(ms: number) {
      clock.advance(ms);
      await runtime.tick();
    },
    dispatch: () =>
      runtime.despachar({
        ejecutar: async (request) => {
          sent.push(request);
          return state.result;
        },
      }),
    /** Despacha con otro ejecutor (un espía con retardo, por ejemplo). */
    dispatchWith: (executor: Executor) => runtime.despachar(executor),
    jobs: () => store.transaction((tx) => tx.listJobs()),
    captures: () => store.transaction((tx) => tx.listCaptures()),
    proposals: () => store.transaction((tx) => tx.listProposals()),
    approvals: () => store.transaction((tx) => tx.listApprovals()),
    actions: () => store.transaction((tx) => tx.listActions()),
    drafts: () => store.transaction((tx) => tx.listDrafts()),
    audit: () => store.transaction((tx) => tx.listAudit()),
    statuses: async () => (await store.transaction((tx) => tx.listJobs())).map((j) => j.status),
  };
}

export type Harness = Awaited<ReturnType<typeof harness>>;
