/** Purga por plazos, comprobada contra cada almacenamiento. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { discard, markSent, type Draft } from '../src/draft/draft.js';
import type { JobStatus } from '../src/draft/job.js';
import type { Store } from '../src/store/port.js';
import { purge } from '../src/store/purge.js';
import {
  sampleApproval,
  sampleCapture,
  sampleDraft,
  sampleJob,
  sampleProposal,
} from './store-contract.js';

const HOUR = 3_600_000;
const START = 1_000_000;

export function describePurgeContract(name: string, open: () => Promise<Store>): void {
  describe(`purga: ${name}`, () => {
    let store: Store;
    beforeEach(async () => {
      store = await open();
      await store.transaction((tx) => void tx.ensurePrincipal('hash-1', 'p-1', 1));
    });
    afterEach(async () => {
      await store.close();
    });

    const save = (draft: Draft, status?: JobStatus) =>
      store.transaction((tx) => {
        tx.saveDraft(draft);
        if (status) {
          tx.insertJob(
            sampleJob('t-1', { draftId: draft.id, status, createdAt: START, updatedAt: START }),
          );
        }
      });
    const purgeAt = (hours: number) => store.transaction((tx) => purge(tx, START + hours * HOUR));
    const read = () => store.transaction((tx) => tx.getDraft('b-1')!);
    const draft = () => sampleDraft('b-1', 'p-1', START);

    it('un borrador abierto se purga tras 72 h sin actividad', async () => {
      await save(draft());
      expect(await purgeAt(71.99)).toBe(0);
      expect((await read()).fragments).toHaveLength(1);
      expect(await purgeAt(72)).toBe(1);
      expect(await read()).toMatchObject({ status: 'vencido', fragments: [] });
      expect(await purgeAt(100)).toBe(0);
    });

    it('un borrador descartado se conserva 24 h', async () => {
      await save(discard(draft(), START));
      expect(await purgeAt(23)).toBe(0);
      expect(await purgeAt(24)).toBe(1);
    });

    it.each<JobStatus>(['hecho', 'fallido', 'interrumpido', 'cancelado'])(
      'el contenido enviado se borra 24 h después de un trabajo %s',
      async (status) => {
        await save(markSent(draft(), START), status);
        expect(await purgeAt(23)).toBe(0);
        expect(await purgeAt(24)).toBe(1);
        expect(await read()).toMatchObject({ status: 'enviado', fragments: [] });
        expect(await store.transaction((tx) => tx.getJob('t-1')?.status)).toBe(status);
      },
    );

    it.each<JobStatus>(['en_cola', 'ejecutando'])(
      'un trabajo %s conserva su contenido',
      async (status) => {
        await save(markSent(draft(), START), status);
        expect(await purgeAt(500)).toBe(0);
      },
    );

    it('un pedido por confirmar dura 72 h y después queda cancelado', async () => {
      await save(markSent(draft(), START), 'requiere_confirmacion');
      expect(await purgeAt(71)).toBe(0);
      expect(await purgeAt(72)).toBe(1);
      expect(await store.transaction((tx) => tx.getJob('t-1')?.status)).toBe('cancelado');
    });

    it('rota la auditoría a los 90 días y olvida las solicitudes vencidas', async () => {
      await store.transaction((tx) => {
        tx.audit({ at: START, event: 'purga', draftId: null, jobId: null, code: null });
        tx.markSeen('h', START, START + 600_000);
      });
      await purgeAt(90 * 24 - 1);
      expect(await store.transaction((tx) => tx.listAudit())).toHaveLength(1);
      await purgeAt(90 * 24 + 1);
      expect(await store.transaction((tx) => tx.listAudit())).toHaveLength(0);
      expect(await store.transaction((tx) => tx.markSeen('h', START, START + 1))).toBe(true);
    });

    describe('capturas, propuestas y aprobaciones', () => {
      const DAY = 24 * HOUR;
      const capture = () => ({ ...sampleCapture('c-1', 'p-1', START) });

      it('una captura abierta se purga tras 72 h sin actividad y pierde sus elementos', async () => {
        await store.transaction((tx) => tx.saveCapture(capture()));
        expect(await purgeAt(71.99)).toBe(0);
        expect(await store.transaction((tx) => tx.getCapture('c-1')!.items.length)).toBe(1);
        expect(await purgeAt(72)).toBe(1);
        expect(await store.transaction((tx) => tx.getCapture('c-1'))).toMatchObject({
          status: 'vencida',
          items: [],
          prompt: null,
        });
        expect(await purgeAt(73)).toBe(0);
      });

      it('una captura cerrada deja de existir un día después', async () => {
        await store.transaction((tx) =>
          tx.saveCapture({ ...capture(), status: 'cerrada', items: [] }),
        );
        await purgeAt(23);
        expect(await store.transaction((tx) => tx.getCapture('c-1'))).toBeDefined();
        await purgeAt(24);
        expect(await store.transaction((tx) => tx.getCapture('c-1'))).toBeUndefined();
      });

      it('la propuesta pierde su contenido a los 30 días y conserva su hash; la aprobación se borra', async () => {
        await store.transaction((tx) => {
          tx.insertProposal(sampleProposal('r-1', 'p-1', START));
          tx.insertApproval({ ...sampleApproval('v-1', 'r-1'), authorizedAt: START });
        });
        await store.transaction((tx) => purge(tx, START + 30 * DAY - 1));
        expect(await store.transaction((tx) => tx.getProposal('r-1')?.payload)).not.toBeNull();
        expect(await store.transaction((tx) => tx.listApprovals().length)).toBe(1);

        await store.transaction((tx) => purge(tx, START + 30 * DAY));
        const proposal = await store.transaction((tx) => tx.getProposal('r-1'));
        expect(proposal).toMatchObject({ payload: null, payloadHash: 'hash-r-1' });
        expect(await store.transaction((tx) => tx.listApprovals().length)).toBe(0);
      });
    });
  });
}
