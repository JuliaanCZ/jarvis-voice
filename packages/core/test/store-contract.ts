/** Batería de contrato: todo almacenamiento debe pasarla. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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

    it('tras cerrar no admite operaciones', async () => {
      await store.close();
      await expect(run((tx) => tx.listDrafts())).rejects.toThrow();
      store = await open();
    });
  });
}
