/**
 * Traduce una solicitud de Alexa a la API de turnos. Aquí no se decide nada: la clasificación de
 * las frases de control, las confirmaciones y la regla de 6 s son del núcleo.
 */
import type { Entrada } from '@jarvis/core';

import { personIdOf, userIdOf, type AlexaEnvelope } from './envelope.js';
import { DICTATION_INTENT, DICTATION_SLOT } from './respond.js';

/**
 * - `turno`: pasa al núcleo.
 * - `vacio`: se pidió dictar y no llegó texto; se vuelve a escuchar sin tocar el estado.
 * - `fin`: la sesión terminó por parte de Alexa; no se puede responder con voz.
 * - `no_entendido`: Alexa no supo qué intent era.
 */
export type Translation =
  | { kind: 'turno'; entrada: Entrada }
  | { kind: 'vacio' }
  | { kind: 'fin'; entrada: Entrada }
  | { kind: 'no_entendido' };

/** Las intenciones integradas se vuelven las frases que el núcleo ya entiende. */
export const BUILT_IN_TEXT: Record<string, string> = {
  'AMAZON.CancelIntent': 'cancela',
  'AMAZON.StopIntent': 'cancela',
  'AMAZON.HelpIntent': 'ayuda',
  'AMAZON.YesIntent': 'sí',
  'AMAZON.NoIntent': 'no',
};

export function translate(envelope: AlexaEnvelope): Translation {
  const { request } = envelope;
  const common = {
    usuario: userIdOf(envelope),
    sesion: envelope.session?.sessionId ?? request.requestId,
    solicitud: request.requestId,
    hora: Date.parse(request.timestamp),
  };
  switch (request.type) {
    case 'LaunchRequest':
      return { kind: 'turno', entrada: { ...common, tipo: 'inicio' } };
    case 'SessionEndedRequest':
      return { kind: 'fin', entrada: { ...common, tipo: 'silencio' } };
    case 'IntentRequest': {
      const name = request.intent.name;
      const builtIn = BUILT_IN_TEXT[name];
      if (builtIn) return { kind: 'turno', entrada: { ...common, tipo: 'texto', texto: builtIn } };
      if (name !== DICTATION_INTENT) return { kind: 'no_entendido' };
      const text = request.intent.slots?.[DICTATION_SLOT]?.value?.trim();
      return text
        ? { kind: 'turno', entrada: { ...common, tipo: 'texto', texto: text } }
        : { kind: 'vacio' };
    }
  }
}

export { personIdOf };
