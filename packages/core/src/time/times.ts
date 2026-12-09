/** Horas dichas con palabras (plan §4.6). */

export type TimeOutcome =
  /** Una hora que no admite dudas: 20:00, mediodía, «fin del día». */
  | { tipo: 'hora'; h: number; m: number }
  /** De 1 a 11 sin franja: ¿de la mañana o de la noche? `h` ya incluye la resta de «menos cuarto». */
  | { tipo: 'franja'; h: number; m: number }
  /** «A las 12» sin franja: ¿mediodía o medianoche? */
  | { tipo: 'doce'; m: number }
  /** «Medianoche»: 00:00 o 23:59. */
  | { tipo: 'medianoche' }
  | { tipo: 'ausente' }
  | { tipo: 'ilegible' };

type Franja = 'manana' | 'madrugada' | 'tarde' | 'noche' | 'dia' | 'mediodia';
type Label = Franja | 'am' | 'pm';

const TIME = new RegExp(
  '(?:\\b(a las|a la|las|la) )?\\b(\\d{1,2})(?::(\\d{2}))?' +
    '(?: y (media|cuarto|\\d{1,2})| menos (cuarto|\\d{1,2}))?' +
    '(?: en punto)?' +
    '(?: ?\\b(am|pm)\\b| (?:de la|del|de el|por la|en la) (manana|madrugada|tarde|noche|dia|mediodia)\\b| (horas|hrs|hs|h)\\b)?',
  'g',
);

const clock = (h: number, m: number): TimeOutcome => ({ tipo: 'hora', h, m });

/** La hora de 24 h que corresponde a una hora de 1 a 12 con su franja. */
function withFranja(h: number, label: Label): number | null {
  if (h < 1 || h > 12) return null;
  switch (label) {
    case 'am':
    case 'madrugada':
      return h === 12 ? 0 : h;
    case 'manana':
      return h;
    case 'pm':
    case 'tarde':
      return h === 12 ? 12 : h + 12;
    case 'noche':
      // «A las 2 de la noche» es de madrugada; «8 de la noche», las 20:00.
      return h === 12 ? 0 : h <= 5 ? h : h + 12;
    case 'dia':
    case 'mediodia':
      return h === 12 ? 12 : h <= 6 ? h + 12 : h;
  }
}

interface Spoken {
  hourText: string;
  minuteText?: string | undefined;
  extra?: string | undefined;
  minus?: string | undefined;
  label?: Label | undefined;
}

function build(spokenTime: Spoken): TimeOutcome {
  const { hourText, minuteText, extra, minus, label } = spokenTime;
  const spoken = Number(hourText);
  let minutes = minuteText ? Number(minuteText) : 0;
  if (extra) minutes = extra === 'media' ? 30 : extra === 'cuarto' ? 15 : Number(extra);
  let behind = 0;
  if (minus) behind = minus === 'cuarto' ? 15 : Number(minus);
  if (minutes > 59 || behind > 59 || spoken > 23) return { tipo: 'ilegible' };

  // «8 menos cuarto» son las 7:45: se resta sobre la hora de 24 h ya resuelta.
  const shift = (h: number): TimeOutcome => {
    const total = (h * 60 + minutes - behind + 1440) % 1440;
    return clock(Math.floor(total / 60), total % 60);
  };

  if (label) {
    if (spoken > 12) return shift(spoken);
    const h = withFranja(spoken, label);
    return h === null ? { tipo: 'ilegible' } : shift(h);
  }
  // Notación de 24 h: «20:00», «00:30» y «08:00» (con cero inicial y minutos).
  const twentyFour =
    spoken === 0 || spoken > 12 || (minuteText !== undefined && hourText.startsWith('0'));
  if (twentyFour) return shift(spoken);
  if (spoken === 12 && behind === 0) return { tipo: 'doce', m: minutes };
  const total = spoken * 60 + minutes - behind;
  return total < 60
    ? { tipo: 'doce', m: total }
    : { tipo: 'franja', h: Math.floor(total / 60), m: total % 60 };
}

