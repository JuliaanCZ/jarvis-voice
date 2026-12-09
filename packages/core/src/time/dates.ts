/** Fechas dichas con palabras (plan §4.6). Todo es relativo al día del que se parte, en la zona dada. */
import { DateTime } from 'luxon';

/** Una fecha civil `AAAA-MM-DD`, sin zona. */
export type PlainDate = string;

export type DateOutcome =
  | { tipo: 'fecha'; fecha: PlainDate }
  /** «El próximo martes»: la próxima ocurrencia y la de la semana siguiente. */
  | { tipo: 'candidatas'; fechas: [PlainDate, PlainDate] }
  | { tipo: 'pasada'; fecha: PlainDate }
  | { tipo: 'ausente' }
  | { tipo: 'ilegible' };

const WEEKDAYS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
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

const W = `(${WEEKDAYS.join('|')})`;
const M = `(${[...MONTHS, 'setiembre'].join('|')})`;
const DAY = '(\\d{1,2}|primero)';
const LEAD = /^(?:(?:para|hasta|vence|vencen|vencimiento|es|sera|seria|pon|ponla|ponlo) )+/;

const weekdayNumber = (name: string) => WEEKDAYS.indexOf(name) + 1;
const monthNumber = (name: string) => (name === 'setiembre' ? 9 : MONTHS.indexOf(name) + 1);
const dayNumber = (token: string) => (token === 'primero' ? 1 : Number(token));
const toIso = (date: DateTime): PlainDate => date.toISODate()!;

/** Próxima ocurrencia estrictamente futura de un día de la semana. */
function nextWeekday(today: DateTime, weekday: number): DateTime {
  return today.plus({ days: ((weekday - today.weekday + 6) % 7) + 1 });
}

const exact = (date: DateTime): DateOutcome => ({ tipo: 'fecha', fecha: toIso(date) });

/** Día y mes con año explícito o sin él. Sin año, hoy cuenta: «el 14 de diciembre» dicho el 14 es hoy. */
function monthDay(today: DateTime, day: number, month: number, year?: number): DateOutcome {
  if (year !== undefined) {
    const date = DateTime.fromObject({ year, month, day }, { zone: today.zone });
    if (!date.isValid) return { tipo: 'ilegible' };
    return date < today ? { tipo: 'pasada', fecha: toIso(date) } : exact(date);
  }
  // Hasta cuatro años: un 29 de febrero puede tardar en llegar.
  for (let offset = 0; offset <= 4; offset += 1) {
    const date = DateTime.fromObject(
      { year: today.year + offset, month, day },
      { zone: today.zone },
    );
    if (date.isValid && date >= today) return exact(date);
  }
  return { tipo: 'ilegible' };
}

/** «El 20»: el próximo mes en que exista ese día, contando el actual si todavía no pasó. */
function dayOnly(today: DateTime, day: number): DateOutcome {
  if (day < 1 || day > 31) return { tipo: 'ilegible' };
  for (let offset = 0; offset <= 12; offset += 1) {
    const month = today.startOf('month').plus({ months: offset });
    if (day > (month.daysInMonth ?? 31)) continue;
    const date = month.set({ day });
    if (date >= today) return exact(date);
  }
  return { tipo: 'ilegible' };
}

function onlyIfWeekday(outcome: DateOutcome, weekday: number): DateOutcome {
  if (outcome.tipo !== 'fecha') return outcome;
  const date = DateTime.fromISO(outcome.fecha);
  return date.weekday === weekday ? outcome : { tipo: 'ilegible' };
}

const unitDuration = (unit: string, amount: number) =>
  unit.startsWith('dia')
    ? { days: amount }
    : unit.startsWith('semana')
      ? { weeks: amount }
      : unit.startsWith('mes')
        ? { months: amount }
        : { years: amount };

/**
 * `text` ya viene normalizado por `speech` y sin la parte de la hora. `today` es el inicio del día
 * de referencia en la zona de la instalación.
 */
