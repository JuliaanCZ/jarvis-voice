import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { harness, type Harness } from './harness.js';

const spoken = fc.constantFrom(
  'un fragmento',
  'otro fragmento',
  'borra lo último',
  'corrige lo último',
  '¿qué entendiste?',
  'continúa',
  'cancela',
  'sí',
  'descarta el borrador',
  'sí, descártalo',
  'reintenta',
);
const action = fc.oneof(
  { weight: 5, arbitrary: spoken.map((text) => ({ do: 'say' as const, text })) },
  { weight: 5, arbitrary: fc.constant({ do: 'say' as const, text: 'listo, procesa' }) },
  { weight: 3, arbitrary: fc.constant({ do: 'dispatch' as const }) },
  {
    weight: 3,
    arbitrary: fc
      .constantFrom('silence', 'open', 'restart', 'jump', 'wait', 'late', 'repeat', 'fail')
      .map((kind) => ({ do: kind })),
  },
);

async function play(h: Harness, steps: Array<{ do: string; text?: string }>) {
  let last = h.entry({ texto: 'un fragmento' });
  const epochsSeen = new Map<string, string>();
  const spy = () =>
    h.runtime.despachar({
      ejecutar: async (request) => {
        const epoch = await h.store.transaction((tx) => tx.currentEpoch()!.id);
        const authorized = await h.store.transaction((tx) =>
          tx.latestAuthorization(request.jobId)!,
        );
        // Nada sale con una autorización de otra época o sin consumir.
        expect(authorized.epoch).toBe(epoch);
        expect(authorized.consumedAt).not.toBeNull();
        epochsSeen.set(request.jobId, epoch);
        h.sent.push(request);
        return h.state.result;
      },
    });

  for (const step of steps) {
    switch (step.do) {
      case 'say':
        last = h.entry({ texto: step.text });
        await h.turno(last);
        break;
      case 'dispatch':
        await spy();
        break;
      case 'silence':
        await h.silence();
        break;
      case 'open':
        await h.open();
        break;
      case 'restart':
        await h.restart();
        break;
      case 'jump':
        await h.jump(31_000);
        break;
      case 'wait':
        await h.wait(6 * 60_000);
        break;
      case 'late':
        await h.turno(h.entry({ texto: 'listo, procesa', hora: h.clock.now() - 7_000 }));
        break;
      case 'repeat':
        await h.turno(last);
        break;
      default:
        h.state.result = h.state.result === 'hecho' ? 'fallido' : 'hecho';
    }

    const jobs = await h.jobs();
    const slots = jobs.map((j) => `${j.draftId}/${j.draftVersion}/${j.attempt}`);
    expect(new Set(slots).size).toBe(slots.length);
    expect((await h.drafts()).filter((d) => d.status === 'abierto').length).toBeLessThanOrEqual(1);
    expect((await h.drafts()).filter((d) => d.prompt !== null).length).toBeLessThanOrEqual(1);
    const keys = h.sent.map((r) => r.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  }
}

describe('propiedades del diálogo', () => {
  it('en cualquier secuencia: un trabajo por borrador, versión e intento, y un envío', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(action, { minLength: 5, maxLength: 40 }), async (steps) => {
        await play(await harness(), [{ do: 'say', text: 'un fragmento' }, ...steps]);
      }),
      { numRuns: 200 },
    );
  });
});
