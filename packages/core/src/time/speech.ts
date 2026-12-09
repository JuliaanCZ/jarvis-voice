/** Texto dictado a una forma comparable: minúsculas, sin tildes ni signos y con las cifras en dígitos. */

/** Quita tildes y signos, une «a. m.» en «am» y colapsa los espacios. Conserva `:` y `-` para las horas y fechas. */
export function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Mark}/gu, '')
    .replace(/\b([ap])\s?\.\s?m\b\.?/g, '$1m')
    .replace(/[^a-z0-9:\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const UNITS: Readonly<Record<string, number>> = {
  cero: 0,
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciseis: 16,
  diecisiete: 17,
  dieciocho: 18,
  diecinueve: 19,
  veinte: 20,
  veintiun: 21,
  veintiuno: 21,
  veintiuna: 21,
  veintidos: 22,
  veintitres: 23,
  veinticuatro: 24,
  veinticinco: 25,
  veintiseis: 26,
  veintisiete: 27,
  veintiocho: 28,
  veintinueve: 29,
};

/** Decenas que se pueden unir con «y» a una unidad: «treinta y uno», «cuarenta y cinco». */
const TENS: Readonly<Record<string, number>> = {
  veinte: 20,
  treinta: 30,
  cuarenta: 40,
  cincuenta: 50,
};

const lookup = (table: Readonly<Record<string, number>>, word: string | undefined) =>
  word !== undefined && Object.hasOwn(table, word) ? table[word] : undefined;

/** Convierte las cifras dichas con palabras («ocho», «treinta y uno») en dígitos. */
export function wordsToDigits(normalized: string): string {
  const words = normalized.split(' ');
  const out: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const ten = lookup(TENS, word);
    const unit = lookup(UNITS, words[i + 2]);
    if (ten !== undefined && words[i + 1] === 'y' && unit !== undefined && unit > 0 && unit < 10) {
      out.push(String(ten + unit));
      i += 2;
      continue;
    }
    const value = lookup(UNITS, word);
    out.push(value === undefined ? word : String(value));
  }
  return out.join(' ');
}

/** Normaliza y convierte las cifras: la forma sobre la que trabaja el resolutor. */
export const speech = (text: string): string => wordsToDigits(normalizeSpeech(text));
