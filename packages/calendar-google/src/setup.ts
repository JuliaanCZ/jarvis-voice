/**
 * `jarvis google login | status | revoke`: la autorización, el calendario vinculado y su
 * revocación. Nada aquí habla con el Echo ni escribe eventos.
 *
 * Reglas de la vinculación:
 * - El calendario se crea una sola vez por instalación y su ID se reutiliza.
 * - Antes de pedir a Google que lo cree se anota en un diario cifrado. Si la respuesta se pierde, o
 *   el proceso se corta, el diario queda abierto: no se crea otro ni se asocia uno existente hasta
 *   que la persona lo pida de forma explícita (`--asociar <id>` o `--crear-nuevo`).
 * - Un `login` con otra cuenta (o con otro cliente OAuth) no puede ver el calendario vinculado:
 *   se detiene y pide la misma resolución explícita. Nunca crea otro por su cuenta.
 * - Un bloqueo de archivo impide que dos `login` simultáneos creen cada uno un calendario.
 */
import { randomBytes } from 'node:crypto';

import { CalendarAuthError } from '@jarvis/core';

import { GoogleApi } from './api.js';
import { authorize, type AuthorizeFailure } from './authorize.js';
import { createCalendar, markerOf, probeCalendar, type ProbeOutcome } from './calendars.js';
import type { AuthLoss } from './state.js';
import { OAuthError, revokeToken, type ClientCredentials, type OAuthFailure } from './oauth.js';
import {
  GoogleBusyError,
  markAuthLost,
  summarize,
  type GoogleState,
  type GoogleStateStore,
  type GoogleStatus,
} from './state.js';
import { RefreshingTokenSource } from './tokens.js';
import type { Transport } from './transport.js';

export type Resolution = { kind: 'crear_nuevo' } | { kind: 'asociar'; calendarId: string };

export type LoginFailure =
  /** Otro `login` tiene el bloqueo. */
  | 'ocupado'
  | AuthorizeFailure
  /** Hay una creación sin resolver: elige `--asociar <id>` o `--crear-nuevo`. */
  | 'creacion_incierta'
  | 'creacion_rechazada'
  /** El calendario vinculado no se ve con esta autorización (otra cuenta, otro cliente o borrado). */
  | 'calendario_inaccesible'
  | 'asociacion_invalida'
  /** El acceso quedó guardado, pero no se pudo comprobar el calendario. */
  | 'calendario_sin_verificar'
  | 'autorizacion';

export type LoginResult =
  | { ok: true; calendar: { id: string; name: string }; created: boolean }
  | { ok: false; reason: LoginFailure };

export interface SetupDeps {
  store: GoogleStateStore;
  transport: Transport;
  client: ClientCredentials;
  clock: { now(): number };
  calendarName: string;
  timeZone: string;
  audience: 'personal' | 'testing';
  openBrowser(url: string): Promise<void>;
  announce(url: string): void;
  random?: (size: number) => Uint8Array;
  authorizeTtlMs?: number;
  signal?: AbortSignal;
}

export interface VerifyResult {
  status: GoogleStatus;
  /** Qué respondió Google sobre el calendario; `no_aplica` si no había nada que comprobar. */
  probe: ProbeOutcome['kind'] | 'no_aplica';
}

export type RevokeResult =
  | { local: 'sin_acceso'; google: 'no_aplica' }
  | {
      local: 'deshabilitado';
      /** `pendiente`: Google no confirmó (sin red o error); repetir `revoke` lo reintenta. */
      google: 'revocado' | 'ya_invalido' | 'pendiente';
      reason?: OAuthFailure;
    };

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

export class GoogleSetup {
  constructor(private readonly deps: SetupDeps) {}

  status(): GoogleStatus {
    return summarize(this.deps.store.read(), this.deps.audience);
  }

