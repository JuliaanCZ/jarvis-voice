/** Respuestas de Alexa: voz en SSML, y el siguiente turno de dictado sin frase portadora. */
import { speak } from './ssml.js';

export const DICTATION_INTENT = 'DictarIntent';
export const DICTATION_SLOT = 'texto';

export const REPROMPT = 'Sigo aquí. Puedes continuar o decir «ayuda».';

export interface AlexaResponse {
  version: '1.0';
  response: {
    outputSpeech?: { type: 'SSML'; ssml: string };
    reprompt?: { outputSpeech: { type: 'SSML'; ssml: string } };
    shouldEndSession: boolean;
    directives?: {
      type: 'Dialog.ElicitSlot';
      slotToElicit: string;
      updatedIntent: {
        name: string;
        confirmationStatus: 'NONE';
        slots: Record<string, { name: string; confirmationStatus: 'NONE' }>;
      };
    }[];
  };
}

/** Responde y cierra la sesión. Con texto vacío, solo cierra. */
export function ending(text: string): AlexaResponse {
  return {
    version: '1.0',
    response: {
      ...(text ? { outputSpeech: { type: 'SSML', ssml: speak(text) } } : {}),
      shouldEndSession: true,
    },
  };
}

/**
 * Responde y deja la sesión abierta pidiendo el slot de dictado: la siguiente frase llega entera,
 * sin «anota» ni ninguna otra frase portadora (H-4).
 */
export function listening(text: string, reprompt: string = REPROMPT): AlexaResponse {
  return {
    version: '1.0',
    response: {
      outputSpeech: { type: 'SSML', ssml: speak(text || reprompt) },
      reprompt: { outputSpeech: { type: 'SSML', ssml: speak(reprompt) } },
      shouldEndSession: false,
      directives: [
        {
          type: 'Dialog.ElicitSlot',
          slotToElicit: DICTATION_SLOT,
          updatedIntent: {
            name: DICTATION_INTENT,
            confirmationStatus: 'NONE',
            slots: { [DICTATION_SLOT]: { name: DICTATION_SLOT, confirmationStatus: 'NONE' } },
          },
        },
      ],
    },
  };
}

/** Una respuesta que Alexa acepta para una solicitud que no debe tener voz (fin de sesión). */
export const silent = (): AlexaResponse => ({
  version: '1.0',
  response: { shouldEndSession: true },
});
