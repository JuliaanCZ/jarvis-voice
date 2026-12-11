/** Cuándo una confirmación por voz vale (plan §4.3, S-9 y S-10). */
import { providerKey } from '../provider/catalog.js';
import type { Draft, Prompt, PromptKind } from './draft.js';

export const PROMPT_TTL_MS = 5 * 60_000;
export const MAX_ENTRY_AGE_MS = 6_000;

/** Una entrada con efecto de más de 6 s no hace nada: quien la dijo ya oyó un error. */
export const isLate = (sentAt: number, now: number): boolean => now - sentAt > MAX_ENTRY_AGE_MS;

export interface TurnContext {
  sessionHash: string;
  epoch: string;
  now: number;
}

/** La pregunta debe ser de esta versión, esta sesión, esta época y de hace 5 min como máximo. */
export function currentPrompt(draft: Draft, kind: PromptKind, context: TurnContext): Prompt | null {
  const prompt = draft.prompt;
  if (!prompt || prompt.kind !== kind) return null;
  const age = context.now - prompt.askedAt;
  const valid =
    prompt.version === draft.version &&
    prompt.sessionHash === context.sessionHash &&
    prompt.epoch === context.epoch &&
    // Una pregunta hecha para otro proveedor o perfil no vale para la elección de ahora.
    (prompt.providerKey ?? '') === providerKey(draft.provider) &&
    age >= 0 &&
    age <= PROMPT_TTL_MS;
  return valid ? prompt : null;
}

export function ask(draft: Draft, kind: PromptKind, context: TurnContext, attempt = 1): Draft {
  return {
    ...draft,
    prompt: {
      kind,
      version: draft.version,
      sessionHash: context.sessionHash,
      epoch: context.epoch,
      askedAt: context.now,
      attempt,
      providerKey: providerKey(draft.provider),
    },
    updatedAt: context.now,
  };
}
