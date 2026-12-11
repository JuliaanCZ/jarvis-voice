import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { REAL_PROVIDERS, type ProviderOption } from '../src/provider/catalog.js';
import { FAKE_OPTION, harness, type Harness } from './harness.js';

const CLAUDE: ProviderOption = { ...REAL_PROVIDERS[0]!, profiles: ['personal'] };
const BOTH = [FAKE_OPTION, CLAUDE];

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
  // La elección del proveedor: habilitado, deshabilitado a veces y una mención dentro del dictado.
  'con ia simulada',
  'con claude',
  'con gemini',
  'haz un plan con claude',
  'claudia llega el viernes',
  '¿cómo va mi pedido?',
);
const action = fc.oneof(
  { weight: 5, arbitrary: spoken.map((text) => ({ do: 'say' as const, text })) },
  { weight: 5, arbitrary: fc.constant({ do: 'say' as const, text: 'listo, procesa' }) },
  { weight: 3, arbitrary: fc.constant({ do: 'dispatch' as const }) },
  {
    weight: 3,
    arbitrary: fc
      .constantFrom(
        'silence',
        'open',
        'restart',
        'jump',
        'wait',
        'late',
        'repeat',
        'fail',
        'toggle',
      )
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
        // Nunca a una vía deshabilitada ni distinta de la del trabajo autorizado.
        const job = (await h.jobs()).find((candidate) => candidate.id === request.jobId)!;
        expect(request.provider).toEqual(job.provider);
        expect(h.state.enabled.some((o) => o.id === request.provider.id)).toBe(true);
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
      case 'toggle':
        // Una vía se deshabilita o se vuelve a habilitar entre dos frases.
        h.state.enabled = h.state.enabled.length === BOTH.length ? [FAKE_OPTION] : BOTH;
        break;
      default:
        h.state.result = h.state.result === 'hecho' ? 'fallido' : 'hecho';
    }

    const jobs = await h.jobs();
    const slots = jobs.map((j) => `${j.draftId}/${j.draftVersion}/${j.attempt}`);
    expect(new Set(slots).size).toBe(slots.length);
    expect((await h.drafts()).filter((d) => d.status === 'abierto').length).toBeLessThanOrEqual(1);
    expect((await h.drafts()).filter((d) => d.prompt !== null).length).toBeLessThanOrEqual(1);
    // Ningún trabajo existe sin una elección explícita del borrador del que sale.
    for (const job of jobs.filter((candidate) => candidate.status !== 'cancelado')) {
      const draft = (await h.drafts()).find((d) => d.id === job.draftId)!;
      expect(draft.provider).toEqual(job.provider);
    }
    const keys = h.sent.map((r) => r.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  }
}

describe('propiedades del diálogo', () => {
  it('en cualquier secuencia: un trabajo por borrador, versión e intento, y un envío', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(action, { minLength: 5, maxLength: 40 }), async (steps) => {
        const h = await harness();
        h.state.enabled = BOTH;
        await play(h, [{ do: 'say', text: 'un fragmento' }, ...steps]);
      }),
      { numRuns: 200 },
    );
  });
});
