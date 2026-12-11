/**
 * Mientras esté pendiente aclarar el proveedor, «listo, procesa» no envía nada: hace falta volver a
 * elegir de forma explícita y confirmar después.
 */
import { describe, expect, it } from 'vitest';

import { replies } from '../src/draft/replies.js';
import { REAL_PROVIDERS, type ProviderOption } from '../src/provider/catalog.js';
import { FAKE_OPTION, harness, PROVIDER_NAME } from './harness.js';

const CLAUDE: ProviderOption = { ...REAL_PROVIDERS[0]!, profiles: ['personal'] };

async function started(enabled: ProviderOption[] = [FAKE_OPTION]) {
  const h = await harness();
  h.state.enabled = enabled;
  await h.dialogue('organizar la mudanza', 'es el viernes', 'con ia simulada');
  return h;
}

describe('con la aclaración del proveedor pendiente no se envía nada', () => {
  it('«con IA simulada» → «con Claude» deshabilitado → dos «listo, procesa»: cero trabajos', async () => {
    const h = await started();
    expect(await h.say('con claude')).toBe(replies.providerDisabled('Claude', [PROVIDER_NAME]));
    expect((await h.drafts())[0]!.prompt?.kind).toBe('elegir_proveedor');

    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.jobs()).toEqual([]);
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);

    // Solo una elección explícita y una confirmación posterior envían, una vez.
    expect(await h.say('con ia simulada')).toBe(replies.providerSet(PROVIDER_NAME, 'demo'));
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(replies.received(PROVIDER_NAME));
    expect(await h.dispatch()).toBe(1);
    expect(h.sent).toHaveLength(1);
  });

  it('una mención ambigua deja el envío bloqueado hasta elegir', async () => {
    const h = await started([FAKE_OPTION, CLAUDE]);
    const reply = await h.say('compara las respuestas de claude con ia simulada');
    expect(reply).toBe(
      replies.providerAmbiguous(['Claude', PROVIDER_NAME], ['IA simulada', 'Claude']),
    );
    expect((await h.drafts())[0]!.prompt?.kind).toBe('elegir_proveedor');
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider(['IA simulada', 'Claude']));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider(['IA simulada', 'Claude']));
    expect(await h.jobs()).toEqual([]);
    expect(await h.dispatch()).toBe(0);

    expect(await h.say('con claude')).toBe(replies.providerSet('Claude', 'personal'));
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(replies.received('Claude'));
    await h.dispatch();
    expect(h.sent.map((r) => r.provider.id)).toEqual(['anthropic']);
  });

  it('un fragmento dictado mientras espera la elección no desbloquea el envío', async () => {
    const h = await started();
    await h.say('con claude');
    // El fragmento nuevo vuelve a preguntar «¿algo más?», pero la elección sigue sin aclararse.
    expect(await h.say('y son tres cajas')).toBe(replies.noted);
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.jobs()).toEqual([]);
    expect(await h.dispatch()).toBe(0);

    await h.say('con ia simulada');
    expect(await h.say('listo, procesa')).toBe(replies.received(PROVIDER_NAME));
    await h.dispatch();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.content).toContain('tres cajas');
  });

  it('un fragmento que contradice la elección tampoco envía hasta aclararla', async () => {
    const h = await started([FAKE_OPTION, CLAUDE]);
    await h.say('haz un plan con claude');
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider(['IA simulada', 'Claude']));
    expect(await h.jobs()).toEqual([]);
  });

  it('la aclaración pendiente sobrevive a una pregunta vencida o a otra sesión', async () => {
    const h = await started();
    await h.say('con claude');
    await h.wait(5 * 60_000 + 1_000);
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    await h.open();
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.jobs()).toEqual([]);
  });
});

describe('un pedido que espera confirmación con la aclaración pendiente', () => {
  const READING = '1. organizar la mudanza 2. es el viernes';

  /** Autorizado, cortado por una suspensión y con la sesión nueva abierta: espera confirmación. */
  async function waiting() {
    const h = await started([FAKE_OPTION, CLAUDE]);
    h.state.enabled = [FAKE_OPTION];
    await h.say('listo, procesa');
    const [job] = await h.jobs();
    await h.jump(31_000);
    await h.open();
    expect((await h.statuses())[0]).toBe('requiere_confirmacion');
    return { h, job: job! };
  }

  it('«con Claude» deshabilitado → dos «listo, procesa»: cero envíos hasta elegir de nuevo', async () => {
    const { h, job } = await waiting();
    expect(await h.say('con claude')).toBe(replies.providerDisabled('Claude', [PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);
    expect(await h.jobs()).toMatchObject([
      { id: job.id, status: 'requiere_confirmacion', errorCode: 'proveedor_sin_aclarar' },
    ]);

    // Elegir de nuevo la IA simulada solo lee; el «listo, procesa» posterior envía, una vez, con el
    // mismo trabajo y la misma clave.
    expect(await h.say('con ia simulada')).toBe(
      replies.confirmPending(PROVIDER_NAME, 'demo', READING),
    );
    expect(await h.dispatch()).toBe(0);
    expect(await h.say('listo, procesa')).toBe(replies.received(PROVIDER_NAME));
    expect(await h.dispatch()).toBe(1);
    await h.say('listo, procesa');
    expect(await h.dispatch()).toBe(0);

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ jobId: job.id, idempotencyKey: job.idempotencyKey });
    expect(await h.jobs()).toHaveLength(1);
  });

  it('«continúa» no quita el bloqueo mientras la elección siga pendiente', async () => {
    const { h, job } = await waiting();
    await h.say('con claude');
    expect(await h.say('continúa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('¿qué entendiste?')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('continúa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);
    expect((await h.jobs())[0]).toMatchObject({ id: job.id, errorCode: 'proveedor_sin_aclarar' });
  });

  it('el bloqueo sobrevive a una sesión nueva, a otra época y a una pregunta vencida', async () => {
    const { h } = await waiting();
    await h.say('con claude');
    await h.wait(5 * 60_000 + 1_000);
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    await h.restart();
    const greeting = await h.open();
    expect(greeting).toContain('espera que aclares');
    expect(greeting).toContain(PROVIDER_NAME);
    expect(await h.say('¿cómo va mi pedido?')).toContain('espera que aclares');
    expect(await h.say('continúa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);
  });

  it('«reintenta» tampoco esquiva la aclaración', async () => {
    const { h, job } = await waiting();
    await h.say('con claude');
    expect(await h.say('reintenta')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.dispatch()).toBe(0);
    expect(await h.jobs()).toMatchObject([{ id: job.id, status: 'requiere_confirmacion' }]);
  });

  it('elegir otra IA habilitada cancela el pedido viejo y pide su propia confirmación', async () => {
    const { h } = await waiting();
    h.state.enabled = [FAKE_OPTION, CLAUDE];
    await h.say('con gemini');
    expect(await h.say('con claude')).toBe(
      `${replies.pendingReplaced} ${replies.providerSet('Claude', 'personal')}`,
    );
    expect((await h.statuses())[0]).toBe('cancelado');
    expect(await h.dispatch()).toBe(0);
    await h.say('listo, procesa');
    await h.dispatch();
    expect(h.sent.map((r) => r.provider.id)).toEqual(['anthropic']);
  });
});
