/**
 * Cuándo una frase elige un proveedor (plan §4.4, ADR-0009). La regla es cerrada y por palabras
 * completas: el modelo nunca decide el proveedor y un texto cualquiera no lo cambia.
 *
 * - **Elección de un turno completo**: «con claude», «usa gemini», «hazlo con chat g p t». Es una
 *   orden de proveedor. Solo cuando Jarvis acaba de preguntar «¿con cuál?» basta el nombre solo.
 * - **Elección dentro de un dictado**: la frase empieza o termina con «con / usando / usa / en» y
 *   el nombre («haz un plan para la mudanza con gemini»). Una mención en medio del texto («el
 *   informe compara claude y gemini») es contenido, no una elección.
 * - Si el texto nombra a más de un proveedor, la elección es ambigua y se pide aclaración.
 */
import { normalizePhrase } from '@jarvis/config/phrases';

import type { ProviderInfo } from './catalog.js';

export type Selection =
  | { kind: 'ninguna' }
  | { kind: 'eleccion'; provider: ProviderInfo }
  | { kind: 'ambigua'; providers: ProviderInfo[] };

const NONE: Selection = { kind: 'ninguna' };

/** Palabras que, justo antes del nombre, lo convierten en una elección. */
const INTROS: ReadonlySet<string> = new Set([
  'con',
  'usando',
  'utilizando',
  'usa',
  'utiliza',
  'usar',
  'en',
]);

/** Todo lo que puede preceder al nombre cuando el turno entero es la elección. */
const TURN_LEADS: ReadonlySet<string> = new Set(
  [
    'con',
    'usa',
    'usando',
    'utiliza',
    'utilizando',
    'usar',
    'en',
    'mejor con',
    'mejor usa',
    'hazlo con',
    'hazla con',
    'ponlo con',
    'procesalo con',
    'envialo con',
    'envialo a',
    'prefiero',
    'prefiero usar',
    'quiero usar',
    'quiero que uses',
    'lo quiero con',
  ].map(normalizePhrase),
);

interface Occurrence {
  provider: ProviderInfo;
  /** Posición de la primera palabra del nombre. */
  start: number;
  /** Posición siguiente a la última palabra del nombre. */
  end: number;
}

const words = (text: string): string[] => {
  const normalized = normalizePhrase(text);
  return normalized === '' ? [] : normalized.split(' ');
};

function occurrences(tokens: readonly string[], known: readonly ProviderInfo[]): Occurrence[] {
  const found: Occurrence[] = [];
  for (const provider of known) {
    for (const alias of provider.aliases) {
      const name = words(alias);
      if (name.length === 0) continue;
      for (let start = 0; start + name.length <= tokens.length; start += 1) {
        if (name.every((word, offset) => tokens[start + offset] === word)) {
          found.push({ provider, start, end: start + name.length });
        }
      }
    }
  }
  return found;
}

function distinct(list: readonly Occurrence[]): ProviderInfo[] {
  const seen = new Map<string, ProviderInfo>();
  for (const { provider } of list) seen.set(provider.id, provider);
  return [...seen.values()];
}

/**
 * ¿Todo el turno es una elección de proveedor? Con `bare`, el nombre solo también lo es: solo se
 * usa justo después de preguntar «¿con cuál?».
 */
export function detectTurnSelection(
  text: string,
  known: readonly ProviderInfo[],
  options: { bare: boolean },
): Selection {
  const tokens = words(text);
  const hits = occurrences(tokens, known).filter((hit) => hit.end === tokens.length);
  for (const hit of hits) {
    const lead = tokens.slice(0, hit.start).join(' ');
    if ((lead === '' && options.bare) || (lead !== '' && TURN_LEADS.has(lead))) {
      return { kind: 'eleccion', provider: hit.provider };
    }
  }
  return NONE;
}

/** ¿Un dictado empieza o termina eligiendo un proveedor? Nombra a dos: ambigua. */
export function detectDictationSelection(text: string, known: readonly ProviderInfo[]): Selection {
  const tokens = words(text);
  const all = occurrences(tokens, known);
  const chosen = all.filter((hit) => {
    const intro = tokens[hit.start - 1];
    if (hit.start === 0 || intro === undefined || !INTROS.has(intro)) return false;
    return hit.end === tokens.length || hit.start - 1 === 0;
  });
  if (chosen.length === 0) return NONE;
  const providers = distinct(all);
  if (providers.length > 1) return { kind: 'ambigua', providers };
  return { kind: 'eleccion', provider: chosen[0]!.provider };
}