  async login(resolution?: Resolution): Promise<LoginResult> {
    try {
      return await this.deps.store.withLock(() => this.#login(resolution));
    } catch (error) {
      if (error instanceof GoogleBusyError) return { ok: false, reason: 'ocupado' };
      throw error;
    }
  }

  async #login(resolution: Resolution | undefined): Promise<LoginResult> {
    const { store, clock, client } = this.deps;
    if (store.read().creation !== null && !resolution) {
      // Ni siquiera se abre el navegador: antes hay que resolver qué pasó con la creación.
      return { ok: false, reason: 'creacion_incierta' };
    }
    const authorized = await authorize({
      transport: this.deps.transport,
      client,
      clock,
      openBrowser: this.deps.openBrowser,
      announce: this.deps.announce,
      ...(this.deps.authorizeTtlMs === undefined ? {} : { ttlMs: this.deps.authorizeTtlMs }),
      ...(this.deps.signal ? { signal: this.deps.signal } : {}),
    });
    if (!authorized.ok) return { ok: false, reason: authorized.reason };

    const { grant } = authorized;
    const now = clock.now();
    // El acceso se guarda ya: lo que pase con el calendario no debe obligar a autorizar otra vez.
    // El token anterior no se revoca: Google revoca toda la concesión del proyecto, también esta.
    store.update((state) => ({
      ...state,
      access: {
        status: 'activo',
        refreshToken: grant.refreshToken,
        clientId: client.clientId,
        grantedAt: now,
        refreshExpiresAt:
          grant.refreshExpiresInSec === null ? null : now + grant.refreshExpiresInSec * 1000,
        lost: null,
      },
      revokedAt: null,
    }));
    const tokens = new RefreshingTokenSource({
      transport: this.deps.transport,
      client,
      refreshToken: () => grant.refreshToken,
      now: clock.now,
      onAuthRequired: () => undefined,
    });
    tokens.prime(grant.accessToken, now + grant.expiresInSec * 1000);
    const api = new GoogleApi({ transport: this.deps.transport, tokens });
    return this.#resolveCalendar(api, tokens, store.read(), resolution);
  }

