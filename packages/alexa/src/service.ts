/**
 * Lo que Jarvis hace con una solicitud ya verificada: comprobar quién habla y, solo si es una
 * identidad emparejada, pasarla al núcleo. Una identidad desconocida solo puede intentar emparejar.
 */
import {
  attemptPairing,
  replies,
  SEEN_TTL_MS,
  isActive,
  type Clock,
  type Fingerprint,
  type Identity,
  type Store,
} from '@jarvis/core';

import { answer, type Turno } from './answer.js';
import type { CalibrationSession } from './calibration.js';
import { personIdOf, userIdOf, type AlexaEnvelope } from './envelope.js';
import { BUILT_IN_TEXT } from './translate.js';
import { parsePairingCode } from './pairing-code.js';
import { ending, listening, silent, type AlexaResponse } from './respond.js';
import { DICTATION_INTENT, DICTATION_SLOT } from './respond.js';

export const SUPPORTED_LOCALE = 'es-US';
/** La misma respuesta para quien nunca se emparejó y para un código que no valió. */
export const UNKNOWN_IDENTITY =
  'Esta skill todavía no está emparejada con este dispositivo. Si estás emparejando, dime el código de cuatro dígitos.';
export const PAIRED = 'Listo. Este dispositivo quedó emparejado con Jarvis.';
export const CALIBRATION_GREETING =
  'Modo de calibración. Dime la frase de prueba; solo repito lo que recibo.';
export const CALIBRATION_NO_TARGET =
  'Todavía no elegiste qué probar en la terminal. No guardé nada.';
export const CALIBRATION_OVER = 'El modo de calibración terminó. Arranca el gateway operativo.';
export const WRONG_LOCALE = 'Jarvis solo funciona en español de Estados Unidos.';

export interface AlexaServiceDeps {
  store: Store;
  fingerprint: Fingerprint;
  clock: Clock;
  newId(kind: string): string;
  /** El núcleo: aquí no se decide nada, solo se le pasa lo que dijo una identidad emparejada. */
  turno: Turno;
  /**
   * El modo temporal de arranque: mantiene las verificaciones de identidad, permite emparejar y
   * medir frases, y nada más. En este modo `turno` nunca se llama.
   */
  calibration?: { session: CalibrationSession; expiresAt: number };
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
      requestId: request.requestId,
    });
    if (outcome.ok) return ending(PAIRED);
    return listening(outcome.reason === 'repetida' ? replies.repeatedRequest : UNKNOWN_IDENTITY);
  }

  /** Lo único que hace una identidad emparejada en el modo de arranque: medir una frase. */
  protected async measure(
    envelope: AlexaEnvelope,
    calibration: NonNullable<AlexaServiceDeps['calibration']>,
  ): Promise<AlexaResponse> {
    const { request } = envelope;
    if (this.deps.clock.now() >= calibration.expiresAt) return ending(CALIBRATION_OVER);
    if (request.type === 'SessionEndedRequest') return silent();
    if (request.type === 'LaunchRequest') return listening(CALIBRATION_GREETING);
    // Una copia de la misma solicitud (aunque llegue a la vez) no cuenta como otra muestra.
    const { store, fingerprint, clock } = this.deps;
    const requestHash = fingerprint('solicitud', request.requestId);
    const now = clock.now();
    const first = await store.transaction((tx) => tx.markSeen(requestHash, now, now + SEEN_TTL_MS));
    if (!first) return listening(replies.repeatedRequest);
    const { name, slots } = request.intent;
    const received =
      name === DICTATION_INTENT ? slots?.[DICTATION_SLOT]?.value : BUILT_IN_TEXT[name];
    const recorded = calibration.session.record(name, received ?? '');
    if (!recorded) return listening(CALIBRATION_NO_TARGET);
    const label = name.replace(/^AMAZON\./, '').replace(/Intent$/, '');
    const text = recorded.sample.heard;
    return listening(`Recibí ${label} con el texto: ${text === '' ? 'nada' : text}.`);
  }

  async handle(envelope: AlexaEnvelope): Promise<AlexaResponse> {
    const identity = await this.identityOf(envelope);
    if (!identity) return this.stranger(envelope);
    if (envelope.request.locale !== SUPPORTED_LOCALE) return ending(WRONG_LOCALE);
    await this.notePerson(identity, envelope);
    const { calibration } = this.deps;
    if (calibration) return this.measure(envelope, calibration);
    return answer(envelope, this.deps.turno);
  }
}
