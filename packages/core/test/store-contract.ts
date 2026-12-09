/** Batería de contrato: todo almacenamiento debe pasarla. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Identity, PairingWindow } from '../src/identity/identity.js';
import type { Action } from '../src/outbox/action.js';
import type { Capture } from '../src/calendar/capture.js';
import type { EventPayload } from '../src/calendar/event.js';
import type { Approval, Proposal } from '../src/calendar/proposal.js';
import { appendFragment, correctLast, newDraft, type Draft } from '../src/draft/draft.js';
import type { Job } from '../src/draft/job.js';
import type { Authorization } from '../src/runtime/authorization.js';
import { StoreConflictError, type Store } from '../src/store/port.js';

export const sampleDraft = (id: string, owner = 'p-1', now = 1000): Draft =>
  appendFragment(
    newDraft({ id, owner, provider: { id: 'ficticio', profile: 'demo' }, now }),
    { text: `texto de ${id} con ñ y 🦜`, requestHash: 'r1' },
    now,
  );

export const sampleJob = (id: string, extra: Partial<Job> = {}): Job => ({
  id,
  owner: 'p-1',
  draftId: 'b-1',
  draftVersion: 1,
  type: 'noop',
  provider: { id: 'ficticio', profile: 'demo' },
  status: 'en_cola',
  idempotencyKey: `clave-${id}`,
  attempt: 1,
  epoch: 'e-1',
  authorizedAt: 1000,
  leaseToken: null,
  leaseUntil: null,
  errorCode: null,
  createdAt: 1000,
  updatedAt: 1000,
  ...extra,
});

export const samplePayload = (title = 'informe mensual con ñ y 🦜'): EventPayload => ({
  v: 1,
  tipo: 'entrega',
  titulo: title,
  inicio: '2026-12-23T00:30:00.000Z',
  fin: '2026-12-23T01:00:00.000Z',
  zona: 'America/Guayaquil',
  calendario: 'Jarvis Pruebas',
  destino: 'fake',
  duracion: null,
  entrega: null,
});

export const sampleCapture = (id: string, owner = 'p-1', now = 1000): Capture => ({
  id,
  owner,
  status: 'abierta',
  version: 3,
  items: [
    {
      id: 'i-1',
      kind: 'entrega',
      title: `título de ${id} con ñ y 🦜`,
      dateExpression: 'el próximo martes a las 8',
      saidAt: now,
      timeSpoken: { tipo: 'franja', h: 8, m: 0 },
      link: null,
    },
  ],
  prompt: {
    kind: 'confirmar_guardado',
    version: 3,
    sessionHash: 's',
    epoch: 'e-1',
    askedAt: now,
    listHash: 'huella',
  },
  createdAt: now,
  updatedAt: now,
});

export const sampleProposal = (id: string, owner = 'p-1', now = 1000): Proposal => ({
  id,
  owner,
  type: 'calendar.create',
  payload: samplePayload(),
  payloadHash: `hash-${id}`,
  dedupeKey: `dedupe-${id}`,
  destination: 'Jarvis Pruebas',
  createdAt: now,
  updatedAt: now,
});

export const sampleAction = (
  id: string,
  proposalId: string,
  owner = 'p-1',
  now = 1000,
): Action => ({
  id,
  owner,
  type: 'calendar.create',
  proposalId,
  approvalId: `v-${proposalId}`,
  eventId: `jv${proposalId.replace(/\W/g, '')}`,
  status: 'pendiente',
  attempts: 0,
  epoch: null,
  errorCode: null,
  retryAt: null,
  createdAt: now,
  updatedAt: now,
});

export const sampleIdentity = (id: string, userHash = `usuario-${id}`, now = 1000): Identity => ({
  id,
  userHash,
  personHash: null,
  personSeen: false,
  pairedAt: now,
  revokedAt: null,
});

export const sampleWindow = (id: string, now = 1000): PairingWindow => ({
  id,
  codeHash: `codigo-${id}`,
  openedAt: now,
  expiresAt: now + 300_000,
  failedAttempts: 0,
  consumedAt: null,
  closedAt: null,
});

export const sampleApproval = (id: string, proposalId: string, owner = 'p-1'): Approval => ({
  id,
  owner,
  proposalId,
  payloadHash: `hash-${proposalId}`,
  destination: 'Jarvis Pruebas',
  channel: 'voz',
  epoch: 'e-1',
  sessionHash: 's',
  authorizedAt: 1000,
  expiresAt: 1000 + 300_000,
  consumedAt: null,
});

const sampleAuthorization = (id: string, authorizedAt: number): Authorization => ({
  id,
  jobId: 't-1',
  kind: 'ia',
  epoch: 'e-1',
  contentHash: 'huella',
  sessionHash: 'sesion',
  authorizedAt,
  expiresAt: authorizedAt + 100,
  consumedAt: null,
});

export function describeStoreContract(name: string, open: () => Promise<Store>): void {
  describe(`contrato de almacenamiento: ${name}`, () => {
    let store: Store;
    const run = <T>(work: Parameters<Store['transaction']>[0]) =>
      store.transaction(work) as Promise<T>;
    beforeEach(async () => {
      store = await open();
      await run((tx) => {
        tx.ensurePrincipal('hash-1', 'p-1', 1);
        tx.ensurePrincipal('hash-2', 'p-2', 1);
      });
    });
    afterEach(async () => {
      await store.close();
    });

    it('conserva el identificador de cada persona', async () => {
      expect(await run((tx) => tx.ensurePrincipal('hash-1', 'otro', 2))).toBe('p-1');
    });

    it('guarda y recupera un borrador con fragmentos y pregunta', async () => {
      let draft = sampleDraft('b-1');
      draft = correctLast(draft, { text: 'corregido', requestHash: 'r2' }, 1001)!;
      draft.prompt = {
        kind: 'algo_mas',
        version: draft.version,
        sessionHash: 's',
        epoch: 'e-1',
        askedAt: 1001,
        attempt: 2,
      };
      await run((tx) => tx.saveDraft(draft));
      expect(await run((tx) => tx.getDraft('b-1'))).toEqual(draft);

      const without = { ...draft, provider: null, prompt: null, fragments: [] };
      await run((tx) => tx.saveDraft(without));
      expect(await run((tx) => tx.getDraft('b-1'))).toEqual(without);
      expect(await run((tx) => tx.getDraft('no-existe'))).toBeUndefined();
    });

    it('admite un solo borrador abierto por persona', async () => {
      await run((tx) => tx.saveDraft(sampleDraft('b-1')));
      await expect(run((tx) => tx.saveDraft(sampleDraft('b-2')))).rejects.toThrow(
        StoreConflictError,
      );
      await run((tx) => tx.saveDraft(sampleDraft('b-3', 'p-2')));
      await run((tx) => tx.saveDraft({ ...sampleDraft('b-1'), status: 'enviado' }));
      await run((tx) => tx.saveDraft(sampleDraft('b-2')));
    });

    it('lista los borradores del más reciente al más antiguo', async () => {
      const closed = (id: string, now: number): Draft => ({
        ...sampleDraft(id, 'p-1', now),
        status: 'enviado',
      });
      await run((tx) => {
        tx.saveDraft(closed('b-1', 1000));
        tx.saveDraft(closed('b-2', 3000));
        tx.saveDraft(closed('b-3', 2000));
        tx.saveDraft(sampleDraft('b-4', 'p-2'));
      });
      const ids = await run<string[]>((tx) => tx.listDrafts('p-1').map((d) => d.id));
      expect(ids).toEqual(['b-2', 'b-3', 'b-1']);
      expect(await run((tx) => tx.listDrafts().length)).toBe(4);
    });

    it('la clave de idempotencia y el identificador del trabajo son únicos', async () => {
      await run((tx) => tx.saveDraft(sampleDraft('b-1')));
      await run((tx) => tx.insertJob(sampleJob('t-1')));
      const sameKey = sampleJob('t-2', { idempotencyKey: 'clave-t-1' });
      await expect(run((tx) => tx.insertJob(sameKey))).rejects.toThrow(StoreConflictError);
      const sameId = sampleJob('t-1', { idempotencyKey: 'otra' });
      await expect(run((tx) => tx.insertJob(sameId))).rejects.toThrow(StoreConflictError);
      expect(await run((tx) => tx.listJobs().length)).toBe(1);
    });

    it('actualiza un trabajo y lo recupera completo', async () => {
      await run((tx) => {
        tx.saveDraft(sampleDraft('b-1'));
        tx.insertJob(sampleJob('t-1'));
        tx.insertJob(sampleJob('t-2'));
      });
      const running = sampleJob('t-1', {
        status: 'ejecutando',
        leaseToken: 'l',
        leaseUntil: 2000,
        errorCode: 'x',
      });
      await run((tx) => tx.updateJob(running));
      expect(await run((tx) => tx.getJob('t-1'))).toEqual(running);
      const ids = await run<string[]>((tx) => tx.listJobs('p-1').map((j) => j.id));
      expect(ids).toEqual(['t-1', 't-2']);
      expect(await run((tx) => tx.listJobs('p-2'))).toEqual([]);
      await expect(run((tx) => tx.updateJob(sampleJob('t-9')))).rejects.toThrow(StoreConflictError);
    });

    it('devuelve la última autorización y permite consumirla', async () => {
      await run((tx) => {
        tx.saveDraft(sampleDraft('b-1'));
        tx.insertJob(sampleJob('t-1'));
        tx.insertAuthorization(sampleAuthorization('a-1', 1000));
        tx.insertAuthorization(sampleAuthorization('a-2', 2000));
      });
      const latest = await run<Authorization>((tx) => tx.latestAuthorization('t-1')!);
      expect(latest).toEqual(sampleAuthorization('a-2', 2000));
      await run((tx) => tx.updateAuthorization({ ...latest, consumedAt: 2001 }));
      expect(await run((tx) => tx.latestAuthorization('t-1')?.consumedAt)).toBe(2001);
      expect(await run((tx) => tx.deleteAuthorizationsBefore(1500))).toBe(1);
      expect(await run((tx) => tx.latestAuthorization('t-9'))).toBeUndefined();
    });

    it('la época vigente es la última registrada', async () => {
      expect(await run((tx) => tx.currentEpoch())).toBeUndefined();
      await run((tx) => {
        tx.insertEpoch({ id: 'e-2', startedAt: 1, reason: 'arranque' });
        tx.insertEpoch({ id: 'e-1', startedAt: 1, reason: 'red' });
      });
      expect(await run((tx) => tx.currentEpoch())).toEqual({
        id: 'e-1',
        startedAt: 1,
        reason: 'red',
      });
    });

    it('recuerda las solicitudes vistas hasta que vencen', async () => {
      expect(await run((tx) => tx.markSeen('h', 0, 100))).toBe(true);
      expect(await run((tx) => tx.markSeen('h', 99, 200))).toBe(false);
      expect(await run((tx) => tx.deleteExpiredSeen(99))).toBe(0);
      expect(await run((tx) => tx.markSeen('h', 100, 200))).toBe(true);
      expect(await run((tx) => tx.deleteExpiredSeen(200))).toBe(1);
    });

    it('guarda y rota la auditoría', async () => {
      const entry = {
        at: 5,
        event: 'epoca_nueva' as const,
        draftId: null,
        jobId: null,
        code: 'red',
      };
      await run((tx) => {
        tx.audit(entry);
        tx.audit({ ...entry, at: 10 });
      });
      expect(await run((tx) => tx.listAudit())).toEqual([entry, { ...entry, at: 10 }]);
      expect(await run((tx) => tx.deleteAuditBefore(10))).toBe(1);
    });

    it('una transacción que falla no deja nada', async () => {
      await expect(
        run((tx) => {
          tx.saveDraft(sampleDraft('b-1'));
          tx.markSeen('h', 0, 100);
          throw new Error('fallo a mitad');
        }),
      ).rejects.toThrow('fallo a mitad');
      expect(await run((tx) => tx.listDrafts())).toEqual([]);
      expect(await run((tx) => tx.markSeen('h', 0, 100))).toBe(true);
    });

    it('rechaza una transacción asíncrona y no guarda sus cambios', async () => {
      await expect(
        run(async (tx) => {
          tx.saveDraft(sampleDraft('b-1'));
        }),
      ).rejects.toThrow('asíncrona');
      expect(await run((tx) => tx.listDrafts())).toEqual([]);
    });

    it('entrega copias: cambiarlas no cambia lo guardado', async () => {
      await run((tx) => tx.saveDraft(sampleDraft('b-1')));
      const read = await run<Draft>((tx) => tx.getDraft('b-1')!);
      read.fragments[0]!.text = 'alterado';
      expect(await run((tx) => tx.getDraft('b-1')!.fragments[0]!.text)).toContain('texto de b-1');
    });

    it('serializa transacciones concurrentes sin duplicar', async () => {
      await run((tx) => tx.saveDraft(sampleDraft('b-1')));
      const attempts = await Promise.allSettled(
        Array.from({ length: 5 }, (_, i) =>
          run((tx) => tx.insertJob(sampleJob(`t-${i}`, { idempotencyKey: 'misma' }))),
        ),
      );
      expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    });

    it('guarda y recupera una captura con sus elementos y su pregunta', async () => {
      const capture = sampleCapture('c-1');
      await run((tx) => tx.saveCapture(capture));
      expect(await run((tx) => tx.getCapture('c-1'))).toEqual(capture);

      const closed: Capture = { ...capture, status: 'cerrada', items: [], prompt: null };
      await run((tx) => tx.saveCapture(closed));
      expect(await run((tx) => tx.getCapture('c-1'))).toEqual(closed);
      expect(await run((tx) => tx.getCapture('no-existe'))).toBeUndefined();
    });

    it('admite una sola captura abierta por persona', async () => {
      await run((tx) => tx.saveCapture(sampleCapture('c-1')));
      await expect(run((tx) => tx.saveCapture(sampleCapture('c-2')))).rejects.toThrow(
        StoreConflictError,
      );
      await run((tx) => tx.saveCapture(sampleCapture('c-3', 'p-2')));
      await run((tx) => tx.saveCapture({ ...sampleCapture('c-1'), status: 'cerrada' }));
      await run((tx) => tx.saveCapture(sampleCapture('c-2')));
    });

    it('lista las capturas de la más reciente a la más antigua y por persona', async () => {
      await run((tx) => {
        tx.saveCapture({ ...sampleCapture('c-1', 'p-1', 1000), status: 'cerrada' });
        tx.saveCapture({ ...sampleCapture('c-2', 'p-1', 3000), status: 'cerrada' });
        tx.saveCapture({ ...sampleCapture('c-3', 'p-1', 2000), status: 'descartada' });
        tx.saveCapture(sampleCapture('c-4', 'p-2', 5000));
      });
      expect(await run<string[]>((tx) => tx.listCaptures('p-1').map((c) => c.id))).toEqual([
        'c-2',
        'c-3',
        'c-1',
      ]);
      expect(await run((tx) => tx.listCaptures().length)).toBe(4);
    });

    it('borra las capturas cerradas viejas y conserva las abiertas', async () => {
      await run((tx) => {
        tx.saveCapture({ ...sampleCapture('c-1', 'p-1', 1000), status: 'cerrada' });
        tx.saveCapture({ ...sampleCapture('c-2', 'p-1', 9000), status: 'descartada' });
        tx.saveCapture(sampleCapture('c-3', 'p-2', 1000));
      });
      expect(await run((tx) => tx.deleteClosedCapturesBefore(5000))).toBe(1);
      expect(
        await run<string[]>((tx) =>
          tx
            .listCaptures()
            .map((c) => c.id)
            .sort(),
        ),
      ).toEqual(['c-2', 'c-3']);
    });

    it('guarda propuestas con su carga y las recupera idénticas', async () => {
      const proposal = sampleProposal('r-1');
      await run((tx) => tx.insertProposal(proposal));
      expect(await run((tx) => tx.getProposal('r-1'))).toEqual(proposal);
      await expect(run((tx) => tx.insertProposal(proposal))).rejects.toThrow(StoreConflictError);

      const purged = { ...proposal, payload: null, updatedAt: 2000 };
      await run((tx) => tx.updateProposal(purged));
      expect(await run((tx) => tx.getProposal('r-1'))).toEqual(purged);
      await expect(run((tx) => tx.updateProposal(sampleProposal('r-9')))).rejects.toThrow(
        StoreConflictError,
      );
      expect(await run((tx) => tx.getProposal('r-9'))).toBeUndefined();
    });

    it('lista las propuestas en orden de creación y por persona', async () => {
      await run((tx) => {
        tx.insertProposal(sampleProposal('r-2'));
        tx.insertProposal(sampleProposal('r-1'));
        tx.insertProposal(sampleProposal('r-3', 'p-2'));
      });
      expect(await run<string[]>((tx) => tx.listProposals('p-1').map((p) => p.id))).toEqual([
        'r-2',
        'r-1',
      ]);
      expect(await run((tx) => tx.listProposals().length)).toBe(3);
    });

    it('una aprobación se guarda, se consume una sola vez y se borra con el tiempo', async () => {
      await run((tx) => tx.insertProposal(sampleProposal('r-1')));
      const approval = sampleApproval('v-1', 'r-1');
      await run((tx) => tx.insertApproval(approval));
      expect(await run((tx) => tx.getApproval('v-1'))).toEqual(approval);
      await expect(run((tx) => tx.insertApproval(approval))).rejects.toThrow(StoreConflictError);
      await expect(
        run((tx) => tx.insertApproval(sampleApproval('v-2', 'r-inexistente'))),
      ).rejects.toThrow(StoreConflictError);

      await run((tx) => tx.updateApproval({ ...approval, consumedAt: 1500 }));
      expect(await run((tx) => tx.getApproval('v-1')?.consumedAt)).toBe(1500);
      await expect(run((tx) => tx.updateApproval(sampleApproval('v-9', 'r-1')))).rejects.toThrow(
        StoreConflictError,
      );
      expect(await run((tx) => tx.listApprovals('r-1').length)).toBe(1);
      expect(await run((tx) => tx.listApprovals('otra').length)).toBe(0);
      expect(await run((tx) => tx.deleteApprovalsBefore(1000))).toBe(0);
      expect(await run((tx) => tx.deleteApprovalsBefore(1001))).toBe(1);
      expect(await run((tx) => tx.listApprovals().length)).toBe(0);
    });

    it('guarda acciones, las actualiza y las lista en orden de creación', async () => {
      await run((tx) => {
        tx.insertProposal(sampleProposal('r-1'));
        tx.insertProposal(sampleProposal('r-2'));
        tx.insertProposal(sampleProposal('r-3', 'p-2'));
      });
      const first = sampleAction('x-2', 'r-1');
      await run((tx) => {
        tx.insertAction(first);
        tx.insertAction(sampleAction('x-1', 'r-2'));
        tx.insertAction(sampleAction('x-3', 'r-3', 'p-2'));
      });
      expect(await run((tx) => tx.getAction('x-2'))).toEqual(first);
      expect(await run((tx) => tx.getActionByProposal('r-2')?.id)).toBe('x-1');
      expect(await run((tx) => tx.getActionByProposal('r-9'))).toBeUndefined();
      expect(await run<string[]>((tx) => tx.listActions('p-1').map((a) => a.id))).toEqual([
        'x-2',
        'x-1',
      ]);
      expect(await run((tx) => tx.listActions().length)).toBe(3);

      const next: Action = {
        ...first,
        approvalId: 'v-nuevo',
        status: 'incierta',
        attempts: 2,
        epoch: 'e-1',
        errorCode: 'tiempo_agotado',
        retryAt: 5000,
        updatedAt: 2000,
      };
      await run((tx) => tx.updateAction(next));
      expect(await run((tx) => tx.getAction('x-2'))).toEqual(next);
      await expect(run((tx) => tx.updateAction(sampleAction('x-9', 'r-1')))).rejects.toThrow(
        StoreConflictError,
      );
    });

    it('una propuesta y un identificador de evento solo tienen una acción', async () => {
      await run((tx) => {
        tx.insertProposal(sampleProposal('r-1'));
        tx.insertProposal(sampleProposal('r-2'));
        tx.insertAction(sampleAction('x-1', 'r-1'));
      });
      await expect(run((tx) => tx.insertAction(sampleAction('x-1', 'r-2')))).rejects.toThrow(
        StoreConflictError,
      );
      await expect(run((tx) => tx.insertAction(sampleAction('x-2', 'r-1')))).rejects.toThrow(
        StoreConflictError,
      );
      const sameEvent = {
        ...sampleAction('x-3', 'r-2'),
        eventId: sampleAction('x', 'r-1').eventId,
      };
      await expect(run((tx) => tx.insertAction(sameEvent))).rejects.toThrow(StoreConflictError);
      await expect(run((tx) => tx.insertAction(sampleAction('x-4', 'r-9')))).rejects.toThrow(
        StoreConflictError,
      );
      expect(await run((tx) => tx.listActions().length)).toBe(1);
    });

    it('la purga de aprobaciones no toca las acciones', async () => {
      await run((tx) => {
        tx.insertProposal(sampleProposal('r-1'));
        tx.insertApproval(sampleApproval('v-r-1', 'r-1'));
        tx.insertAction(sampleAction('x-1', 'r-1'));
      });
      expect(await run((tx) => tx.deleteApprovalsBefore(10 ** 9))).toBe(1);
      expect(await run((tx) => tx.getAction('x-1')?.approvalId)).toBe('v-r-1');
    });

    it('guarda identidades, las busca por huella y las actualiza', async () => {
      const first = sampleIdentity('i-1', 'huella-a');
      await run((tx) => {
        tx.insertIdentity(first);
        tx.insertIdentity({
          ...sampleIdentity('i-2', 'huella-b'),
          personHash: 'persona',
          personSeen: true,
        });
      });
      expect(await run((tx) => tx.getIdentity('huella-a'))).toEqual(first);
      expect(await run((tx) => tx.getIdentity('otra'))).toBeUndefined();
      expect(await run<string[]>((tx) => tx.listIdentities().map((i) => i.id))).toEqual([
        'i-1',
        'i-2',
      ]);

      const revoked = { ...first, revokedAt: 5000, personSeen: true, personHash: 'p' };
      await run((tx) => tx.updateIdentity(revoked));
      expect(await run((tx) => tx.getIdentity('huella-a'))).toEqual(revoked);
      await expect(run((tx) => tx.updateIdentity(sampleIdentity('i-9')))).rejects.toThrow(
        StoreConflictError,
      );
    });

    it('guarda ventanas de emparejamiento y devuelve la más reciente', async () => {
      expect(await run((tx) => tx.getPairingWindow())).toBeUndefined();
      await run((tx) => {
        tx.insertPairingWindow(sampleWindow('w-1'));
        tx.insertPairingWindow(sampleWindow('w-2'));
      });
      expect(await run((tx) => tx.getPairingWindow()?.id)).toBe('w-2');
      const used = { ...sampleWindow('w-2'), failedAttempts: 3, consumedAt: 4000 };
      await run((tx) => tx.updatePairingWindow(used));
      expect(await run((tx) => tx.getPairingWindow())).toEqual(used);
      await expect(run((tx) => tx.insertPairingWindow(sampleWindow('w-1')))).rejects.toThrow(
        StoreConflictError,
      );
      await expect(run((tx) => tx.updatePairingWindow(sampleWindow('w-9')))).rejects.toThrow(
        StoreConflictError,
      );
    });

    it('una huella de identidad no se repite', async () => {
      await run((tx) => tx.insertIdentity(sampleIdentity('i-1', 'huella')));
      await expect(run((tx) => tx.insertIdentity(sampleIdentity('i-2', 'huella')))).rejects.toThrow(
        StoreConflictError,
      );
      await expect(run((tx) => tx.insertIdentity(sampleIdentity('i-1', 'otra')))).rejects.toThrow(
        StoreConflictError,
      );
      expect(await run((tx) => tx.listIdentities().length)).toBe(1);
    });

    it('la auditoría guarda el identificador de una propuesta solo cuando lo hay', async () => {
      const plain = {
        at: 1,
        event: 'epoca_nueva',
        draftId: null,
        jobId: null,
        code: 'arranque',
      } as const;
      const proposal = {
        ...plain,
        event: 'propuesta_aprobada',
        code: null,
        proposalId: 'r-1',
      } as const;
      await run((tx) => {
        tx.audit(plain);
        tx.audit(proposal);
      });
      expect(await run((tx) => tx.listAudit())).toEqual([plain, proposal]);
    });

    it('tras cerrar no admite operaciones', async () => {
      await store.close();
      await expect(run((tx) => tx.listDrafts())).rejects.toThrow();
      store = await open();
    });
  });
}
