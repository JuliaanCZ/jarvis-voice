/**
 * Modelo de interacción es-US, generado y reproducible: la misma entrada da exactamente los mismos
 * bytes. Todo el texto libre entra por un único slot `AMAZON.SearchQuery` de `DictarIntent`; el
 * servidor decide qué significa (frases de control, captura guiada, fragmento).
 */
import { DICTATION_INTENT, DICTATION_SLOT } from './respond.js';

export const MODEL_LOCALE = 'es-US';

/**
 * `AMAZON.SearchQuery` exige una frase portadora en cada ejemplo (H-4). Estos son los únicos
 * ejemplos de invocación del intent; en elicitación llega solo `{texto}`.
 */
export const CARRIER_PHRASES = [
  'agrega {texto}',
  'anota {texto}',
  'apunta {texto}',
  'dicta {texto}',
  'haz {texto}',
  'necesito {texto}',
  'quiero {texto}',
  'toma nota de {texto}',
] as const;

const ELICITATION_PROMPT = 'Elicit.Slot.texto';
const ELICITATION_TEXT = '¿Qué quieres agregar?';

/** Intenciones integradas que el servidor traduce a frases del núcleo. */
export const BUILT_IN_INTENTS = [
  'AMAZON.CancelIntent',
  'AMAZON.FallbackIntent',
  'AMAZON.HelpIntent',
  'AMAZON.NoIntent',
  'AMAZON.StopIntent',
  'AMAZON.YesIntent',
] as const;

export interface InteractionModel {
  interactionModel: {
    languageModel: {
      invocationName: string;
      intents: {
        name: string;
        slots?: { name: string; type: string }[];
        samples: string[];
      }[];
      types: [];
    };
    dialog: {
      intents: {
        name: string;
        confirmationRequired: false;
        prompts: Record<string, never>;
        slots: {
          name: string;
          type: string;
          confirmationRequired: false;
          elicitationRequired: true;
          prompts: { elicitation: string };
        }[];
      }[];
    };
    prompts: { id: string; variations: { type: 'PlainText'; value: string }[] }[];
  };
}

export function renderModel(options: { invocationName: string }): InteractionModel {
  return {
    interactionModel: {
      languageModel: {
        invocationName: options.invocationName,
        intents: [
          ...BUILT_IN_INTENTS.map((name) => ({ name, samples: [] as string[] })),
          {
            name: DICTATION_INTENT,
            slots: [{ name: DICTATION_SLOT, type: 'AMAZON.SearchQuery' }],
            samples: [...CARRIER_PHRASES],
          },
        ],
        types: [],
      },
      dialog: {
        intents: [
          {
            name: DICTATION_INTENT,
            confirmationRequired: false,
            prompts: {},
            slots: [
              {
                name: DICTATION_SLOT,
                type: 'AMAZON.SearchQuery',
                confirmationRequired: false,
                elicitationRequired: true,
                prompts: { elicitation: ELICITATION_PROMPT },
              },
            ],
          },
        ],
      },
      prompts: [
        {
          id: ELICITATION_PROMPT,
          variations: [{ type: 'PlainText', value: ELICITATION_TEXT }],
        },
      ],
    },
  };
}

/** El texto que se escribe en el archivo: JSON con sangría y un salto final, siempre igual. */
export const serializeModel = (model: InteractionModel): string =>
  `${JSON.stringify(model, null, 2)}\n`;
