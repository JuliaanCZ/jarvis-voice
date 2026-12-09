import { readFileSync, renameSync, writeFileSync } from 'node:fs';

import { z } from 'zod';

import { normalizePhrase } from './phrases.js';

export const PHRASE_INTENTS = ['process', 'save', 'discard', 'confirmSwitch'] as const;
export type PhraseIntent = (typeof PHRASE_INTENTS)[number];

/** Cómo se probó una frase: a 1 m, a 3 m, una frase parecida o dentro de un dictado (§4.7). */
export const TRIALS = ['1m', '3m', 'cercana', 'dictado'] as const;
export type Trial = (typeof TRIALS)[number];

const approvalSchema = z.strictObject({
  phrase: z.string(),
  intent: z.enum(PHRASE_INTENTS),
  approvedAt: z.iso.datetime({ offset: true }),
});

/** Lo que recibió Jarvis en una prueba: intent de Alexa y texto normalizado, sin audio. */
const sampleSchema = z.strictObject({
  intent: z.enum(PHRASE_INTENTS),
  trial: z.enum(TRIALS),
  /** Lo que la persona quiso decir (la frase de control, una parecida o un dictado). */
  said: z.string().max(300),
  /** Lo que llegó, normalizado. Vacío si Alexa no entregó texto. */
  heard: z.string().max(300),
  alexaIntent: z.string().max(100),
  /** La frase de control que el núcleo habría activado con ese texto, si alguna. */
  activated: z.enum(PHRASE_INTENTS).nullable(),
  at: z.iso.datetime({ offset: true }),
});

const calibrationSchema = z.strictObject({
  version: z.literal(1),
  approved: z.array(approvalSchema),
  samples: z.array(sampleSchema).optional(),
});

export type CalibrationApproval = z.infer<typeof approvalSchema>;
export type CalibrationSample = z.infer<typeof sampleSchema>;
export interface CalibrationData {
  approved: CalibrationApproval[];
  samples: CalibrationSample[];
}

export class CalibrationFileError extends Error {
  constructor() {
    super('el archivo de calibración no se puede leer o no cumple el formato');
    this.name = 'CalibrationFileError';
  }
}

export type Calibration =
  { status: 'ok' | 'missing'; approved: ReadonlySet<string> } | { status: 'invalid' };

export const calibrationKey = (intent: PhraseIntent, phrase: string): string =>
  `${intent}:${normalizePhrase(phrase)}`;

export function readCalibration(file: string): Calibration {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    return missing ? { status: 'missing', approved: new Set() } : { status: 'invalid' };
  }
  try {
    const { approved } = calibrationSchema.parse(JSON.parse(text.replace(/^\uFEFF/, '')));
    return {
      status: 'ok',
      approved: new Set(approved.map((entry) => calibrationKey(entry.intent, entry.phrase))),
    };
  } catch {
    return { status: 'invalid' };
  }
}

/** Un archivo ausente es una calibración vacía; uno ilegible o con otro formato lanza el error. */
export function loadCalibrationData(file: string): CalibrationData {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { approved: [], samples: [] };
    throw new CalibrationFileError();
  }
  try {
    const parsed = calibrationSchema.parse(JSON.parse(text.replace(/^\uFEFF/, '')));
    return { approved: parsed.approved, samples: parsed.samples ?? [] };
  } catch {
    throw new CalibrationFileError();
  }
}

/** Escribe un archivo nuevo y lo renombra: un corte nunca deja la calibración a medias. */
export function saveCalibrationData(file: string, data: CalibrationData): void {
  const temporary = `${file}.nuevo`;
  const body = { version: 1, approved: data.approved, samples: data.samples };
  writeFileSync(
    temporary,
    `${JSON.stringify(body, null, 2)}
`,
  );
  renameSync(temporary, file);
}
