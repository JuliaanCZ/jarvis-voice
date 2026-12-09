/** Resolutor de fechas y horas, determinista y sin red (plan §4.6). */
import { DateTime } from 'luxon';

import { parseDate, type DateOutcome } from './dates.js';
import { speech } from './speech.js';
import { extractTime, type TimeOutcome } from './times.js';

/** El reloj inyectable y la zona de la instalación. */
export interface Reference {
  /** Milisegundos Unix del momento en que se dijo la expresión. */
  now: number;
  zone: string;
}

export interface Resolution {
  fecha: DateOutcome;
  hora: TimeOutcome;
}

/** El inicio del día de referencia en la zona. */
export const startOfToday = ({ now, zone }: Reference): DateTime =>
  DateTime.fromMillis(now, { zone }).startOf('day');

/** «Mañana a medianoche» deja «mañana a» al quitar la hora: se retira la preposición suelta. */
const DANGLING = /\s+(?:a|al|a la|a las|de|del|en|las|la|para)$/;

/** Separa la hora de la fecha y resuelve cada una. Una expresión puede traer solo una de las dos. */
export function resolveExpression(expression: string, ref: Reference): Resolution {
  const { time, rest } = extractTime(speech(expression));
  return { fecha: parseDate(rest.replace(DANGLING, ''), startOfToday(ref)), hora: time };
}

/** La respuesta a «¿a qué hora?»: admite una cifra suelta. */
export function resolveTimeAnswer(answer: string): TimeOutcome {
  return extractTime(speech(answer), true).time;
}
