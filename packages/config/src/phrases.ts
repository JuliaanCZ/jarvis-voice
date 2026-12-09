// Carácter de uso privado para apartar la ñ mientras se quitan las tildes.
const ENYE = '';

export function normalizePhrase(phrase: string): string {
  return phrase
    .toLowerCase()
    .normalize('NFD')
    .replaceAll('ñ', ENYE)
    .replace(/\p{Mark}/gu, '')
    .replaceAll(ENYE, 'ñ')
    .replace(/[¿?¡!.,;:"']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
