/** Almacenamiento en memoria para la demo y las pruebas. Se pierde al cerrar el proceso. */
import {
  assertSynchronous,
  StoreConflictError,
  type Action,
  type Approval,
  type Identity,
  type PairingWindow,
  type AuditEntry,
  type Authorization,
  type Capture,
  type Draft,
  type Epoch,
  type Job,
  type Proposal,
  type Store,
  type StoreTransaction,
} from '@jarvis/core';

interface State {
  principals: Map<string, string>;
  drafts: Map<string, Draft>;
  jobs: Map<string, Job>;
  captures: Map<string, Capture>;
  proposals: Map<string, Proposal>;
  approvals: Map<string, Approval>;
  actions: Map<string, Action>;
  identities: Map<string, Identity>;
  windows: PairingWindow[];
  authorizations: Authorization[];
  epochs: Epoch[];
  seen: Map<string, number>;
  audit: AuditEntry[];
}

const emptyState = (): State => ({
  principals: new Map(),
  drafts: new Map(),
  jobs: new Map(),
  captures: new Map(),
  proposals: new Map(),
  approvals: new Map(),
  actions: new Map(),
  identities: new Map(),
  windows: [],
  authorizations: [],
  epochs: [],
  seen: new Map(),
  audit: [],
});

/** Entran y salen copias: quien llama no puede cambiar lo guardado sin pasar por `save`. */
const copy = <T>(value: T): T => structuredClone(value);

