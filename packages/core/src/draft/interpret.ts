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
  | 'estado'
  | 'ayuda'
  | 'respuesta_suelta'
  | 'agregar_entrega'
  | 'agregar_prueba'
  | 'agregar_estudio'
  | 'guardar'
  | 'cambiar_titulo'
  | 'cambiar_fecha'
  | 'cambiar_hora'
  | 'cambiar_duracion'
  | 'descartar_captura';

export type Interpretation = { kind: 'orden'; command: Command } | { kind: 'fragmento' };

/** Las frases que autorizan vienen de la configuración. */
export interface ControlPhrases {
  process: readonly string[];
  /** «Sí, guárdalo»: guarda lo que Jarvis acaba de leer. */
  save: readonly string[];
  discard: readonly string[];
}

export const DEFAULT_PHRASES: ControlPhrases = {
  process: ['listo procesa'],
  save: ['si guardalo'],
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
  ['cancelar', ['cancela', 'para', 'dejalo pendiente', 'lo dejo pendiente']],
  ['reintentar', ['reintenta']],
  [
    'estado',
    ['como va mi pedido', 'como va el pedido', 'como va mi pedido de ia', 'estado de mi pedido'],
  ],
  ['ayuda', ['ayuda']],
  // Alexa puede transcribir el artículo «un» o «una» como el dígito 1.
  [
    'agregar_entrega',
    ['agrega una entrega', 'agregar una entrega', 'agrega 1 entrega', 'agregar 1 entrega'],
  ],
  [
    'agregar_prueba',
    ['agrega una prueba', 'agregar una prueba', 'agrega 1 prueba', 'agregar 1 prueba'],
  ],
  [
    'agregar_estudio',
    [
      'agrega un bloque de estudio',
      'agregar un bloque de estudio',
      'agrega 1 bloque de estudio',
      'agregar 1 bloque de estudio',
    ],
  ],
  ['cambiar_titulo', ['cambia el titulo']],
  ['cambiar_fecha', ['cambia la fecha']],
  ['cambiar_hora', ['cambia la hora']],
  ['cambiar_duracion', ['cambia la duracion']],
  [
    'descartar_captura',
    ['descarta la captura', 'descarta la entrega', 'descarta la prueba', 'descarta el bloque'],
  ],
];

export function interpret(text: string, phrases: ControlPhrases): Interpretation {
  const said = normalizePhrase(text);
  const order = (command: Command): Interpretation => ({ kind: 'orden', command });
  const matches = (list: readonly string[]) => list.some((p) => normalizePhrase(p) === said);

  if (BARE_ANSWERS.has(said)) return order('respuesta_suelta');
  if (matches(phrases.process)) return order('procesar');
  if (matches(phrases.save)) return order('guardar');
  if (matches(phrases.discard)) return order('confirmar_descarte');
  const fixed = FIXED.find(([, list]) => list.includes(said));
  return fixed ? order(fixed[0]) : { kind: 'fragmento' };
}
