import { readFileSync } from 'node:fs';

import { z } from 'zod';

import { normalizePhrase } from './phrases.js';

export const PHRASE_INTENTS = ['process', 'save', 'discard', 'confirmSwitch'] as const;
export type PhraseIntent = (typeof PHRASE_INTENTS)[number];

const calibrationSchema = z.strictObject({
  version: z.literal(1),
  approved: z.array(
    z.strictObject({
      phrase: z.string(),
      intent: z.enum(PHRASE_INTENTS),
      approvedAt: z.iso.datetime({ offset: true }),
    }),
  ),
});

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
