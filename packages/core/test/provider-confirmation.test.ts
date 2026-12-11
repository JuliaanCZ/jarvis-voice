/**
 * Confirmación y destino (PR-6, bloque 2): después de elegir, Jarvis dice proveedor y perfil y vuelve
 * a preguntar «¿algo más?». Solo un «listo, procesa» posterior autoriza, y solo para esa versión,
 * proveedor, perfil, sesión y época. `h.sent` es el espía del ejecutor.
 */
import { describe, expect, it } from 'vitest';

import { replies } from '../src/draft/replies.js';
import { REAL_PROVIDERS, type ProviderInfo, type ProviderOption } from '../src/provider/catalog.js';
import { PROVIDER_DISABLED } from '../src/runtime/runtime.js';
import { harness, type Harness } from './harness.js';

const [anthropic, openai, google] = REAL_PROVIDERS as [ProviderInfo, ProviderInfo, ProviderInfo];
const CLAUDE: ProviderOption = { ...anthropic, profiles: ['personal'] };
const CHATGPT: ProviderOption = { ...openai, profiles: ['personal', 'cuenta2'] };
const GEMINI: ProviderOption = { ...google, profiles: ['personal'] };

async function ready(enabled: ProviderOption[] = [CLAUDE, GEMINI]) {
  const h = await harness();
  h.state.enabled = enabled;
  return h;
}

const lastDraft = async (h: Harness) => (await h.drafts())[0]!;

describe('después de elegir', () => {
  it('dice el proveedor y el perfil y vuelve a preguntar «¿algo más?»', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'es el viernes');
    const reply = await h.say('con claude');
    expect(reply).toBe(replies.providerSet('Claude', 'personal'));
    expect(reply).toContain('Claude, cuenta «personal»');
    expect(reply).toContain('¿Hay algo más que quieras agregar?');
    expect(h.sent).toEqual([]);
    expect(await h.jobs()).toEqual([]);
    expect((await lastDraft(h)).prompt).toMatchObject({ kind: 'algo_mas' });
  });

  it('elegir no autoriza: solo un «listo, procesa» posterior envía, una vez', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'listo, procesa');
    expect(await h.say('con claude')).toBe(replies.providerSet('Claude', 'personal'));
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(replies.received('Claude'));
    expect(await h.say('listo, procesa')).toBe(replies.alreadyInProgress);
    expect(await h.dispatch()).toBe(1);
    expect(h.sent).toHaveLength(1);
  });

  it('«sí», «listo» y una frase de control dentro de un dictado no la sustituyen', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'con claude');
    for (const text of ['sí', 'listo', 'anota que dice listo, procesa en la caja']) {
      await h.say(text);
    }
    expect(await h.jobs()).toEqual([]);
    expect(await h.dispatch()).toBe(0);
  });
});

