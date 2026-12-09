/**
 * `CalendarPort` sobre la API de Google Calendar v3 con el ámbito `calendar.app.created`.
 *
 * Qué significa cada respuesta (códigos de la guía oficial de errores de Calendar, consultada el
 * 2026-12-09; ver ADR-0008):
 *
 * | Respuesta                                  | Resultado                                              |
 * | ------------------------------------------ | ------------------------------------------------------ |
 * | 200 en insert                              | creado                                                 |
 * | 409 en insert                              | el identificador ya existe (`CalendarConflictError`)   |
 * | 400                                        | rechazo definitivo, no se aplicó                       |
 * | 401 (tras renovar el token una vez)        | exige autorización nueva, no se aplicó                 |
 * | 403 `rateLimitExceeded`, `userRateLimit…`  | límite de uso: incierto, se verifica antes de repetir  |
 * | 403 `calendarUsageLimitsExceeded`          | rechazo por cuota, no se aplicó                        |
 * | otro 403                                   | rechazo definitivo (`prohibido`)                       |
 * | 404 en insert o list                       | el calendario ya no es accesible                       |
 * | 404 en get                                 | ausente solo si el calendario sigue accesible          |
 * | 429, 5xx, cualquier otro estado            | incierto                                               |
 * | sin conexión o plazo agotado               | `sin_red` o `incierto`                                 |
 *
 * Una escritura nunca se repite aquí: si el resultado es incierto, quien llama consulta el mismo
 * identificador (`get`) antes de cualquier otro intento. Las respuestas y los mensajes de Google
 * nunca viajan en un error ni se registran.
 */
import {
  CalendarAuthError,
  CalendarConflictError,
  CalendarError,
  CalendarNetworkError,
  CalendarRejectedError,
  CalendarTimeoutError,
  CalendarUncertainError,
  CalendarWriteRefusedError,
  type CalendarCall,
  type CalendarEvent,
  type CalendarPort,
  type InsertCall,
  type NewCalendarEvent,
} from '@jarvis/core';

import { abortable, type AccessTokenSource } from './tokens.js';
import { TransportAbortError, type HttpResponse, type Transport } from './transport.js';

const API = 'https://www.googleapis.com/calendar/v3';

export const PAGE_SIZE = 250;
/** 40 páginas de 250 son 10 000 eventos: mucho más que un calendario de Jarvis. */
export const MAX_PAGES = 40;
export const REQUEST_TIMEOUT_MS = 10_000;

export interface GoogleCalendarOptions {
  transport: Transport;
  tokens: AccessTokenSource;
  /**
   * Los calendarios que este adaptador puede tocar. En producción es uno solo: el que creó
   * Jarvis. Cualquier otro identificador, incluido `primary`, se rechaza sin enviar nada.
   */
  calendarIds: readonly [string, ...string[]];
  /** Google rechazó con 401 incluso un token recién renovado: la integración debe detenerse. */
  onAuthRequired?: () => void;
  requestTimeoutMs?: number;
  pageSize?: number;
  maxPages?: number;
}

interface Resource {
  id?: unknown;
  status?: unknown;
  etag?: unknown;
  summary?: unknown;
  start?: { dateTime?: unknown; date?: unknown; timeZone?: unknown };
  end?: { dateTime?: unknown; date?: unknown; timeZone?: unknown };
  transparency?: unknown;
  colorId?: unknown;
  reminders?: { overrides?: Array<{ minutes?: unknown }> };
  extendedProperties?: { private?: Record<string, unknown> };
  nextPageToken?: unknown;
  items?: unknown;
}

const RATE_LIMIT_REASONS = ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded'];

function reasonsOf(body: string): string[] {
  try {
    const parsed = JSON.parse(body) as { error?: { errors?: Array<{ reason?: unknown }> } };
    const errors = parsed.error?.errors;
    return Array.isArray(errors)
      ? errors.flatMap((e) => (typeof e?.reason === 'string' ? [e.reason] : []))
      : [];
  } catch {
    return [];
  }
}

