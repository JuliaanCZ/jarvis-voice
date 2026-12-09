/** Identificadores de evento deterministas (plan §5.4, H-10). */
import type { Fingerprint } from '../runtime/fingerprint.js';

/** base32hex en minúsculas: solo `0-9` y `a-v`, el alfabeto que admite Google Calendar. */
const ALPHABET = '0123456789abcdefghijklmnopqrstuv';

/** Codifica bytes sin relleno. */
export function base32hex(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

const fromHex = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

/** Longitud del cuerpo: 160 bits de la huella, 32 caracteres. Con el prefijo, 34 (límite: 5–1024). */
const BODY_LENGTH = 32;

/**
 * `jv` + base32hex(HMAC(clave de instalación, id de propuesta)). Solo depende de la propuesta y
 * de la clave: la reaprobación y cualquier reintento llegan al mismo identificador, y sin la clave
 * nadie puede calcular el de otra propuesta.
 */
export const eventId = (fingerprint: Fingerprint, proposalId: string): string =>
  `jv${base32hex(fromHex(fingerprint('evento', proposalId))).slice(0, BODY_LENGTH)}`;

export const EVENT_ID_PATTERN = /^jv[0-9a-v]{5,1022}$/;
