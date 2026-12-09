/** Purga por plazos (plan §8.7). La política es la misma para cualquier almacenamiento. */
import { purgeContent, type Draft } from '../draft/draft.js';
import { inProgress, type Job } from '../draft/job.js';
import type { StoreTransaction } from './port.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Un borrador descartado se puede recuperar durante este plazo. */
export const DISCARDED_RETENTION_MS = DAY;
export const SENT_CONTENT_RETENTION_MS = DAY;
export const AUTHORIZATION_RETENTION_MS = 30 * DAY;
/** La propuesta pierde su contenido (no su hash) y la aprobación se borra (plan §8.7). */
export const PROPOSAL_RETENTION_MS = 30 * DAY;
/** Una captura cerrada, descartada o vencida ya no tiene contenido: sus metadatos duran un día. */
export const CLOSED_CAPTURE_RETENTION_MS = DAY;

export interface Retention {
  /** Inactividad máxima de un borrador abierto o de un pedido por confirmar. */
  draftHours: number;
  auditDays: number;
}

export const DEFAULT_RETENTION: Retention = { draftHours: 72, auditDays: 90 };

const isWaiting = (job: Job) =>
  job.status === 'requiere_confirmacion' || job.status === 'necesita_datos';

/** `null` si el contenido se conserva; si no, los trabajos que hay que cancelar. */
function expired(draft: Draft, jobs: Job[], now: number, retention: Retention): Job[] | null {
  const inactive = retention.draftHours * HOUR;
  if (draft.status === 'abierto') return now - draft.updatedAt >= inactive ? [] : null;
  if (draft.status === 'descartado') {
    return now - draft.updatedAt >= DISCARDED_RETENTION_MS ? [] : null;
  }
  if (jobs.some(inProgress)) return null;

  const waiting = jobs.filter(isWaiting);
  const lastChange = Math.max(...jobs.map((j) => j.updatedAt), jobs.length ? 0 : draft.updatedAt);
  if (waiting.length > 0) {
    return now - Math.max(lastChange, draft.updatedAt) >= inactive ? waiting : null;
  }
  return now - lastChange >= SENT_CONTENT_RETENTION_MS ? [] : null;
}

/** Una captura abierta e inactiva pierde su contenido; devuelve cuántas. */
function purgeCaptures(tx: StoreTransaction, now: number, retention: Retention): number {
  let purged = 0;
  for (const capture of tx.listCaptures()) {
    if (capture.status !== 'abierta' || now - capture.updatedAt < retention.draftHours * HOUR) {
      continue;
    }
    tx.saveCapture({ ...capture, status: 'vencida', items: [], prompt: null, updatedAt: now });
    tx.audit({ at: now, event: 'purga', draftId: null, jobId: null, code: 'captura' });
    purged += 1;
  }
  // `+ 1`: al cumplirse el plazo exacto ya se borra, igual que el resto de la purga.
  tx.deleteClosedCapturesBefore(now - CLOSED_CAPTURE_RETENTION_MS + 1);
  return purged;
}

/** Devuelve cuántos borradores y capturas perdieron su contenido. */
export function purge(
  tx: StoreTransaction,
  now: number,
  retention: Retention = DEFAULT_RETENTION,
): number {
  let purged = 0;
  const jobs = tx.listJobs();
  for (const draft of tx.listDrafts()) {
    if (draft.fragments.length === 0 && draft.status !== 'abierto') continue;
    const cancel = expired(
      draft,
      jobs.filter((job) => job.draftId === draft.id),
      now,
      retention,
    );
    if (!cancel) continue;
    for (const job of cancel) {
      tx.updateJob({ ...job, status: 'cancelado', errorCode: 'sin_actividad', updatedAt: now });
      tx.audit({
        at: now,
        event: 'trabajo_cancelado',
        draftId: draft.id,
        jobId: job.id,
        code: 'sin_actividad',
      });
    }
    tx.saveDraft(purgeContent(draft, now));
    tx.audit({ at: now, event: 'purga', draftId: draft.id, jobId: null, code: draft.status });
    purged += 1;
  }
  purged += purgeCaptures(tx, now, retention);
  for (const proposal of tx.listProposals()) {
    if (proposal.payload !== null && now - proposal.createdAt >= PROPOSAL_RETENTION_MS) {
      tx.updateProposal({ ...proposal, payload: null, updatedAt: now });
    }
  }
  tx.deleteApprovalsBefore(now - PROPOSAL_RETENTION_MS + 1);
  tx.deleteExpiredSeen(now);
  tx.deleteAuditBefore(now - retention.auditDays * DAY);
  tx.deleteAuthorizationsBefore(now - AUTHORIZATION_RETENTION_MS);
  return purged;
}