describe('la autorización queda ligada a lo elegido', () => {
  it('a la versión: un fragmento nuevo vuelve a preguntar y una versión distinta no vale', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'con claude', 'y son tres cajas');
    // El fragmento nuevo hizo su propia pregunta: la confirmación vale para esa versión.
    expect((await lastDraft(h)).prompt).toMatchObject({ kind: 'algo_mas', version: 3 });
    // Un cambio de contenido que no pasó por la voz deja la pregunta atrás.
    const draft = await lastDraft(h);
    await h.store.transaction((tx) => tx.saveDraft({ ...draft, version: draft.version + 1 }));
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(replies.received('Claude'));
    expect((await h.jobs())[0]!.draftVersion).toBe(4);
  });

  it('al proveedor y al perfil: una pregunta hecha para otra elección no vale', async () => {
    const h = await ready([CHATGPT]);
    await h.dialogue('organizar la mudanza', 'con chatgpt');
    // Otro perfil de la misma vía, sin pasar por la voz: la pregunta ya no corresponde.
    const draft = await lastDraft(h);
    await h.store.transaction((tx) =>
      tx.saveDraft({ ...draft, provider: { id: 'openai', profile: 'cuenta2' } }),
    );
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(replies.received('ChatGPT'));
    expect((await h.jobs())[0]!.provider).toEqual({ id: 'openai', profile: 'cuenta2' });

    const other = await ready([CLAUDE, GEMINI]);
    await other.dialogue('organizar la mudanza', 'con claude');
    const claude = await lastDraft(other);
    await other.store.transaction((tx) =>
      tx.saveDraft({ ...claude, provider: { id: 'google', profile: 'personal' } }),
    );
    expect(await other.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await other.jobs()).toEqual([]);
  });

  it('a la sesión: otra sesión no hereda la pregunta', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'con claude');
    await h.open();
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await h.jobs()).toEqual([]);
  });

  it('a la época: tras un reinicio hace falta preguntar y confirmar de nuevo', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'con claude');
    await h.restart();
    await h.open();
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(replies.received('Claude'));
  });

  it('un cambio de elección invalida lo que se había preguntado', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'con claude');
    expect((await lastDraft(h)).prompt).not.toBeNull();
    await h.say('con gemini');
    const draft = await lastDraft(h);
    expect(draft.provider).toEqual({ id: 'google', profile: 'personal' });
    expect(draft.prompt?.providerKey).toContain('google');
    await h.say('listo, procesa');
    await h.dispatch();
    expect(h.sent.map((r) => r.provider.id)).toEqual(['google']);
  });

  it('cambiar de proveedor en un pedido que espera confirmación cancela ese pedido', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'con claude', 'listo, procesa');
    await h.restart();
    await h.open();
    const [waiting] = await h.jobs();
    expect(waiting!.status).toBe('requiere_confirmacion');

    const reply = await h.say('con gemini');
    expect(reply).toBe(`${replies.pendingReplaced} ${replies.providerSet('Gemini', 'personal')}`);
    expect((await h.jobs()).map((j) => j.status)).toEqual(['cancelado']);
    expect(await h.dispatch()).toBe(0);
    await h.say('listo, procesa');
    await h.dispatch();
    const jobs = await h.jobs();
    expect(jobs.map((j) => [j.provider.id, j.status])).toEqual([
      ['anthropic', 'cancelado'],
      ['google', 'hecho'],
    ]);
    expect(h.sent.map((r) => r.provider.id)).toEqual(['google']);
  });

  it('un pedido ya enviado no cambia de proveedor', async () => {
    const h = await ready();
    await h.dialogue('organizar la mudanza', 'con claude', 'listo, procesa');
    // El pedido ya salió: no hay un borrador que cambiar, y el trabajo sigue siendo de Claude.
    expect(await h.say('con gemini')).toBe(replies.noDraftForProvider);
    expect((await h.jobs()).map((j) => j.provider.id)).toEqual(['anthropic']);
    expect(await h.drafts()).toHaveLength(1);
  });
});

