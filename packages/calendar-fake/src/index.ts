/**
 * Calendario simulado para la demo y las pruebas. Se comporta como el real en lo que importa para
 * la seguridad: 409 por identificador repetido (también tras cancelar), `etag`, eventos
 * `cancelled` y búsqueda por `jv_dedupe`. Los fallos inyectables existen solo aquí.
 */
import {
  CalendarConflictError,
  CalendarNetworkError,
  CalendarTimeoutError,
  CalendarWriteRefusedError,
  type CalendarCall,
  type CalendarEvent,
  type CalendarPort,
  type InsertCall,
  type NewCalendarEvent,
} from '@jarvis/core';

/**
 * - `after_insert`: el evento se crea, pero la respuesta no llega (el caso de la caída entre
 *   insertar y confirmar).
 * - `timeout`: la solicitud se pierde; no se aplica nada y no hay respuesta.
 * - `network_down`: no hay conexión con el calendario.
 */
export type Fault = 'after_insert' | 'timeout' | 'network_down';
export type Operation = 'insert' | 'get' | 'findByDedupe' | 'list';

const OPERATIONS: readonly Operation[] = ['insert', 'get', 'findByDedupe', 'list'];

export interface FaultOptions {
  /** Cuántas llamadas fallan; por omisión, una (y `network_down`, hasta que se retire). */
  count?: number;
  /** A qué operaciones afecta; por omisión, solo `insert` (y `network_down`, a todas). */
  operations?: readonly Operation[];
}

interface ActiveFault {
  fault: Fault;
  left: number;
  operations: readonly Operation[];
}

/** Lo que se guarda para compartir el calendario entre procesos. */
export interface FakeCalendarState {
  version: 1;
  counter: number;
  events: CalendarEvent[];
}

const copy = <T>(value: T): T => structuredClone(value);

export class FakeCalendar implements CalendarPort {
  readonly backend = 'fake';
  readonly #events = new Map<string, CalendarEvent>();
  #faults: ActiveFault[] = [];
  #counter = 0;

  /** Cada llamada pasa por aquí: si hay un fallo armado para ella, lo consume. */
  #armed(operation: Operation): Fault | undefined {
    const index = this.#faults.findIndex((f) => f.operations.includes(operation));
    const active = this.#faults[index];
    if (!active) return undefined;
    active.left -= 1;
    if (active.left <= 0) this.#faults.splice(index, 1);
    return active.fault;
  }

  #key = (calendarId: string, eventId: string) => `${calendarId}\u0000${eventId}`;

  #etag(): string {
    this.#counter += 1;
    return `"${this.#counter}"`;
  }

  /* ---------- puerto ---------- */

  async insert(
    calendarId: string,
    event: NewCalendarEvent,
    call: InsertCall = {},
  ): Promise<CalendarEvent> {
    if (call.signal?.aborted) throw new CalendarTimeoutError();
    // Igual que el calendario real: la última comprobación va justo antes de enviar.
    const refusal = await call.beforeSend?.();
    if (refusal !== undefined && refusal !== null) throw new CalendarWriteRefusedError(refusal);
    const fault = this.#armed('insert');
    if (fault === 'network_down') throw new CalendarNetworkError();
    if (fault === 'timeout') throw new CalendarTimeoutError();

    const key = this.#key(calendarId, event.id);
    if (this.#events.has(key)) throw new CalendarConflictError();
    const stored: CalendarEvent = {
      ...copy(event),
      calendarId,
      status: 'confirmed',
      etag: this.#etag(),
    };
    this.#events.set(key, stored);
    if (fault === 'after_insert') throw new CalendarTimeoutError();
    return copy(stored);
  }

  async get(
    calendarId: string,
    eventId: string,
    call: CalendarCall = {},
  ): Promise<CalendarEvent | null> {
    this.#throwIfDown('get', call);
    return copy(this.#events.get(this.#key(calendarId, eventId)) ?? null);
  }

  async findByDedupe(
    calendarId: string,
    dedupe: string,
    call: CalendarCall = {},
  ): Promise<CalendarEvent[]> {
    this.#throwIfDown('findByDedupe', call);
    return this.#confirmed(calendarId).filter((e) => e.properties['jv_dedupe'] === dedupe);
  }

  async list(calendarId: string, call: CalendarCall = {}): Promise<CalendarEvent[]> {
    this.#throwIfDown('list', call);
    return this.#confirmed(calendarId);
  }

  #throwIfDown(operation: Operation, call: CalendarCall): void {
    if (call.signal?.aborted) throw new CalendarTimeoutError();
    const fault = this.#armed(operation);
    if (fault === 'network_down') throw new CalendarNetworkError();
    if (fault) throw new CalendarTimeoutError();
  }

  #confirmed(calendarId: string): CalendarEvent[] {
    return copy(
      [...this.#events.values()]
        .filter((e) => e.calendarId === calendarId && e.status === 'confirmed')
        .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id)),
    );
  }

  /* ---------- solo demo y pruebas ---------- */

  /** Arma un fallo para las próximas llamadas. */
  inject(fault: Fault, options: FaultOptions = {}): void {
    const network = fault === 'network_down';
    this.#faults.push({
      fault,
      left: options.count ?? (network ? Number.POSITIVE_INFINITY : 1),
      operations: options.operations ?? (network ? OPERATIONS : ['insert']),
    });
  }

  clearFaults(): void {
    this.#faults = [];
  }

  /** Lo que haría la persona al borrar el evento desde su calendario: queda `cancelled`. */
  cancel(calendarId: string, eventId: string): void {
    const key = this.#key(calendarId, eventId);
    const event = this.#events.get(key);
    if (!event) throw new Error('no existe ese evento');
    this.#events.set(key, { ...event, status: 'cancelled', etag: this.#etag() });
  }

  /** Todos los eventos, también los cancelados. */
  all(): CalendarEvent[] {
    return copy([...this.#events.values()]);
  }

  /** El estado, para guardarlo entre procesos. Los fallos armados no se guardan. */
  snapshot(): FakeCalendarState {
    return { version: 1, counter: this.#counter, events: this.all() };
  }

  static restore(state: unknown): FakeCalendar {
    const value = state as Partial<FakeCalendarState> | null;
    if (
      !value ||
      value.version !== 1 ||
      typeof value.counter !== 'number' ||
      !Array.isArray(value.events)
    ) {
      throw new Error('estado del calendario simulado no válido');
    }
    const calendar = new FakeCalendar();
    calendar.#counter = value.counter;
    for (const event of value.events) {
      const valid =
        typeof event?.id === 'string' &&
        typeof event.calendarId === 'string' &&
        (event.status === 'confirmed' || event.status === 'cancelled') &&
        typeof event.start === 'string' &&
        typeof event.properties === 'object';
      if (!valid) throw new Error('estado del calendario simulado no válido');
      calendar.#events.set(calendar.#key(event.calendarId, event.id), copy(event));
    }
    return calendar;
  }
}
