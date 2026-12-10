/**
 * La integración con Google tal como la usa el gateway: arma el adaptador sobre el calendario
 * vinculado y decide si está disponible. Si Google exige autorizar de nuevo o el calendario
 * desaparece, la integración se detiene y lo deja anotado en el estado cifrado: nunca recurre a
 * otro calendario ni al simulado.
 *
 * El archivo de estado manda, no lo que se cargó al arrancar. `jarvis google revoke` corre en otro
 * proceso y deshabilita el acceso ahí; un gateway que ya tenía el token de actualización y un token
 * de acceso en memoria lo vuelve a leer antes de cada pasada, antes de conseguir un token, antes de
 * enviar y otra vez en el último instante de una escritura. Si el archivo ya no dice «activo»
 * (o no se puede leer), no sale ninguna solicitud, aunque Google no haya confirmado la revocación.
 */
import {
  CalendarAuthError,
  CalendarWriteRefusedError,
  type CalendarCall,
  type CalendarEvent,
  type CalendarPort,
  type InsertCall,
  type NewCalendarEvent,
} from '@jarvis/core';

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
import { RefreshingTokenSource, type AccessTokenSource } from './tokens.js';
import type { Transport } from './transport.js';

/** Por qué no está disponible: el estado, o un problema con el archivo de cliente. */
export type Unavailable =
  | GoogleStatus['kind']
  | 'cliente_ausente'
  | 'cliente_distinto'
  /** El archivo de estado no se pudo leer: ante la duda, no se escribe. */
  | 'estado_ilegible';

/** Por qué una escritura no salió porque el acceso ya no está habilitado. */
export const ACCESS_DISABLED = 'acceso_deshabilitado';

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
  #adapter: CalendarPort | null = null;
  #tokens: RefreshingTokenSource | null = null;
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

  /** Mira el archivo de estado en el momento: un `revoke` hecho por otro proceso se nota aquí. */
  available(): boolean {
    this.#sync();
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

  /** Por qué el estado dado no permite usar Google, o `null` si sí. */
  #evaluate(state: GoogleState): Unavailable | null {
    const status = summarize(state, this.#deps.audience);
    if (status.kind !== 'activo') return status.kind;
    const { client } = this.#deps;
    if (!isCredentials(client)) return 'cliente_ausente';
    if (state.access!.clientId !== client.clientId) return 'cliente_distinto';
    return null;
  }

  /**
   * Vuelve a leer el estado. Lo que el archivo diga hoy sustituye a lo cargado al arrancar; si
   * ya no está activo se suelta el token de acceso que hubiera en memoria.
   */
  #sync(): void {
    try {
      this.#state = this.#deps.store.read();
      this.#unavailable = this.#evaluate(this.#state);
    } catch {
      this.#unavailable = 'estado_ilegible';
    }
    if (this.#unavailable !== null) this.#tokens?.invalidate();
  }

  #build(): void {
    const { client, store } = this.#deps;
    this.#unavailable = this.#evaluate(this.#state);
    if (this.#unavailable !== null || !isCredentials(client)) return;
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
    this.#tokens = tokens;
    const adapter = new GoogleCalendar({
      transport: this.#deps.transport,
      tokens: this.#guarded(tokens),
      calendarIds: [this.#state.calendar!.id],
      onAuthRequired: () => this.#lost('rechazo_401'),
      onDestinationLost: () => this.#destinationLost(),
    });
    this.#adapter = this.#guardedPort(adapter);
  }

  /** Antes y después de conseguir un token se mira si el acceso sigue habilitado. */
  #guarded(tokens: RefreshingTokenSource): AccessTokenSource {
    const check = () => {
      if (!this.available()) throw new CalendarAuthError();
    };
    return {
      get: async (signal) => {
        check();
        const token = await tokens.get(signal);
        // La renovación pudo tardar: el acceso pudo deshabilitarse mientras tanto.
        check();
        return token;
      },
      invalidate: () => tokens.invalidate(),
    };
  }

  /** Una escritura se vuelve a comprobar en el último instante, después de la comprobación de quien llama. */
  #guardedPort(adapter: GoogleCalendar): CalendarPort {
    const refusal = (): string | null => (this.available() ? null : ACCESS_DISABLED);
    return {
      backend: 'google',
      serves: (calendarId) => adapter.serves(calendarId),
      insert: async (calendarId: string, event: NewCalendarEvent, call: InsertCall = {}) => {
        const early = refusal();
        if (early !== null) throw new CalendarWriteRefusedError(early);
        return adapter.insert(calendarId, event, {
          ...call,
          beforeSend: async () => (await call.beforeSend?.()) ?? refusal(),
        });
      },
      get: (calendarId: string, eventId: string, call?: CalendarCall) =>
        adapter.get(calendarId, eventId, call),
      findByDedupe: (calendarId: string, dedupe: string, call?: CalendarCall) =>
        adapter.findByDedupe(calendarId, dedupe, call),
      list: (calendarId: string, call?: CalendarCall): Promise<CalendarEvent[]> =>
        adapter.list(calendarId, call),
    };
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
