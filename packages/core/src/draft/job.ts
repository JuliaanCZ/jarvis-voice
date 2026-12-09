/** Trabajos, clave de idempotencia e intentos (plan §4.3). */
import { createHash } from 'node:crypto';

import type { ProviderRef } from './draft.js';

export type JobStatus =
  | 'en_cola'
  | 'ejecutando'
  | 'hecho'
  | 'necesita_datos'
  | 'cupo_agotado'
  | 'fallido'
  | 'interrumpido'
  /** Reservado: hoy una cola vencida pasa a `requiere_confirmacion`. */
  | 'caducado'
  | 'requiere_confirmacion'
  | 'cancelado';

export interface Job {
  id: string;
  owner: string;
  draftId: string;
  draftVersion: number;
  /** En PR-2 solo existe el trabajo de prueba. */
  type: 'noop';
  provider: ProviderRef;
  status: JobStatus;
  idempotencyKey: string;
  attempt: number;
  epoch: string;
  authorizedAt: number;
  leaseToken: string | null;
  leaseUntil: number | null;
  errorCode: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface JobIdentity {
  installationId: string;
  draftId: string;
  draftVersion: number;
  provider: ProviderRef;
  attempt: number;
}

/** H(instalación, borrador, versión, proveedor, perfil, intento), sin ambigüedad entre campos. */
export function idempotencyKey(identity: JobIdentity): string {
  const parts = [
    identity.installationId,
    identity.draftId,
    identity.draftVersion,
    identity.provider.id,
    identity.provider.profile,
    identity.attempt,
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

const RETRYABLE: ReadonlySet<JobStatus> = new Set([
  'interrumpido',
  'fallido',
  'cupo_agotado',
  'caducado',
  'requiere_confirmacion',
]);

/** «reintenta» prepara el intento siguiente; repetirlo no vuelve a sumar. */
export function nextAttempt(job: Job): number | null {
  return RETRYABLE.has(job.status) ? job.attempt + 1 : null;
}

export const inProgress = (job: Job): boolean =>
  job.status === 'en_cola' || job.status === 'ejecutando';
