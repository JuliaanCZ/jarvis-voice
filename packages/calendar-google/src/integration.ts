/**
 * La integración con Google tal como la usa el gateway: arma el adaptador sobre el calendario
 * vinculado y decide si está disponible. Si Google exige autorizar de nuevo o el calendario
 * desaparece, la integración se detiene y lo deja anotado en el estado cifrado: nunca recurre a
 * otro calendario ni al simulado.
 */
import type { CalendarPort } from '@jarvis/core';

import { GoogleApi } from './api.js';
import { GoogleCalendar } from './adapter.js';
import { probeCalendar } from './calendars.js';
import type { ClientFileProblem } from './client-file.js';
import type { ClientCredentials } from './oauth.js';
import {
  markAuthLost,
  summarize,
  type AuthLoss,
  type GoogleState,
  type GoogleStateStore,
  type GoogleStatus,
} from './state.js';
import { RefreshingTokenSource } from './tokens.js';
import type { Transport } from './transport.js';

/** Por qué no está disponible: el estado, o un problema con el archivo de cliente. */
export type Unavailable = GoogleStatus['kind'] | 'cliente_ausente' | 'cliente_distinto';

export interface IntegrationDeps {
  store: GoogleStateStore;
  transport: Transport;
  /** `null` si el archivo de cliente no existe o no vale. */
  client: ClientCredentials | { problem: ClientFileProblem };
  clock: { now(): number };
  audience: 'personal' | 'testing';
  /** Cuánto esperar a comprobar el calendario al arrancar. */
  startupTimeoutMs?: number;
}

const isCredentials = (client: IntegrationDeps['client']): client is ClientCredentials =>
  'clientId' in client;

export class GoogleIntegration {
  readonly #deps: IntegrationDeps;
  #state: GoogleState;
  #adapter: GoogleCalendar | null = null;
  #unavailable: Unavailable | null = null;

  private constructor(deps: IntegrationDeps) {
    this.#deps = deps;
    this.#state = deps.store.read();
  }

  static async open(deps: IntegrationDeps): Promise<GoogleIntegration> {
    const integration = new GoogleIntegration(deps);
    integration.#build();
    await integration.#verifyAtStart();
    return integration;
  }

  /** El adaptador, o `null` si la integración no está disponible. */
  get calendar(): CalendarPort | null {
    return this.available() ? this.#adapter : null;
  }

  available(): boolean {
    return this.#adapter !== null && this.#unavailable === null;
  }

  unavailableReason(): Unavailable | null {
    return this.#unavailable;
  }

  calendarId(): string | null {
    return this.#state.calendar?.id ?? null;
  }

  calendarName(): string | null {
    return this.#state.calendar?.name ?? null;
  }

  status(): GoogleStatus {
    return summarize(this.#state, this.#deps.audience);
  }

  #build(): void {
    const { client, store } = this.#deps;
    const status = this.status();
    if (status.kind !== 'activo') {
      this.#unavailable = status.kind;
      return;
    }
    if (!isCredentials(client)) {
      this.#unavailable = 'cliente_ausente';
      return;
    }
    const access = this.#state.access!;
    if (access.clientId !== client.clientId) {
      this.#unavailable = 'cliente_distinto';
      return;
    }
    const tokens = new RefreshingTokenSource({
      transport: this.#deps.transport,
      client,
      refreshToken: () => this.#state.access?.refreshToken ?? null,
      now: this.#deps.clock.now,
      onAuthRequired: (why) => this.#lost(why),
      onRefreshToken: (token) => {
        this.#state = store.update((state) =>
          state.access ? { ...state, access: { ...state.access, refreshToken: token } } : state,
        );
      },
    });
    this.#adapter = new GoogleCalendar({
      transport: this.#deps.transport,
      tokens,
      calendarIds: [this.#state.calendar!.id],
      onAuthRequired: () => this.#lost('rechazo_401'),
      onDestinationLost: () => this.#destinationLost(),
    });
  }

  #lost(why: AuthLoss): void {
    this.#unavailable = 'requiere_autorizacion';
    markAuthLost(this.#deps.store, why);
    this.#state = this.#deps.store.read();
  }

  #destinationLost(): void {
    this.#unavailable = 'calendario_inaccesible';
    this.#state = this.#deps.store.update((state) => ({
      ...state,
      calendarProblem: 'inaccesible',
    }));
  }

  /** Al arrancar se comprueba que el calendario sigue accesible; sin red, se sigue y se verá al escribir. */
  async #verifyAtStart(): Promise<void> {
    if (!this.available()) return;
    const { client, transport, store } = this.#deps;
    if (!isCredentials(client)) return;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), this.#deps.startupTimeoutMs ?? 5_000);
    try {
      const tokens = new RefreshingTokenSource({
        transport,
        client,
        refreshToken: () => this.#state.access?.refreshToken ?? null,
        now: this.#deps.clock.now,
        onAuthRequired: (why) => this.#lost(why),
      });
      const probe = await probeCalendar(
        new GoogleApi({ transport, tokens }),
        this.#state.calendar!.id,
        stop.signal,
      );
      if (probe.kind === 'inaccesible') this.#destinationLost();
      else if (probe.kind === 'autorizacion' && this.#unavailable === null)
        this.#lost('rechazo_401');
      else if (probe.kind === 'accesible' && this.#state.calendarProblem !== null) {
        this.#state = store.update((state) => ({ ...state, calendarProblem: null }));
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
