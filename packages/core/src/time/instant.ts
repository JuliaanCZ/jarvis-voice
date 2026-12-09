/** De una fecha y una hora de pared a un instante, con los cambios de horario a la vista. */
import { DateTime } from 'luxon';

import type { PlainDate } from './dates.js';

export type InstantOutcome =
  | { tipo: 'ok'; ms: number }
  /** Esa hora no existe ese día: el reloj saltó hacia adelante. */
  | { tipo: 'inexistente' }
  /** Esa hora ocurre dos veces: el reloj retrocedió. */
  | { tipo: 'repetida'; primera: number; segunda: number };

export function resolveInstant(
  date: PlainDate,
  h: number,
  m: number,
  zone: string,
  occurrence?: 'primera' | 'segunda',
): InstantOutcome {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const guess = DateTime.fromObject({ year, month, day, hour: h, minute: m }, { zone });
  // Con un cambio de horario la conjetura puede caer una hora fuera: se miran las vecinas.
  const same = [guess.minus({ hours: 1 }), guess, guess.plus({ hours: 1 })]
    .filter((c) => c.year === year && c.month === month && c.day === day)
    .filter((c) => c.hour === h && c.minute === m)
    .map((c) => c.toMillis());
  const found = [...new Set(same)].sort((a, b) => a - b);
  if (found.length === 0) return { tipo: 'inexistente' };
  if (found.length === 1) return { tipo: 'ok', ms: found[0]! };
  const [primera, segunda] = found as [number, number];
  if (occurrence) return { tipo: 'ok', ms: occurrence === 'primera' ? primera : segunda };
  return { tipo: 'repetida', primera, segunda };
}