describe('un proveedor que se deshabilita antes de ejecutar', () => {
  it('deja el pedido detenido con su motivo y no llega a ningún ejecutor', async () => {
    const h = await ready([CLAUDE, GEMINI]);
    await h.dialogue('organizar la mudanza', 'con claude', 'listo, procesa');
    expect((await h.statuses())[0]).toBe('en_cola');
    // Claude se deshabilita; Gemini sigue habilitado, pero nunca recibe el pedido de Claude.
    h.state.enabled = [GEMINI];
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);
    expect(await h.jobs()).toMatchObject([
      {
        status: 'requiere_confirmacion',
        errorCode: PROVIDER_DISABLED,
        provider: { id: 'anthropic' },
      },
    ]);
    expect((await h.audit()).some((e) => e.code === PROVIDER_DISABLED)).toBe(true);
  });

  it('se detiene también sin despachar: el reloj de mantenimiento lo nota', async () => {
    const h = await ready([CLAUDE]);
    await h.dialogue('organizar la mudanza', 'con claude', 'listo, procesa');
    h.state.enabled = [];
    await h.runtime.tick();
    expect(await h.jobs()).toMatchObject([
      { status: 'requiere_confirmacion', errorCode: PROVIDER_DISABLED },
    ]);
  });

  it('al abrir la sesión lo dice, y al retomarlo no ofrece enviarlo ni lo cambia', async () => {
    const h = await ready([CLAUDE, GEMINI]);
    await h.dialogue('organizar la mudanza', 'con claude', 'listo, procesa');
    h.state.enabled = [GEMINI];
    await h.dispatch();
    const greeting = await h.open();
    expect(greeting).toContain('quedó detenido');
    expect(greeting).toContain('Claude ya no está habilitado');
    expect(await h.say('continúa')).toBe(replies.providerGone('Claude'));
    expect(await h.say('listo, procesa')).toBe(replies.providerGone('Claude'));
    expect(h.sent).toEqual([]);
    expect(await h.dispatch()).toBe(0);
  });

  it('si se vuelve a habilitar, se confirma de nuevo y sale una vez con la misma clave', async () => {
    const h = await ready([CLAUDE]);
    await h.dialogue('organizar la mudanza', 'con claude', 'listo, procesa');
    const [before] = await h.jobs();
    h.state.enabled = [];
    await h.dispatch();
    h.state.enabled = [CLAUDE];
    await h.open();
    expect(await h.say('continúa')).toContain('Pedido pendiente para Claude');
    expect(await h.dispatch()).toBe(0);
    expect(await h.say('listo, procesa')).toBe(replies.received('Claude'));
    expect(await h.dispatch()).toBe(1);
    const jobs = await h.jobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe(before!.id);
    expect(jobs[0]!.idempotencyKey).toBe(before!.idempotencyKey);
    expect(h.sent.map((r) => r.idempotencyKey)).toEqual([before!.idempotencyKey]);
  });

  it('un perfil que ya no está en la lista también detiene el pedido', async () => {
    const h = await ready([CHATGPT]);
    await h.dialogue('organizar la mudanza', 'con chatgpt', 'listo, procesa');
    h.state.enabled = [{ ...CHATGPT, profiles: ['cuenta2'] }];
    expect(await h.dispatch()).toBe(0);
    expect((await h.jobs())[0]).toMatchObject({ errorCode: PROVIDER_DISABLED });
  });
});

describe('perfil e identificadores al recuperar o reintentar', () => {
  /** Un pedido de ChatGPT con la cuenta secundaria, aunque la primera de la lista sea otra. */
  async function secondary() {
    const h = await ready([CHATGPT]);
    await h.dialogue('organizar la mudanza', 'con chatgpt');
    const draft = await lastDraft(h);
    await h.store.transaction((tx) =>
      tx.saveDraft({ ...draft, provider: { id: 'openai', profile: 'cuenta2' } }),
    );
    await h.say('¿qué entendiste?');
    return h;
  }

  it('reintentar conserva el perfil', async () => {
    const h = await secondary();
    h.state.result = 'fallido';
    await h.say('listo, procesa');
    await h.dispatch();
    h.state.result = 'hecho';
    expect(await h.say('reintenta')).toContain('cuenta «cuenta2»');
    await h.say('listo, procesa');
    await h.dispatch();
    expect(h.sent.map((r) => [r.provider.profile, r.attempt])).toEqual([
      ['cuenta2', 1],
      ['cuenta2', 2],
    ]);
  });

  it('recuperar tras un reinicio conserva el perfil y la clave de idempotencia', async () => {
    const h = await secondary();
    await h.say('listo, procesa');
    const [job] = await h.jobs();
    await h.restart();
    await h.open();
    const reading = await h.say('continúa');
    expect(reading).toContain('cuenta «cuenta2»');
    await h.say('listo, procesa');
    await h.dispatch();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      provider: { id: 'openai', profile: 'cuenta2' },
      idempotencyKey: job!.idempotencyKey,
    });
  });

  it('los identificadores de las pruebas son ficticios y no revelan nada', async () => {
    const h = await ready([CHATGPT]);
    await h.dialogue('organizar la mudanza', 'con chatgpt', 'listo, procesa');
    const [job] = await h.jobs();
    expect(job!.owner).not.toContain('persona-demo');
    expect(job!.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
    expect(job!.id).toMatch(/^t-\d+$/);
  });
});
