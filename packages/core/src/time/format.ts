/** Cómo se lee una fecha, una hora y una duración en voz alta. */
import { DateTime } from 'luxon';

import type { PlainDate } from './dates.js';

const WEEKDAYS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

const parts = (date: PlainDate) => {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const weekday = DateTime.fromObject({ year, month, day }, { zone: 'UTC' }).weekday;
  return { year, month: MONTHS[month - 1]!, day, weekday: WEEKDAYS[weekday - 1]! };
};

/** «martes 22 de diciembre de 2026». */
export function formatDate(date: PlainDate): string {
  const { weekday, day, month, year } = parts(date);
  return `${weekday} ${day} de ${month} de ${year}`;
}

/** «martes 15 o martes 22 de diciembre», sin repetir el mes cuando es el mismo. */
export function formatCandidates(first: PlainDate, second: PlainDate): string {
  const a = parts(first);
  const b = parts(second);
  const left =
    a.month === b.month ? `${a.weekday} ${a.day}` : `${a.weekday} ${a.day} de ${a.month}`;
  return `${left} o al ${b.weekday} ${b.day} de ${b.month}`;
}

export const formatTime = (h: number, m: number): string =>
  `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

/** «Guayaquil» para `America/Guayaquil`; «Buenos Aires» para `America/Argentina/Buenos_Aires`. */
export function zoneLabel(zone: string): string {
  return (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ');
}

/** La fecha y la hora de pared de un instante en una zona. */
export function wallTime(ms: number, zone: string): { fecha: PlainDate; h: number; m: number } {
  const local = DateTime.fromMillis(ms, { zone });
  return { fecha: local.toISODate()!, h: local.hour, m: local.minute };
}

/** «1 hora 30 minutos», «45 minutos», «2 horas». */
export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const h = hours === 0 ? '' : `${hours} ${hours === 1 ? 'hora' : 'horas'}`;
  const m = rest === 0 ? '' : `${rest} ${rest === 1 ? 'minuto' : 'minutos'}`;
  return [h, m].filter(Boolean).join(' ');
}
