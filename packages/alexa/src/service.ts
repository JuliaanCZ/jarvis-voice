/**
 * Lo que Jarvis hace con una solicitud ya verificada: comprobar quién habla y, solo si es una
 * identidad emparejada, pasarla al núcleo.
 */
import { isActive, type Clock, type Fingerprint, type Store } from '@jarvis/core';

import { answer, type Turno } from './answer.js';
import { personIdOf, userIdOf, type AlexaEnvelope } from './envelope.js';
import { ending, type AlexaResponse } from './respond.js';

export const SUPPORTED_LOCALE = 'es-US';
export const UNKNOWN_IDENTITY =
  'Esta skill todavía no está emparejada con este dispositivo. Pide a la persona dueña que la empareje.';
export const WRONG_LOCALE = 'Jarvis solo funciona en español de Estados Unidos.';

export interface AlexaServiceDeps {
  store: Store;
  fingerprint: Fingerprint;
  clock: Clock;
  /** El núcleo: aquí no se decide nada, solo se le pasa lo que dijo una identidad emparejada. */
  turno: Turno;
}

export class AlexaService {
  constructor(protected readonly deps: AlexaServiceDeps) {}

  /** Una identidad desconocida no obtiene nada y deja un evento de auditoría sin datos suyos. */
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
  protected async identityOf(envelope: AlexaEnvelope) {
    const { store, fingerprint } = this.deps;
    const userHash = fingerprint('usuario', userIdOf(envelope));
    const identity = await store.transaction((tx) => tx.getIdentity(userHash));
    return isActive(identity) ? identity : undefined;
  }

  /** Solo registra si Alexa entrega `personId`; no exige nada (D-6). */
  protected async notePerson(identity: { id: string }, envelope: AlexaEnvelope): Promise<void> {
    if (personIdOf(envelope) === undefined) return;
    const { store } = this.deps;
    await store.transaction((tx) => {
      const current = [...tx.listIdentities()].find((i) => i.id === identity.id);
      if (current && !current.personSeen) tx.updateIdentity({ ...current, personSeen: true });
    });
  }

  /** La solicitud es auténtica (firma y tiempo), pero es de otra skill. */
  async foreignSkill(): Promise<void> {
    await this.audit('solicitud_rechazada', 'skill_ajena');
  }

  async handle(envelope: AlexaEnvelope): Promise<AlexaResponse> {
    const identity = await this.identityOf(envelope);
    if (!identity) {
      await this.audit('identidad_desconocida', 'sin_emparejar');
      return ending(UNKNOWN_IDENTITY);
    }
    if (envelope.request.locale !== SUPPORTED_LOCALE) return ending(WRONG_LOCALE);
    await this.notePerson(identity, envelope);
    return answer(envelope, this.deps.turno);
  }
}
