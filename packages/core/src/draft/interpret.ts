/**
 * Intérprete autoritativo (plan §4.2). Una orden solo se reconoce si ocupa el turno completo;
 * dentro de un texto más largo es parte del dictado.
 */
import { normalizePhrase } from '@jarvis/config/phrases';

export type Command =
  | 'procesar'
  | 'confirmar_descarte'
  | 'descartar'
  | 'borrar_ultimo'
  | 'corregir_ultimo'
  | 'leer'
  | 'retomar'
  | 'cancelar'
  | 'reintentar'
  | 'ayuda'
  | 'respuesta_suelta';

export type Interpretation = { kind: 'orden'; command: Command } | { kind: 'fragmento' };

/** Las frases que autorizan vienen de la configuración. */
export interface ControlPhrases {
  process: readonly string[];
  discard: readonly string[];
}

export const DEFAULT_PHRASES: ControlPhrases = {
  process: ['listo procesa'],
  discard: ['si descartalo'],
};

/** Por sí solas nunca autorizan, aunque la configuración las incluya como frase de control. */
const BARE_ANSWERS = new Set(['si', 'no', 'listo']);

const FIXED: ReadonlyArray<[Command, readonly string[]]> = [
  ['descartar', ['descarta el borrador', 'descarta borrador']],
  ['borrar_ultimo', ['borra lo ultimo']],
  ['corregir_ultimo', ['corrige lo ultimo']],
  ['leer', ['que entendiste', 'leeme el borrador']],
  ['retomar', ['continua', 'retoma el borrador']],
  ['cancelar', ['cancela', 'para']],
  ['reintentar', ['reintenta']],
  ['ayuda', ['ayuda']],
];

export function interpret(text: string, phrases: ControlPhrases): Interpretation {
  const said = normalizePhrase(text);
  const order = (command: Command): Interpretation => ({ kind: 'orden', command });
  const matches = (list: readonly string[]) => list.some((p) => normalizePhrase(p) === said);

  if (BARE_ANSWERS.has(said)) return order('respuesta_suelta');
  if (matches(phrases.process)) return order('procesar');
  if (matches(phrases.discard)) return order('confirmar_descarte');
  const fixed = FIXED.find(([, list]) => list.includes(said));
  return fixed ? order(fixed[0]) : { kind: 'fragmento' };
}
