/** Puerto de almacenamiento. Cada instancia pertenece a una sola instalación. */
import type { Draft } from '../draft/draft.js';
import type { Job } from '../draft/job.js';
import type { Authorization } from '../runtime/authorization.js';
import type { Epoch } from '../runtime/epoch.js';

export type AuditEvent =
  | 'borrador_abierto'
  | 'borrador_descartado'
  | 'trabajo_autorizado'
  | 'trabajo_enviado'
  | 'trabajo_hecho'
  | 'trabajo_fallido'
  | 'trabajo_pendiente'
  | 'trabajo_interrumpido'
  | 'trabajo_cancelado'
  | 'resultado_tardio'
  | 'entrada_tardia'
  | 'solicitud_repetida'
  | 'epoca_nueva'
  | 'purga';

/** Solo metadatos (§8.7): no hay ningún campo donde quepa texto dictado o una clave. */
export interface AuditEntry {
  at: number;
  event: AuditEvent;
  draftId: string | null;
  jobId: string | null;
  /** Código enumerado: motivo de un error o de una época. */
  code: string | null;
}

export class StoreConflictError extends Error {
  constructor(what: string) {
    super(`conflicto de almacenamiento: ${what}`);
    this.name = 'StoreConflictError';
  }
}

export interface StoreTransaction {
  /** Devuelve el identificador de la persona, creándolo con `newId` si no existe. */
  ensurePrincipal(userHash: string, newId: string, now: number): string;

  getDraft(id: string): Draft | undefined;
  /** Del actualizado más recientemente al más antiguo. */
  listDrafts(owner?: string): Draft[];
  /** Inserta o reemplaza. Rechaza un segundo borrador abierto de la misma persona. */
  saveDraft(draft: Draft): void;

  getJob(id: string): Job | undefined;
  /** En orden de creación. */
  listJobs(owner?: string): Job[];
  /** Rechaza un identificador o una clave de idempotencia repetidos. */
  insertJob(job: Job): void;
  updateJob(job: Job): void;

  insertAuthorization(authorization: Authorization): void;
  updateAuthorization(authorization: Authorization): void;
  latestAuthorization(jobId: string): Authorization | undefined;
  deleteAuthorizationsBefore(time: number): number;

  insertEpoch(epoch: Epoch): void;
  currentEpoch(): Epoch | undefined;

  /** `false` si la solicitud ya se había visto y su registro no ha vencido. */
  markSeen(requestHash: string, now: number, expiresAt: number): boolean;
  deleteExpiredSeen(now: number): number;

  audit(entry: AuditEntry): void;
  listAudit(): AuditEntry[];
  deleteAuditBefore(time: number): number;
}

export interface Store {
  readonly installationId: string;
  /**
   * Todo o nada. La función es síncrona a propósito: nada puede intercalarse entre comprobar una
   * autorización y cambiar el estado del trabajo.
   */
  transaction<T>(work: (tx: StoreTransaction) => T): Promise<T>;
  close(): Promise<void>;
}

export function assertSynchronous(value: unknown): void {
  const promise = value as PromiseLike<unknown> | null | undefined;
  if (typeof promise?.then !== 'function') return;
  // El rechazo posterior de esa promesa ya no interesa: la transacción falla aquí.
  promise.then(undefined, () => undefined);
  throw new StoreConflictError('la transacción no puede ser asíncrona');
}
