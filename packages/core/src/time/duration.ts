/** Duraciones dichas con palabras: «una hora y media», «45 minutos». */
import { speech } from './speech.js';

export const MIN_DURATION = 5;
export const MAX_DURATION = 720;

/** Minutos, o `null` si no se entiende o está fuera de 5 minutos a 12 horas. */
export function parseDuration(text: string): number | null {
  const said = speech(text).replace(/^(?:dura|duran|son|durara|por|durante|de) /, '');
  let minutes: number | null = null;
  let m: RegExpExecArray | null;
  if (/^media hora$/.test(said)) minutes = 30;
  else if (
    (m = /^(?:(\d{1,2}) horas? )?(?:y )?(?:con )?(\d{1,3}) (?:minutos?|mins?)$/.exec(said))
  ) {
    minutes = Number(m[1] ?? 0) * 60 + Number(m[2]);
  } else if ((m = /^(?:(\d{1,2}) )?horas? y (media|cuarto)$/.exec(said))) {
    minutes = Number(m[1] ?? 1) * 60 + (m[2] === 'media' ? 30 : 15);
  } else if ((m = /^(\d{1,2}) ?(?:horas?|hs|h)$/.exec(said))) minutes = Number(m[1]) * 60;
  else if ((m = /^(\d{1,2}):(\d{2})$/.exec(said))) minutes = Number(m[1]) * 60 + Number(m[2]);
  else if (/^hora$/.test(said)) minutes = 60;
  return minutes !== null && minutes >= MIN_DURATION && minutes <= MAX_DURATION ? minutes : null;
}
