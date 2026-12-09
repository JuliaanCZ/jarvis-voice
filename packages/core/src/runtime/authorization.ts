/** Autorizaciones ligadas a una época, y el único punto que decide si algo puede ejecutarse. */
import type { Job } from '../draft/job.js';

export const AI_AUTHORIZATION_TTL_MS = 15 * 60_000;
/** Margen para los pequeños ajustes hacia atrás del reloj del sistema. */
const CLOCK_SKEW_MS = 5_000;

export interface Authorization {
  id: string;
  jobId: string;
  kind: 'ia';
  epoch: string;
  /** Huella con clave del contenido autorizado. */
  contentHash: string;
  sessionHash: string;
  authorizedAt: number;
  expiresAt: number;
  consumedAt: number | null;
}

export type Denial = 'sin_autorizacion' | 'consumida' | 'otra_epoca' | 'vencida';

export type Decision = { ok: true } | { ok: false; reason: Denial };

/** Lo que `puedeEjecutar` mira: sirve igual para la IA y para las aprobaciones de calendario. */
export type Grant = Pick<Authorization, 'epoch' | 'authorizedAt' | 'expiresAt' | 'consumedAt'>;

/** Exige la misma época, vigencia y que no se haya consumido. */
export function puedeEjecutar(
  authorization: Grant | undefined,
  context: { epoch: string; now: number },
): Decision {
  const deny = (reason: Denial): Decision => ({ ok: false, reason });
  if (!authorization) return deny('sin_autorizacion');
  if (authorization.consumedAt !== null) return deny('consumida');
  if (authorization.epoch !== context.epoch) return deny('otra_epoca');
  const { authorizedAt, expiresAt } = authorization;
  if (context.now > expiresAt || context.now < authorizedAt - CLOCK_SKEW_MS) {
    return deny('vencida');
  }
  return { ok: true };
}

/** Un trabajo que espera confirmación no conserva ningún lease. */
export function needsConfirmation(job: Job, errorCode: string, now: number): Job {
  return {
    ...job,
    status: 'requiere_confirmacion',
    errorCode,
    leaseToken: null,
    leaseUntil: null,
    updatedAt: now,
  };
}

/** Pudo llegar al proveedor: solo vuelve con «reintenta» y una confirmación nueva. */
export function interrupted(job: Job, errorCode: string, now: number): Job {
  return {
    ...job,
    status: 'interrumpido',
    errorCode,
    leaseToken: null,
    leaseUntil: null,
    updatedAt: now,
  };
}

/** Efecto de una época nueva sobre un trabajo; `null` si no cambia. */
export function onNewEpoch(job: Job, epoch: string, now: number): Job | null {
  if (job.status === 'ejecutando') return interrupted(job, 'cambio_de_epoca', now);
  if (job.status === 'en_cola' && job.epoch !== epoch) {
    return needsConfirmation(job, 'cambio_de_epoca', now);
  }
  return null;
}

/** Vencimiento de la cola y de los leases; `null` si no cambia. */
export function onTimeout(job: Job, now: number): Job | null {
  if (job.status === 'en_cola' && now - job.authorizedAt > AI_AUTHORIZATION_TTL_MS) {
    return needsConfirmation(job, 'vencida', now);
  }
  if (job.status === 'ejecutando' && job.leaseUntil !== null && now > job.leaseUntil) {
    return interrupted(job, 'lease_vencido', now);
  }
  return null;
}

/** Un resultado solo se acepta si el trabajo sigue ejecutando con el mismo lease. */
export const acceptsResult = (job: Job, leaseToken: string): boolean =>
  job.status === 'ejecutando' && job.leaseToken === leaseToken;
