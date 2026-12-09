/**
 * Una llamada a la API de Google Calendar con el token de acceso, el plazo propio y la señal de
 * quien llama. Lo comparten el adaptador de eventos y la creación del calendario.
 */
import {
  CalendarNetworkError,
  CalendarTimeoutError,
  CalendarWriteRefusedError,
  type CalendarCall,
} from '@jarvis/core';

import { abortable, type AccessTokenSource } from './tokens.js';
import { TransportAbortError, type HttpResponse, type Transport } from './transport.js';

export const API_ROOT = 'https://www.googleapis.com/calendar/v3';
export const REQUEST_TIMEOUT_MS = 10_000;

export interface ApiOptions {
  transport: Transport;
  tokens: AccessTokenSource;
  /** Google rechazó con 401 incluso un token recién renovado: la integración debe detenerse. */
  onAuthRequired?: () => void;
  requestTimeoutMs?: number;
}

export interface ApiRequest {
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string>;
  body?: string;
}

export class GoogleApi {
  constructor(private readonly options: ApiOptions) {}

  /**
   * Un 401 renueva el token y repite una vez: Google no procesó la solicitud, y la comprobación
   * previa al envío se vuelve a hacer antes del segundo intento. Los errores de transporte se
   * convierten en errores de calendario sin datos de la solicitud.
   */
  async send(
    request: ApiRequest,
    call: CalendarCall = {},
    beforeSend?: () => Promise<string | null>,
  ): Promise<HttpResponse> {
    const timeout = new AbortController();
    const timer = setTimeout(
      () => timeout.abort(),
      this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    );
    const signal = call.signal ? AbortSignal.any([call.signal, timeout.signal]) : timeout.signal;
    try {
      for (let attempt = 0; ; attempt += 1) {
        const token = await abortable(this.options.tokens.get(signal), signal);
        if (beforeSend) {
          const refusal = await beforeSend();
          if (refusal !== null && refusal !== undefined) {
            throw new CalendarWriteRefusedError(refusal);
          }
        }
        if (signal.aborted) throw new CalendarTimeoutError();
        const url = new URL(`${API_ROOT}${request.path}`);
        for (const [key, value] of Object.entries(request.query ?? {})) {
          url.searchParams.set(key, value);
        }
        let response: HttpResponse;
        try {
          response = await this.options.transport.send({
            method: request.method,
            url: url.toString(),
            headers: {
              authorization: `Bearer ${token}`,
              accept: 'application/json',
              ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            ...(request.body === undefined ? {} : { body: request.body }),
            signal,
          });
        } catch (error) {
          throw error instanceof TransportAbortError
            ? new CalendarTimeoutError()
            : new CalendarNetworkError();
        }
        if (response.status === 401 && attempt === 0) {
          this.options.tokens.invalidate();
          continue;
        }
        if (response.status === 401) this.options.onAuthRequired?.();
        return response;
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
