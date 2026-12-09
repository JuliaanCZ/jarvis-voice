/**
 * El token de acceso de Google: se renueva con el token de actualización, una sola renovación a la
 * vez. Renovar no es escribir: ningún permiso para escribir sale de aquí, y quien escribe vuelve a
 * comprobar su autorización justo antes de enviar (ver `InsertCall.beforeSend`).
 */
import {
  CalendarAuthError,
  CalendarNetworkError,
  CalendarTimeoutError,
  CalendarUncertainError,
} from '@jarvis/core';

import {
  grantedExactScope,
  OAuthError,
  refreshAccessToken,
  type ClientCredentials,
  type TokenGrant,
} from './oauth.js';
import type { Transport } from './transport.js';

export interface AccessTokenSource {
  /** Un token vigente. Lanza un error de calendario si no se puede conseguir. */
  get(signal?: AbortSignal): Promise<string>;
  /** El servidor rechazó el token: la siguiente llamada renueva en vez de reutilizar. */
  invalidate(): void;
}

export interface TokenSourceOptions {
  transport: Transport;
  client: ClientCredentials;
  /** El token de actualización vigente, o `null` si no hay acceso. */
  refreshToken(): string | null;
  now(): number;
  /** Google exige autorizar de nuevo (o el cliente ya no vale): la integración se detiene. */
  onAuthRequired(failure: 'autorizacion_requerida' | 'cliente_invalido' | 'ambito'): void;
  /** Google rotó el token de actualización: se guarda el nuevo. */
  onRefreshToken?(token: string): void;
  /** Plazo de una renovación; la solicitud sigue aunque quien esperaba se haya ido. */
  refreshTimeoutMs?: number;
}

/** Margen para no usar un token a punto de vencer. */
const SKEW_MS = 60_000;
export const REFRESH_TIMEOUT_MS = 10_000;

/** Espera `promise`, pero se rinde si la señal se activa (sin cancelar la promesa). */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    // Quien llama ya no espera: el rechazo posterior de `promise` no debe quedar sin atender.
    promise.catch(() => undefined);
    return Promise.reject(new CalendarTimeoutError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new CalendarTimeoutError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export class RefreshingTokenSource implements AccessTokenSource {
  #token: { value: string; expiresAt: number } | null = null;
  #inFlight: Promise<string> | null = null;

  constructor(private readonly options: TokenSourceOptions) {}

  async get(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new CalendarTimeoutError();
    const cached = this.#token;
    if (cached && cached.expiresAt - SKEW_MS > this.options.now()) return cached.value;
    // Una renovación compartida: varias llamadas a la vez no gastan varias renovaciones, y si
    // quien la pidió se rinde, el token igualmente queda listo para la siguiente.
    this.#inFlight ??= this.#refresh().finally(() => {
      this.#inFlight = null;
    });
    return abortable(this.#inFlight, signal);
  }

  invalidate(): void {
    this.#token = null;
  }

  /** Reutiliza un token recién concedido (el de la autorización) en vez de renovar enseguida. */
  prime(token: string, expiresAt: number): void {
    this.#token = { value: token, expiresAt };
  }

  async #refresh(): Promise<string> {
    const { options } = this;
    const refreshToken = options.refreshToken();
    if (refreshToken === null) throw new CalendarAuthError();

    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), options.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS);
    let grant: TokenGrant;
    try {
      grant = await refreshAccessToken(
        options.transport,
        options.client,
        refreshToken,
        stop.signal,
      );
    } catch (error) {
      throw this.#mapFailure(error);
    } finally {
      clearTimeout(timer);
    }
    // Un token con otro ámbito no sirve: la integración no actúa con permisos que no pidió.
    if (grant.scope !== '' && !grantedExactScope(grant.scope)) {
      options.onAuthRequired('ambito');
      throw new CalendarAuthError();
    }
    if (grant.refreshToken !== null && grant.refreshToken !== refreshToken) {
      options.onRefreshToken?.(grant.refreshToken);
    }
    this.#token = {
      value: grant.accessToken,
      expiresAt: options.now() + grant.expiresInSec * 1000,
    };
    return grant.accessToken;
  }

  #mapFailure(error: unknown): Error {
    if (!(error instanceof OAuthError)) return new CalendarNetworkError();
    switch (error.failure) {
      case 'autorizacion_requerida':
      case 'cliente_invalido':
        this.options.onAuthRequired(error.failure);
        return new CalendarAuthError();
      case 'sin_red':
        return new CalendarNetworkError();
      case 'tiempo_agotado':
        return new CalendarTimeoutError();
      default:
        return new CalendarUncertainError('no se pudo renovar el acceso a Google');
    }
  }
}