/** Qué error corresponde a una respuesta que no es un éxito. */
export function classify(status: number, reasons: readonly string[]): CalendarError {
  switch (status) {
    case 400:
      return new CalendarRejectedError('solicitud_invalida');
    case 401:
      return new CalendarAuthError();
    case 403:
      if (reasons.some((reason) => RATE_LIMIT_REASONS.includes(reason))) {
        return new CalendarUncertainError('límite de uso de Google Calendar');
      }
      if (reasons.includes('calendarUsageLimitsExceeded')) {
        return new CalendarRejectedError('cuota');
      }
      return new CalendarRejectedError('prohibido');
    case 404:
      return new CalendarRejectedError('destino_no_disponible');
    case 409:
      return new CalendarConflictError();
    default:
      // 410, 412, 429, 5xx y cualquier otro: no se puede concluir que no se aplicó.
      return new CalendarUncertainError(`respuesta inesperada de Google Calendar (${status})`);
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Instante en ISO UTC; Google puede devolverlo con el desfase de la zona del calendario. */
function instant(value: unknown): string {
  if (typeof value !== 'string') return '';
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? '' : new Date(ms).toISOString();
}

/** Lo que se envía a Google: instantes en UTC con la zona del evento y recordatorios propios. */
export function toResource(event: NewCalendarEvent): Record<string, unknown> {
  return {
    id: event.id,
    summary: event.summary,
    start: { dateTime: event.start, timeZone: event.timeZone },
    end: { dateTime: event.end, timeZone: event.timeZone },
    transparency: event.transparency,
    colorId: event.colorId,
    reminders: {
      useDefault: false,
      overrides: event.reminders.map((minutes) => ({ method: 'popup', minutes })),
    },
    extendedProperties: { private: event.properties },
  };
}

/** Un evento cancelado llega casi vacío: solo se exigen el identificador y el estado. */
function fromResource(calendarId: string, resource: Resource): CalendarEvent {
  const id = text(resource.id);
  const status = text(resource.status);
  if (id === '' || status === '') throw new CalendarUncertainError('respuesta no válida');
  const cancelled = status === 'cancelled';
  const start = instant(resource.start?.dateTime);
  const end = instant(resource.end?.dateTime);
  if (!cancelled && (start === '' || end === '')) {
    throw new CalendarUncertainError('respuesta no válida');
  }
  const properties: Record<string, string> = {};
  for (const [key, value] of Object.entries(resource.extendedProperties?.private ?? {})) {
    if (typeof value === 'string') properties[key] = value;
  }
  const minutes = (resource.reminders?.overrides ?? []).flatMap((override) =>
    typeof override?.minutes === 'number' ? [override.minutes] : [],
  );
  return {
    id,
    calendarId,
    status: cancelled ? 'cancelled' : 'confirmed',
    etag: text(resource.etag),
    summary: text(resource.summary),
    start,
    end,
    timeZone: text(resource.start?.timeZone) || 'UTC',
    // Sin el campo, Google usa «opaque» (el valor por omisión documentado).
    transparency: resource.transparency === 'transparent' ? 'transparent' : 'opaque',
    colorId: text(resource.colorId),
    reminders: minutes,
    properties,
  };
}

function parseJson(body: string): Resource {
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value === 'object' && value !== null) return value as Resource;
  } catch {
    // cae abajo
  }
  throw new CalendarUncertainError('respuesta no válida');
}

export class GoogleCalendar implements CalendarPort {
  readonly backend = 'google';
  readonly #allowed: ReadonlySet<string>;

  constructor(private readonly options: GoogleCalendarOptions) {
    this.#allowed = new Set(options.calendarIds);
  }

  serves(calendarId: string): boolean {
    return this.#allowed.has(calendarId);
  }

