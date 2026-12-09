/** Solicitudes de Alexa sintéticas: ningún dato real. */
import { randomUUID } from 'node:crypto';

import { ZERO_SKILL_ID } from '../../config/src/index.js';

/** El ID de skill de ejemplo, el único que las reglas de gitleaks permiten escribir en el repositorio. */
export const SKILL_ID = ZERO_SKILL_ID;
/** Otra skill: se arma al ejecutar para no dejar en el código un ID con forma real. */
export const FOREIGN_SKILL_ID = [
  'amzn1',
  'ask',
  'skill',
  'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
].join('.');
export const USER_ID = 'amzn1.ask.account.USUARIO-SINTETICO';
export const PERSON_ID = 'amzn1.ask.person.PERSONA-SINTETICA';

export interface Options {
  skillId?: string;
  userId?: string;
  personId?: string | null;
  sessionId?: string;
  requestId?: string;
  at?: number;
  locale?: string;
}

function frame(request: Record<string, unknown>, options: Options) {
  const skillId = options.skillId ?? SKILL_ID;
  const userId = options.userId ?? USER_ID;
  const person = options.personId === null ? undefined : (options.personId ?? undefined);
  return {
    version: '1.0',
    session: {
      new: false,
      sessionId: options.sessionId ?? 'amzn1.echo-api.session.sintetica',
      application: { applicationId: skillId },
      user: { userId },
    },
    context: {
      System: {
        application: { applicationId: skillId },
        user: { userId },
        ...(person ? { person: { personId: person } } : {}),
      },
    },
    request: {
      requestId: options.requestId ?? `amzn1.echo-api.request.${randomUUID()}`,
      timestamp: new Date(options.at ?? Date.now()).toISOString(),
      locale: options.locale ?? 'es-US',
      ...request,
    },
  };
}

export const launch = (options: Options = {}) => frame({ type: 'LaunchRequest' }, options);
export const ended = (options: Options = {}) =>
  frame({ type: 'SessionEndedRequest', reason: 'USER_INITIATED' }, options);
export const intent = (
  name: string,
  slots: Record<string, string | undefined> = {},
  options: Options = {},
) =>
  frame(
    {
      type: 'IntentRequest',
      intent: {
        name,
        confirmationStatus: 'NONE',
        slots: Object.fromEntries(
          Object.entries(slots).map(([slot, value]) => [
            slot,
            { name: slot, confirmationStatus: 'NONE', ...(value === undefined ? {} : { value }) },
          ]),
        ),
      },
    },
    options,
  );
export const say = (texto: string | undefined, options: Options = {}) =>
  intent('DictarIntent', { texto }, options);
