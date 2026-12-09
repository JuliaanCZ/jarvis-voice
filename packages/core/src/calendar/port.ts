/**
 * Puerto del calendario. Lo implementan `calendar-fake` (este PR) y, más adelante, Google. El
 * núcleo solo conoce esto: ningún tipo de Google se filtra hacia arriba.
 */
import type { EventPayload } from './event.js';
import { eventSummary } from './event.js';

export type EventStatus = 'confirmed' | 'cancelled';

export interface CalendarEvent {
  id: string;
  calendarId: string;
  status: EventStatus;
  /** Cambia con cada modificación; una edición o un borrado aprobados lo comprueban. */
  etag: string;
  summary: string;
  /** Instantes en ISO UTC. */
  start: string;
  end: string;
  timeZone: string;
  transparency: 'opaque' | 'transparent';
  colorId: string;
  /** Minutos antes del evento. */
  reminders: number[];
  /** `extendedProperties.private`: `jv_kind`, `jv_proposal`, `jv_hash`, `jv_dedupe`. */
  properties: Record<string, string>;
}

export type NewCalendarEvent = Omit<CalendarEvent, 'etag' | 'status'>;

/** Error del calendario; el código dice si el cambio pudo haberse aplicado. */
export class CalendarError extends Error {
  constructor(
    message: string,
    readonly code: 'conflicto' | 'incierto' | 'sin_red',
  ) {
    super(message);
    this.name = 'CalendarError';
  }
}

/** 409: ya existe un evento con ese identificador (también si fue cancelado). */
export class CalendarConflictError extends CalendarError {
  constructor() {
    super('ya existe un evento con ese identificador', 'conflicto');
    this.name = 'CalendarConflictError';
  }
}

/** La respuesta no llegó: el cambio pudo aplicarse o no. */
export class CalendarTimeoutError extends CalendarError {
  constructor() {
    super('el calendario no respondió a tiempo', 'incierto');
    this.name = 'CalendarTimeoutError';
  }
}

/** No hubo conexión con el calendario. */
export class CalendarNetworkError extends CalendarError {
  constructor() {
    super('sin conexión con el calendario', 'sin_red');
    this.name = 'CalendarNetworkError';
  }
}

export interface CalendarPort {
  readonly backend: 'fake' | 'google';
  /** Lanza `CalendarConflictError` si el identificador ya existe, aunque el evento esté cancelado. */
  insert(calendarId: string, event: NewCalendarEvent): Promise<CalendarEvent>;
  /** Un evento cancelado se devuelve con `status: 'cancelled'`; uno que nunca existió, `null`. */
  get(calendarId: string, eventId: string): Promise<CalendarEvent | null>;
  /** Eventos no cancelados con esa clave de duplicado (`privateExtendedProperty=jv_dedupe=…`). */
  findByDedupe(calendarId: string, dedupe: string): Promise<CalendarEvent[]>;
  /** Eventos no cancelados, por hora de inicio. */
  list(calendarId: string): Promise<CalendarEvent[]>;
}

/** Colores por tipo (los identificadores de color de Google Calendar). */
const COLORS = { entrega: '11', prueba: '9', estudio: '2' } as const;

export interface EventIdentity {
  eventId: string;
  proposalId: string;
  payloadHash: string;
  dedupe: string;
  /** Recordatorios de una entrega, en minutos antes (la configuración trae 1440 y 120). */
  deliveryReminders: readonly number[];
}

/** Cómo se distingue cada tipo en el calendario (plan §5.1). */
export function toCalendarEvent(
  calendarId: string,
  payload: EventPayload,
  identity: EventIdentity,
): NewCalendarEvent {
  const properties: Record<string, string> = {
    jv_kind: payload.tipo,
    jv_proposal: identity.proposalId,
    jv_hash: identity.payloadHash,
    jv_dedupe: identity.dedupe,
  };
  if (payload.entrega) properties['jv_entrega'] = payload.entrega.propuesta;
  return {
    id: identity.eventId,
    calendarId,
    summary: eventSummary(payload),
    start: payload.inicio,
    end: payload.fin,
    timeZone: payload.zona,
    // Una entrega no bloquea tu tiempo; una prueba y un bloque de estudio sí.
    transparency: payload.tipo === 'entrega' ? 'transparent' : 'opaque',
    colorId: COLORS[payload.tipo],
    reminders: payload.tipo === 'entrega' ? [...identity.deliveryReminders] : [],
    properties,
  };
}

/** El evento que está en el calendario es el de esta propuesta. */
export const isProposalEvent = (event: CalendarEvent, payloadHash: string): boolean =>
  event.properties['jv_hash'] === payloadHash;