export function parseDate(text: string, today: DateTime): DateOutcome {
  const said = text.replace(LEAD, '').trim();
  if (!said) return { tipo: 'ausente' };
  const match = (pattern: RegExp) => pattern.exec(said);
  let m: RegExpExecArray | null;

  if (said === 'hoy') return exact(today);
  if (said === 'manana') return exact(today.plus({ days: 1 }));
  if (said === 'pasado manana') return exact(today.plus({ days: 2 }));

  // Dos candidatas: la próxima ocurrencia y la de la semana siguiente.
  m =
    match(
      new RegExp(
        `^(?:el )?(?:proximo|siguiente|este) ${W}(?: de la semana (?:proxima|siguiente|que viene))?$`,
      ),
    ) ??
    match(
      new RegExp(
        `^(?:el )?${W} (?:proximo|siguiente|que viene|de la semana (?:proxima|siguiente|que viene))$`,
      ),
    );
  if (m) {
    const first = nextWeekday(today, weekdayNumber(m[1]!));
    return { tipo: 'candidatas', fechas: [toIso(first), toIso(first.plus({ weeks: 1 }))] };
  }

  m = match(new RegExp(`^(?:el )?${W}$`));
  if (m) return exact(nextWeekday(today, weekdayNumber(m[1]!)));

  m = match(new RegExp(`^(?:el )?${W} ${DAY}(?: de ${M}(?: (?:de|del) (\\d{4}))?)?$`));
  if (m) {
    const day = dayNumber(m[2]!);
    const outcome = m[3]
      ? monthDay(today, day, monthNumber(m[3]), m[4] ? Number(m[4]) : undefined)
      : dayOnly(today, day);
    return onlyIfWeekday(outcome, weekdayNumber(m[1]!));
  }

  m = match(new RegExp(`^(?:el )?(?:dia )?${DAY} de ${M}(?: (?:de|del) (\\d{4}))?$`));
  if (m)
    return monthDay(today, dayNumber(m[1]!), monthNumber(m[2]!), m[3] ? Number(m[3]) : undefined);

  m = match(new RegExp(`^${M} ${DAY}(?: (?:de|del) (\\d{4}))?$`));
  if (m)
    return monthDay(today, dayNumber(m[2]!), monthNumber(m[1]!), m[3] ? Number(m[3]) : undefined);

  m = match(/^(?:el )?(?:dia )?(\d{1,2}|primero)$/);
  if (m) return dayOnly(today, dayNumber(m[1]!));

  m = match(/^(?:en|dentro de) (\d{1,3}) (dias?|semanas?|mes|meses|anos?)$/);
  if (m) {
    const amount = Number(m[1]);
    return amount === 0 ? { tipo: 'ilegible' } : exact(today.plus(unitDuration(m[2]!, amount)));
  }

  if (/^(?:el )?(?:a |al )?(?:fin|final) del? mes$/.test(said))
    return exact(today.endOf('month').startOf('day'));

  m = match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return monthDay(today, Number(m[3]), Number(m[2]), Number(m[1]));

  return { tipo: 'ilegible' };
}

/** Elige entre las candidatas con «el 22», «martes 22», «la primera» o «la segunda». */
export function chooseDate(text: string, candidates: readonly PlainDate[]): PlainDate | null {
  const said = text.replace(/^(?:el|la|los|las) /, '');
  const ordinals: ReadonlyArray<[RegExp, number]> = [
    [/\b(?:primer[oa]?|proxim[oa]|cercan[oa]|este|esta)\b/, 0],
    [/\b(?:segund[oa]|otr[oa]|siguiente|ultim[oa]|lejan[oa])\b/, 1],
  ];
  const day = /\b(\d{1,2})\b/.exec(said);
  if (day) {
    const found = candidates.filter((date) => Number(date.slice(8)) === Number(day[1]));
    return found.length === 1 ? found[0]! : null;
  }
  const ordinal = ordinals.find(([pattern]) => pattern.test(said));
  return ordinal ? (candidates[ordinal[1]] ?? null) : null;
}