function fromMatch(m: RegExpExecArray): TimeOutcome | null {
  const [, prefix, hourText, minuteText, extra, minus, meridiem, franja, suffix] = m;
  // Una cifra suelta puede ser un día del mes: hace falta algún indicio de que es una hora.
  if (!(prefix || minuteText || extra || minus || meridiem || franja || suffix)) return null;
  return build({
    hourText: hourText!,
    minuteText,
    extra,
    minus,
    label: (meridiem ?? franja) as Label | undefined,
  });
}

const SPECIAL: ReadonlyArray<readonly [RegExp, TimeOutcome]> = [
  // «A las 12 del mediodía» lo resuelve el patrón general, que reconoce la franja.
  [/(?<!\bdel |\bde la )\bmediodia\b/, clock(12, 0)],
  [/\bmedianoche\b/, { tipo: 'medianoche' }],
  [/\b(?:fin|final) d(?:el|e) dia\b/, clock(23, 59)],
];

/** Devuelve la hora que dice el texto y el resto, sin ella. `bare` admite un número suelto como hora. */
export function extractTime(text: string, bare = false): { time: TimeOutcome; rest: string } {
  const strip = (m: RegExpExecArray) =>
    `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();

  for (const [pattern, time] of SPECIAL) {
    const m = pattern.exec(text);
    if (m) return { time, rest: strip(m) };
  }

  TIME.lastIndex = 0;
  for (let m = TIME.exec(text); m; m = TIME.exec(text)) {
    const time = fromMatch(m);
    if (time) return { time, rest: strip(m) };
    if (m[0] === '') TIME.lastIndex += 1;
  }
  const loose = bare ? /^(\d{1,2})$/.exec(text) : null;
  if (loose) return { time: build({ hourText: loose[1]! }), rest: '' };
  return { time: { tipo: 'ausente' }, rest: text };
}

/** Contesta «¿de la mañana o de la noche?»: la hora de 24 h, o `null` si no se entiende. */
export function chooseFranja(text: string, h: number, m: number): { h: number; m: number } | null {
  const word = /\b(manana|madrugada|tarde|noche|am|pm|mediodia|dia)\b/.exec(
    text.replace(/\ba m\b/, 'am').replace(/\bp m\b/, 'pm'),
  );
  if (!word) return null;
  const resolved = withFranja(h, word[1] as Label);
  return resolved === null ? null : { h: resolved, m };
}

/** Contesta «¿mediodía o medianoche?» para un «12» sin franja. */
export function chooseTwelve(text: string, m: number): { h: number; m: number } | null {
  if (/\b(medianoche|noche|madrugada|cero|00)\b/.test(text)) return { h: 0, m };
  if (/\b(mediodia|dia|manana|tarde)\b/.test(text)) return { h: 12, m };
  return null;
}

/** Contesta «¿a las 00:00 o a las 23:59?» para «medianoche». */
export function chooseMidnight(text: string): { h: number; m: number } | null {
  if (/23:?59|\b(terminar|termina|final|fin|cierre|cierra|ultimo|23)\b/.test(text)) {
    return { h: 23, m: 59 };
  }
  if (
    /00:?00|\b(0|00|cero|empezar|empieza|inicio|comienzo|comienza|principio|temprano)\b/.test(text)
  ) {
    return { h: 0, m: 0 };
  }
  return null;
}

/** Contesta «¿la primera o la segunda vez?» en una hora repetida por el cambio de horario. */
export function chooseOccurrence(text: string): 'primera' | 'segunda' | null {
  if (/\b(primer[oa]?|1|verano|antes)\b/.test(text)) return 'primera';
  if (/\b(segund[oa]?|2|invierno|despues|otra)\b/.test(text)) return 'segunda';
  return null;
}
