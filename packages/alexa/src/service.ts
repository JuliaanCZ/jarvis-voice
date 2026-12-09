/**
 * Lo que Jarvis hace con una solicitud ya verificada: comprobar quién habla y, solo si es una
 * identidad emparejada, pasarla al núcleo. Una identidad desconocida solo puede intentar emparejar.
 */
import {
  attemptPairing,
  isActive,
  type Clock,
  type Fingerprint,
  type Identity,
  type Store,
} from '@jarvis/core';

import { answer, type Turno } from './answer.js';
import { personIdOf, userIdOf, type AlexaEnvelope } from './envelope.js';
import { parsePairingCode } from './pairing-code.js';
import { ending, listening, silent, type AlexaResponse } from './respond.js';
import { DICTATION_INTENT, DICTATION_SLOT } from './respond.js';

export const SUPPORTED_LOCALE = 'es-US';
/** La misma respuesta para quien nunca se emparejó y para un código que no valió. */
export const UNKNOWN_IDENTITY =
  'Esta skill todavía no está emparejada con este dispositivo. Si estás emparejando, dime el código de cuatro dígitos.';
export const PAIRED = 'Listo. Este dispositivo quedó emparejado con Jarvis.';
export const WRONG_LOCALE = 'Jarvis solo funciona en español de Estados Unidos.';

export interface AlexaServiceDeps {
  store: Store;
  fingerprint: Fingerprint;
  clock: Clock;
  newId(kind: string): string;
  /** El núcleo: aquí no se decide nada, solo se le pasa lo que dijo una identidad emparejada. */
  turno: Turno;
}

const dictatedText = (envelope: AlexaEnvelope): string | undefined => {
  const { request } = envelope;
  if (request.type !== 'IntentRequest' || request.intent.name !== DICTATION_INTENT)
    return undefined;
  return request.intent.slots?.[DICTATION_SLOT]?.value;
};

export class AlexaService {
  constructor(protected readonly deps: AlexaServiceDeps) {}

  /** Un evento de auditoría con un código enumerado y nunca datos de la persona. */
  protected async audit(
    event: 'identidad_desconocida' | 'solicitud_rechazada',
    code: string,
  ): Promise<void> {
    const { store, clock } = this.deps;
    await store.transaction((tx) =>
      tx.audit({ at: clock.now(), event, draftId: null, jobId: null, code }),
    );
  }

  /** La identidad emparejada de quien habla, o `undefined`. */
  protected async identityOf(envelope: AlexaEnvelope): Promise<Identity | undefined> {
    const { store, fingerprint } = this.deps;
    const userHash = fingerprint('usuario', userIdOf(envelope));
    const identity = await store.transaction((tx) => tx.getIdentity(userHash));
    return isActive(identity) ? identity : undefined;
  }

  /** Solo registra si Alexa entrega `personId`; no exige nada (D-6). */
  protected async notePerson(identity: Identity, envelope: AlexaEnvelope): Promise<void> {
    if (identity.personSeen || personIdOf(envelope) === undefined) return;
    await this.deps.store.transaction((tx) => {
      const current = tx.listIdentities().find((i) => i.id === identity.id);
      if (current && !current.personSeen) tx.updateIdentity({ ...current, personSeen: true });
    });
  }

  /** La solicitud es auténtica (firma y tiempo), pero es de otra skill. */
  async foreignSkill(): Promise<void> {
    await this.audit('solicitud_rechazada', 'skill_ajena');
  }

  /** Quien no está en la lista solo puede intentar emparejar; nada más llega al núcleo. */
  protected async stranger(envelope: AlexaEnvelope): Promise<AlexaResponse> {
    const { request } = envelope;
    if (request.type === 'SessionEndedRequest') return silent();
    const text = dictatedText(envelope);
    const code = text === undefined ? undefined : parsePairingCode(text);
    if (code === undefined) {
      await this.audit('identidad_desconocida', 'sin_emparejar');
      return listening(UNKNOWN_IDENTITY);
    }
    const outcome = await attemptPairing(this.deps, {
      userId: userIdOf(envelope),
      personId: personIdOf(envelope),
      code,
    });
    return outcome.ok ? ending(PAIRED) : listening(UNKNOWN_IDENTITY);
  }

  async handle(envelope: AlexaEnvelope): Promise<AlexaResponse> {
    const identity = await this.identityOf(envelope);
    if (!identity) return this.stranger(envelope);
    if (envelope.request.locale !== SUPPORTED_LOCALE) return ending(WRONG_LOCALE);
    await this.notePerson(identity, envelope);
    return answer(envelope, this.deps.turno);
  }
}
