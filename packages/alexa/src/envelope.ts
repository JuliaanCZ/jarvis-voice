/**
 * Lo que Jarvis lee de una solicitud de Alexa. Se valida con esquemas estrictos en lo que usa y se
 * ignora el resto: el cuerpo ya pasó la firma y el tiempo, pero nada de él se da por bueno sin forma.
 */
import { z } from 'zod';

const application = z.looseObject({ applicationId: z.string().min(1).max(200) });
const user = z.looseObject({ userId: z.string().min(1).max(500) });

const slot = z.looseObject({ name: z.string(), value: z.string().max(20_000).optional() });
const intent = z.looseObject({
  name: z.string().min(1).max(200),
  slots: z.record(z.string(), slot).optional(),
});

const base = {
  requestId: z.string().min(1).max(300),
  timestamp: z.iso.datetime({ offset: true }),
  locale: z.string().min(2).max(20),
};

export const requestSchema = z.discriminatedUnion('type', [
  z.looseObject({ type: z.literal('LaunchRequest'), ...base }),
  z.looseObject({ type: z.literal('IntentRequest'), ...base, intent }),
  z.looseObject({ type: z.literal('SessionEndedRequest'), ...base }),
]);

export const envelopeSchema = z.looseObject({
  session: z
    .looseObject({
      sessionId: z.string().min(1).max(500),
      application,
      user,
    })
    .optional(),
  context: z.looseObject({
    System: z.looseObject({
      application,
      user,
      person: z.looseObject({ personId: z.string().min(1).max(500) }).optional(),
    }),
  }),
  request: requestSchema,
});

export type AlexaEnvelope = z.infer<typeof envelopeSchema>;
export type AlexaRequest = AlexaEnvelope['request'];

export type ParsedEnvelope = { ok: true; envelope: AlexaEnvelope } | { ok: false };

/** `ok: false` para JSON ilegible, tipos de solicitud que Jarvis no atiende o formas incorrectas. */
export function parseEnvelope(body: string): ParsedEnvelope {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false };
  }
  const parsed = envelopeSchema.safeParse(json);
  return parsed.success ? { ok: true, envelope: parsed.data } : { ok: false };
}

/** El ID de la skill que consta en el contexto y, si existe, en la sesión: ambos deben coincidir. */
export function applicationIds(envelope: AlexaEnvelope): string[] {
  const ids = [envelope.context.System.application.applicationId];
  if (envelope.session) ids.push(envelope.session.application.applicationId);
  return ids;
}

export const userIdOf = (envelope: AlexaEnvelope): string => envelope.context.System.user.userId;
export const personIdOf = (envelope: AlexaEnvelope): string | undefined =>
  envelope.context.System.person?.personId;