  async #resolveCalendar(
    api: GoogleApi,
    tokens: RefreshingTokenSource,
    state: GoogleState,
    resolution: Resolution | undefined,
  ): Promise<LoginResult> {
    if (resolution?.kind === 'asociar') return this.#associate(api, state, resolution.calendarId);
    if (resolution?.kind === 'crear_nuevo') return this.#create(api, tokens);
    if (state.calendar === null) return this.#create(api, tokens);

    // Ya había un calendario: se reutiliza si esta autorización lo ve.
    const probe = await probeCalendar(api, state.calendar.id);
    this.#noteProbe(probe.kind);
    switch (probe.kind) {
      case 'accesible':
        return {
          ok: true,
          calendar: { id: state.calendar.id, name: state.calendar.name },
          created: false,
        };
      case 'inaccesible':
        return { ok: false, reason: 'calendario_inaccesible' };
      case 'autorizacion':
        return { ok: false, reason: 'autorizacion' };
      default:
        return { ok: false, reason: 'calendario_sin_verificar' };
    }
  }

  /** Asocia un calendario que ya existe, solo si es un calendario de Jarvis accesible. */
  async #associate(api: GoogleApi, state: GoogleState, calendarId: string): Promise<LoginResult> {
    const probe = await probeCalendar(api, calendarId);
    if (probe.kind === 'autorizacion') return { ok: false, reason: 'autorizacion' };
    if (probe.kind !== 'accesible') return { ok: false, reason: 'asociacion_invalida' };
    const marker = markerOf(probe.description);
    // Con un diario o un calendario ya vinculado, el marcador tiene que ser uno de los conocidos.
    const known = [state.creation?.marker, state.calendar?.marker].filter(
      (value): value is string => value !== undefined,
    );
    if (marker === null || (known.length > 0 && !known.includes(marker))) {
      return { ok: false, reason: 'asociacion_invalida' };
    }
    const name = probe.name === '' ? this.deps.calendarName : probe.name;
    this.deps.store.update((current) => ({
      ...current,
      calendar: { id: calendarId, name, marker, linkedAt: this.deps.clock.now() },
      calendarProblem: null,
      creation: null,
    }));
    return { ok: true, calendar: { id: calendarId, name }, created: false };
  }

  async #create(api: GoogleApi, tokens: RefreshingTokenSource): Promise<LoginResult> {
    const { store, clock } = this.deps;
    // Sin un token no hay nada que perder: un fallo aquí demuestra que no se envió ninguna creación.
    try {
      await tokens.get();
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof CalendarAuthError ? 'autorizacion' : 'calendario_sin_verificar',
      };
    }
    const marker = hex((this.deps.random ?? randomBytes)(16));
    store.update((state) => ({
      ...state,
      creation: { marker, startedAt: clock.now(), outcome: 'en_curso' },
    }));
    const outcome = await createCalendar(api, {
      name: this.deps.calendarName,
      marker,
      timeZone: this.deps.timeZone,
    });
    switch (outcome.kind) {
      case 'creado':
        store.update((state) => ({
          ...state,
          calendar: {
            id: outcome.id,
            name: this.deps.calendarName,
            marker,
            linkedAt: clock.now(),
          },
          calendarProblem: null,
          creation: null,
        }));
        return {
          ok: true,
          calendar: { id: outcome.id, name: this.deps.calendarName },
          created: true,
        };
      case 'rechazado':
      case 'autorizacion':
        store.update((state) => ({ ...state, creation: null }));
        return {
          ok: false,
          reason: outcome.kind === 'rechazado' ? 'creacion_rechazada' : 'autorizacion',
        };
      case 'incierto':
        store.update((state) => ({
          ...state,
          creation: { marker, startedAt: clock.now(), outcome: 'incierta' },
        }));
        return { ok: false, reason: 'creacion_incierta' };
    }
  }

  /**
   * Comprueba con Google que el acceso y el calendario siguen valiendo. Si Google exige autorizar
   * de nuevo, lo deja anotado: la integración queda detenida hasta el siguiente `login`.
   */
  async verify(signal?: AbortSignal): Promise<VerifyResult> {
    const { store, clock, client } = this.deps;
    const state = store.read();
    const access = state.access;
    if (access === null || access.status !== 'activo' || state.calendar === null) {
      return { status: summarize(state, this.deps.audience), probe: 'no_aplica' };
    }
    const lost: { why: AuthLoss | null } = { why: null };
    const tokens = new RefreshingTokenSource({
      transport: this.deps.transport,
      client,
      refreshToken: () => store.read().access?.refreshToken ?? null,
      now: clock.now,
      onAuthRequired: (why) => (lost.why = why),
    });
    const probe = await probeCalendar(
      new GoogleApi({ transport: this.deps.transport, tokens }),
      state.calendar.id,
      signal,
    );
    if (probe.kind === 'autorizacion' || lost.why !== null) {
      markAuthLost(store, lost.why ?? 'rechazo_401');
    }
    this.#noteProbe(probe.kind);
    return { status: this.status(), probe: probe.kind };
  }

  /** Anota en el estado lo que Google dijo del calendario; solo escribe si algo cambia. */
  #noteProbe(kind: ProbeOutcome['kind']): void {
    if (kind !== 'accesible' && kind !== 'inaccesible') return;
    const problem = kind === 'inaccesible' ? 'inaccesible' : null;
    if (this.deps.store.read().calendarProblem === problem) return;
    this.deps.store.update((state) => ({ ...state, calendarProblem: problem }));
  }

  /**
   * Deshabilita el acceso en local primero (aunque Google no responda) y después pide a Google que
   * revoque. El calendario y los eventos no se tocan.
   */
  async revoke(signal?: AbortSignal): Promise<RevokeResult> {
    const { store, clock } = this.deps;
    const state = store.read();
    const token = state.access?.refreshToken ?? state.pendingRevocation;
    if (token === null || token === undefined) return { local: 'sin_acceso', google: 'no_aplica' };
    store.update((current) => ({
      ...current,
      access: null,
      pendingRevocation: token,
      revokedAt: clock.now(),
    }));
    try {
      const outcome = await revokeToken(this.deps.transport, token, signal);
      store.update((current) => ({ ...current, pendingRevocation: null }));
      return { local: 'deshabilitado', google: outcome };
    } catch (error) {
      return {
        local: 'deshabilitado',
        google: 'pendiente',
        reason: error instanceof OAuthError ? error.failure : 'sin_red',
      };
    }
  }
}
