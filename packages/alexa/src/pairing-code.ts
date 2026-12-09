/** El código de emparejamiento dictado: cuatro dígitos, dichos o escritos, y nada más. */
import { normalizePhrase } from '@jarvis/config/phrases';

const WORDS: Record<string, string> = {
  cero: '0',
  uno: '1',
  una: '1',
  dos: '2',
  tres: '3',
  cuatro: '4',
  cinco: '5',
  seis: '6',
  siete: '7',
  ocho: '8',
  nueve: '9',
};

/**
 * Acepta «1234», «1 2 3 4», «1-2-3-4» y «uno dos tres cuatro». Cualquier otra palabra la
 * descarta: así un dictado cualquiera nunca cuenta como intento de emparejamiento.
 */
export function parsePairingCode(text: string): string | undefined {
  const tokens = normalizePhrase(text)
    .replace(/[-–]/g, ' ')
    .split(' ')
    .filter((token) => token !== '');
  let digits = '';
  for (const token of tokens) {
    const mapped = /^\d+$/.test(token) ? token : WORDS[token];
    if (mapped === undefined) return undefined;
    digits += mapped;
  }
  return /^\d{4}$/.test(digits) ? digits : undefined;
}