function transactionOn(state: State): StoreTransaction {
  const removeWhere = <T>(list: T[], gone: (item: T) => boolean): number => {
    let removed = 0;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (gone(list[i] as T)) {
        list.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  };

  return {
    ensurePrincipal(userHash, newId) {
      const known = state.principals.get(userHash);
      if (known) return known;
      state.principals.set(userHash, newId);
      return newId;
    },

    getDraft: (id) => copy(state.drafts.get(id)),
    listDrafts(owner) {
      return copy(
        [...state.drafts.values()]
          .reverse()
          .filter((d) => owner === undefined || d.owner === owner)
          .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt),
      );
    },
    saveDraft(draft) {
      const secondOpen =
        draft.status === 'abierto' &&
        [...state.drafts.values()].some(
          (d) => d.status === 'abierto' && d.owner === draft.owner && d.id !== draft.id,
        );
      if (secondOpen) throw new StoreConflictError('ya hay un borrador abierto');
      state.drafts.set(draft.id, copy(draft));
    },

    getJob: (id) => copy(state.jobs.get(id)),
    listJobs: (owner) =>
      copy([...state.jobs.values()].filter((j) => owner === undefined || j.owner === owner)),
    insertJob(job) {
      const duplicate = [...state.jobs.values()].some(
        (j) => j.id === job.id || j.idempotencyKey === job.idempotencyKey,
      );
      if (duplicate) throw new StoreConflictError('trabajo repetido');
      state.jobs.set(job.id, copy(job));
    },
    updateJob(job) {
      if (!state.jobs.has(job.id)) throw new StoreConflictError('trabajo inexistente');
      state.jobs.set(job.id, copy(job));
    },

    getCapture: (id) => copy(state.captures.get(id)),
    listCaptures(owner) {
      return copy(
        [...state.captures.values()]
          .reverse()
          .filter((c) => owner === undefined || c.owner === owner)
          .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt),
      );
    },
    saveCapture(capture) {
      const secondOpen =
        capture.status === 'abierta' &&
        [...state.captures.values()].some(
          (c) => c.status === 'abierta' && c.owner === capture.owner && c.id !== capture.id,
        );
      if (secondOpen) throw new StoreConflictError('ya hay una captura abierta');
      state.captures.set(capture.id, copy(capture));
    },
    deleteClosedCapturesBefore(time) {
      const gone = [...state.captures.values()].filter(
        (c) => c.status !== 'abierta' && c.updatedAt < time,
      );
      for (const capture of gone) state.captures.delete(capture.id);
      return gone.length;
    },

    getProposal: (id) => copy(state.proposals.get(id)),
    listProposals: (owner) =>
      copy([...state.proposals.values()].filter((p) => owner === undefined || p.owner === owner)),
    insertProposal(proposal) {
      if (state.proposals.has(proposal.id)) throw new StoreConflictError('propuesta repetida');
      state.proposals.set(proposal.id, copy(proposal));
    },
    updateProposal(proposal) {
      if (!state.proposals.has(proposal.id)) throw new StoreConflictError('propuesta inexistente');
      state.proposals.set(proposal.id, copy(proposal));
    },

    getApproval: (id) => copy(state.approvals.get(id)),
    listApprovals: (proposalId) =>
      copy(
        [...state.approvals.values()].filter(
          (a) => proposalId === undefined || a.proposalId === proposalId,
        ),
      ),
    insertApproval(approval) {
      if (state.approvals.has(approval.id)) throw new StoreConflictError('aprobación repetida');
      if (!state.proposals.has(approval.proposalId)) {
        throw new StoreConflictError('aprobación de una propuesta inexistente');
      }
      state.approvals.set(approval.id, copy(approval));
    },
    updateApproval(approval) {
      if (!state.approvals.has(approval.id)) throw new StoreConflictError('aprobación inexistente');
      state.approvals.set(approval.id, copy(approval));
    },
    deleteApprovalsBefore(time) {
      const gone = [...state.approvals.values()].filter((a) => a.authorizedAt < time);
      for (const approval of gone) state.approvals.delete(approval.id);
      return gone.length;
    },

    getAction: (id) => copy(state.actions.get(id)),
    getActionByProposal: (proposalId) =>
      copy([...state.actions.values()].find((a) => a.proposalId === proposalId)),
    listActions: (owner) =>
      copy([...state.actions.values()].filter((a) => owner === undefined || a.owner === owner)),
    insertAction(action) {
      const all = [...state.actions.values()];
      if (
        state.actions.has(action.id) ||
        all.some((a) => a.proposalId === action.proposalId || a.eventId === action.eventId)
      ) {
        throw new StoreConflictError('acción repetida');
      }
      if (!state.proposals.has(action.proposalId)) {
        throw new StoreConflictError('acción de una propuesta inexistente');
      }
      state.actions.set(action.id, copy(action));
    },
    updateAction(action) {
      if (!state.actions.has(action.id)) throw new StoreConflictError('acción inexistente');
      state.actions.set(action.id, copy(action));
    },

    getIdentity: (userHash) =>
      copy([...state.identities.values()].find((i) => i.userHash === userHash)),
    listIdentities: () => copy([...state.identities.values()]),
    insertIdentity(identity) {
      const all = [...state.identities.values()];
      if (state.identities.has(identity.id) || all.some((i) => i.userHash === identity.userHash)) {
        throw new StoreConflictError('identidad repetida');
      }
      state.identities.set(identity.id, copy(identity));
    },
    updateIdentity(identity) {
      if (!state.identities.has(identity.id)) throw new StoreConflictError('identidad inexistente');
      state.identities.set(identity.id, copy(identity));
    },

    getPairingWindow: () => copy(state.windows.at(-1)),
    insertPairingWindow(window) {
      if (state.windows.some((w) => w.id === window.id)) {
        throw new StoreConflictError('ventana repetida');
      }
      state.windows.push(copy(window));
    },
    updatePairingWindow(window) {
      const index = state.windows.findIndex((w) => w.id === window.id);
      if (index < 0) throw new StoreConflictError('ventana inexistente');
      state.windows[index] = copy(window);
    },

    insertAuthorization(authorization) {
      if (state.authorizations.some((a) => a.id === authorization.id)) {
        throw new StoreConflictError('autorización repetida');
      }
      state.authorizations.push(copy(authorization));
    },
    updateAuthorization(authorization) {
      const index = state.authorizations.findIndex((a) => a.id === authorization.id);
      if (index < 0) throw new StoreConflictError('autorización inexistente');
      state.authorizations[index] = copy(authorization);
    },
    latestAuthorization: (jobId) => copy(state.authorizations.findLast((a) => a.jobId === jobId)),
    deleteAuthorizationsBefore: (time) =>
      removeWhere(state.authorizations, (a) => a.authorizedAt < time),

    insertEpoch: (epoch) => void state.epochs.push(copy(epoch)),
    currentEpoch: () => copy(state.epochs.at(-1)),

    markSeen(requestHash, now, expiresAt) {
      const until = state.seen.get(requestHash);
      if (until !== undefined && until > now) return false;
      state.seen.set(requestHash, expiresAt);
      return true;
    },
    deleteExpiredSeen(now) {
      const expired = [...state.seen].filter(([, until]) => until <= now);
      for (const [hash] of expired) state.seen.delete(hash);
      return expired.length;
    },

    audit: (entry) => void state.audit.push(copy(entry)),
    listAudit: () => copy(state.audit),
    deleteAuditBefore: (time) => removeWhere(state.audit, (entry) => entry.at < time),
  };
}

export function createMemoryStore(installationId: string): Store {
  let state = emptyState();
  let closed = false;
  return {
    installationId,
    async transaction(work) {
      if (closed) throw new StoreConflictError('almacenamiento cerrado');
      // Se trabaja sobre una copia; solo si todo sale bien sustituye al estado.
      const draft = copy(state);
      const result = work(transactionOn(draft));
      assertSynchronous(result);
      state = draft;
      return result;
    },
    async close() {
      closed = true;
    },
  };
}
