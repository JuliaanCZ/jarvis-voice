/** Cómo se muestra el contenido de un calendario en la terminal. */
import { formatDate, formatTime, wallTime, zoneLabel } from '../time/format.js';
import type { CalendarEvent } from './port.js';

/** El vencimiento de una entrega es el final del evento; los demás se leen por su inicio. */
function moment(event: CalendarEvent): string {
  const at = wallTime(
    Date.parse(event.properties['jv_kind'] === 'entrega' ? event.end : event.start),
    event.timeZone,
  );
  return `${formatDate(at.fecha)} a las ${formatTime(at.h, at.m)}, hora de ${zoneLabel(event.timeZone)}`;
}

export const formatEventLine = (event: CalendarEvent, position: number): string =>
  `${position}. ${event.summary} · ${
    event.properties['jv_kind'] === 'entrega' ? 'vence el ' : ''
  }${moment(event)}`;

/** Un evento por línea, por orden de inicio. */
export function formatCalendar(name: string, events: readonly CalendarEvent[]): string[] {
  if (events.length === 0) return [`Calendario simulado «${name}»: sin eventos.`];
  const count = events.length === 1 ? '1 evento' : `${events.length} eventos`;
  return [
    `Calendario simulado «${name}»: ${count}.`,
    ...events.map((event, i) => formatEventLine(event, i + 1)),
  ];
}