  /** Ni un identificador cualquiera ni `primary`: solo el calendario que creó Jarvis. */
  #assertServes(calendarId: string): void {
    if (!this.serves(calendarId)) throw new CalendarRejectedError('destino_no_disponible');
  }

  /* ---------- puerto ---------- */

  async insert(
    calendarId: string,
    event: NewCalendarEvent,
    call: InsertCall = {},
  ): Promise<CalendarEvent> {
    this.#assertServes(calendarId);
    const response = await this.#send(
      {
        method: 'POST',
        path: `/calendars/${encodeURIComponent(calendarId)}/events`,
        query: { sendUpdates: 'none' },
        body: JSON.stringify(toResource(event)),
      },
      call,
      call.beforeSend,
    );
    if (response.status !== 200) throw this.#failure(response);
    const created = fromResource(calendarId, parseJson(response.body));
    if (created.id !== event.id) throw new CalendarUncertainError('respuesta no válida');
    return created;
  }

  async get(
    calendarId: string,
    eventId: string,
    call: CalendarCall = {},
  ): Promise<CalendarEvent | null> {
    this.#assertServes(calendarId);
    const response = await this.#send(
      {
        method: 'GET',
        path: `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      },
      call,
    );
    if (response.status === 200) {
      const found = fromResource(calendarId, parseJson(response.body));
      if (found.id !== eventId) throw new CalendarUncertainError('respuesta no válida');
      return found;
    }
    if (response.status !== 404) throw this.#failure(response);
    // 404 también significa «ese calendario no es accesible»: la ausencia del evento solo se
    // confirma si el calendario sí responde.
    const calendar = await this.#send(
      { method: 'GET', path: `/calendars/${encodeURIComponent(calendarId)}` },
      call,
    );
    if (calendar.status === 200) return null;
    throw this.#failure(calendar);
  }

  async findByDedupe(
    calendarId: string,
    dedupe: string,
    call: CalendarCall = {},
  ): Promise<CalendarEvent[]> {
    this.#assertServes(calendarId);
    return this.#listAll(calendarId, { privateExtendedProperty: `jv_dedupe=${dedupe}` }, call);
  }

  async list(calendarId: string, call: CalendarCall = {}): Promise<CalendarEvent[]> {
    this.#assertServes(calendarId);
    return this.#listAll(calendarId, {}, call);
  }

  /* ---------- internos ---------- */

  /**
   * Todas las páginas, hasta que no haya `nextPageToken`: una página puede venir corta o vacía
   * aunque haya más. Si una página falla, no se devuelve nada parcial.
   */
  async #listAll(
    calendarId: string,
    filter: Record<string, string>,
    call: CalendarCall,
  ): Promise<CalendarEvent[]> {
    const events: CalendarEvent[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < (this.options.maxPages ?? MAX_PAGES); page += 1) {
      const response = await this.#send(
        {
          method: 'GET',
          path: `/calendars/${encodeURIComponent(calendarId)}/events`,
          query: {
            ...filter,
            showDeleted: 'false',
            singleEvents: 'true',
            orderBy: 'startTime',
            maxResults: String(this.options.pageSize ?? PAGE_SIZE),
            ...(pageToken === undefined ? {} : { pageToken }),
          },
        },
        call,
      );
      if (response.status !== 200) throw this.#failure(response);
      const body = parseJson(response.body);
      if (!Array.isArray(body.items)) throw new CalendarUncertainError('respuesta no válida');
      for (const item of body.items as Resource[]) {
        const event = fromResource(calendarId, item);
        if (event.status === 'confirmed') events.push(event);
      }
      if (typeof body.nextPageToken !== 'string' || body.nextPageToken === '') {
        return events.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
      }
      pageToken = body.nextPageToken;
    }
    // Más páginas de las esperadas: un resultado parcial podría ocultar un duplicado.
    throw new CalendarUncertainError('demasiadas páginas de eventos');
  }

  #failure(response: HttpResponse): CalendarError {
    return classify(response.status, reasonsOf(response.body));
  }

  /**
   * Una llamada con el token de acceso, el plazo propio y la señal de quien llama. Un 401 renueva
   * el token y repite una vez: Google no procesó la solicitud, y la comprobación previa al envío
   * se vuelve a hacer antes del segundo intento.
   */
  async #send(
    request: {
      method: 'GET' | 'POST';
      path: string;
      query?: Record<string, string>;
      body?: string;
    },
    call: CalendarCall,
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
          if (refusal !== null && refusal !== undefined)
            throw new CalendarWriteRefusedError(refusal);
        }
        if (signal.aborted) throw new CalendarTimeoutError();
        const url = new URL(`${API}${request.path}`);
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
