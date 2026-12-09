/**
 * Emparejamiento (plan §8.8): la única forma de que una identidad de Alexa nueva llegue a la
 * lista permitida. Una ventana explícita, un código de cuatro dígitos de un solo uso, cinco
 * minutos de vida y cinco intentos fallidos como máximo. Un código incorrecto, vencido o ya
 * consumido no autoriza nada.
 */
import { randomInt } from 'node:crypto';

import { SEEN_TTL_MS } from '../draft/turn.js';
import type { Clock } from '../runtime/clock.js';
import type { Fingerprint } from '../runtime/fingerprint.js';
import type { Store } from '../store/port.js';
import type { Identity, PairingWindow } from './identity.js';

export const PAIRING_TTL_MS = 5 * 60_000;
export const MAX_PAIRING_ATTEMPTS = 5;

export interface PairingDeps {
  store: Store;
  clock: Clock;
  fingerprint: Fingerprint;
  newId(kind: string): string;
}

export type PairingOutcome =
  | { ok: true; identity: Identity }
  | {
      ok: false;
      reason: 'sin_ventana' | 'vencida' | 'consumida' | 'incorrecto' | 'agotada' | 'repetida';
    };

const isOpen = (w: PairingWindow, now: number) =>
  w.closedAt === null && w.consumedAt === null && now < w.expiresAt;

/** Abre una ventana nueva y cierra la anterior. El código solo se devuelve aquí. */
export async function openPairing(
  deps: PairingDeps,
  random: () => number = () => randomInt(0, 10_000),
): Promise<{ code: string; expiresAt: number }> {
  const code = String(random()).padStart(4, '0');
  const now = deps.clock.now();
  await deps.store.transaction((tx) => {
    const previous = tx.getPairingWindow();
    if (previous && isOpen(previous, now)) tx.updatePairingWindow({ ...previous, closedAt: now });
    tx.insertPairingWindow({
      id: deps.newId('emparejamiento'),
      codeHash: deps.fingerprint('emparejamiento', code),
      openedAt: now,
      expiresAt: now + PAIRING_TTL_MS,
      failedAttempts: 0,
      consumedAt: null,
      closedAt: null,
    });
    tx.audit({ at: now, event: 'emparejamiento_abierto', draftId: null, jobId: null, code: null });
  });
  return { code, expiresAt: now + PAIRING_TTL_MS };
}

/** Cierra la ventana abierta, si la hay. */
export async function closePairing(deps: PairingDeps): Promise<void> {
  const now = deps.clock.now();
  await deps.store.transaction((tx) => {
    const window = tx.getPairingWindow();
    if (window && isOpen(window, now)) tx.updatePairingWindow({ ...window, closedAt: now });
  });
}

export interface PairingAttempt {
  userId: string;
  personId?: string | undefined;
  code: string;
  /**
   * El `requestId` de la solicitud. Se marca como visto en la misma transacción que el intento:
   * una copia (aunque llegue a la vez) no cuenta como otro intento ni consume la ventana.
   */
  requestId?: string | undefined;
}

/** Todo ocurre en una sola transacción: dos intentos a la vez no consumen la ventana dos veces. */
export async function attemptPairing(
  deps: PairingDeps,
  attempt: PairingAttempt,
): Promise<PairingOutcome> {
  const { store, fingerprint } = deps;
  const now = deps.clock.now();
  const outcome = await store.transaction((tx): PairingOutcome => {
    const fail = (reason: Extract<PairingOutcome, { ok: false }>['reason']): PairingOutcome => {
      tx.audit({
        at: now,
        event: 'emparejamiento_fallido',
        draftId: null,
        jobId: null,
        code: reason,
      });
      return { ok: false, reason };
    };
    if (attempt.requestId !== undefined) {
      const requestHash = fingerprint('solicitud', attempt.requestId);
      if (!tx.markSeen(requestHash, now, now + SEEN_TTL_MS)) {
        tx.audit({ at: now, event: 'solicitud_repetida', draftId: null, jobId: null, code: null });
        return { ok: false, reason: 'repetida' };
      }
    }
    const window = tx.getPairingWindow();
    if (!window) return fail('sin_ventana');
    if (window.consumedAt !== null) return fail('consumida');
    if (window.closedAt !== null)
      return fail(window.failedAttempts >= MAX_PAIRING_ATTEMPTS ? 'agotada' : 'sin_ventana');
    if (now >= window.expiresAt) {
      tx.updatePairingWindow({ ...window, closedAt: now });
      return fail('vencida');
    }
    if (fingerprint('emparejamiento', attempt.code) !== window.codeHash) {
      const failedAttempts = window.failedAttempts + 1;
      const exhausted = failedAttempts >= MAX_PAIRING_ATTEMPTS;
      tx.updatePairingWindow({ ...window, failedAttempts, closedAt: exhausted ? now : null });
      return fail(exhausted ? 'agotada' : 'incorrecto');
    }

    tx.updatePairingWindow({ ...window, consumedAt: now });
    const userHash = fingerprint('usuario', attempt.userId);
    const personHash = attempt.personId ? fingerprint('persona', attempt.personId) : null;
    const existing = tx.getIdentity(userHash);
    const identity: Identity = existing
      ? {
          ...existing,
          personHash: personHash ?? existing.personHash,
          personSeen: existing.personSeen || personHash !== null,
          pairedAt: now,
          revokedAt: null,
        }
      : {
          id: deps.newId('identidad'),
          userHash,
          personHash,
          personSeen: personHash !== null,
          pairedAt: now,
          revokedAt: null,
        };
    if (existing) tx.updateIdentity(identity);
    else tx.insertIdentity(identity);
    tx.audit({ at: now, event: 'emparejamiento_ok', draftId: null, jobId: null, code: null });
    return { ok: true, identity };
  });
  return outcome;
}

/** Revoca una identidad por su identificador. `false` si no existe o ya estaba revocada. */
export async function revokeIdentity(deps: PairingDeps, id: string): Promise<boolean> {
  const now = deps.clock.now();
  return deps.store.transaction((tx) => {
    const identity = tx.listIdentities().find((i) => i.id === id);
    if (!identity || identity.revokedAt !== null) return false;
    tx.updateIdentity({ ...identity, revokedAt: now });
    tx.audit({ at: now, event: 'identidad_revocada', draftId: null, jobId: null, code: null });
    return true;
  });
}

/** El estado de la última ventana, sin el código. */
export type PairingStatus = 'ninguna' | 'abierta' | 'consumida' | 'vencida' | 'cerrada';

export async function pairingStatus(
  deps: Pick<PairingDeps, 'store' | 'clock'>,
): Promise<{ status: PairingStatus; expiresAt: number | null; failedAttempts: number }> {
  const now = deps.clock.now();
  const window = await deps.store.transaction((tx) => tx.getPairingWindow());
  if (!window) return { status: 'ninguna', expiresAt: null, failedAttempts: 0 };
  const status: PairingStatus =
    window.consumedAt !== null
      ? 'consumida'
      : window.closedAt !== null
        ? 'cerrada'
        : now >= window.expiresAt
          ? 'vencida'
          : 'abierta';
  return { status, expiresAt: window.expiresAt, failedAttempts: window.failedAttempts };
}
