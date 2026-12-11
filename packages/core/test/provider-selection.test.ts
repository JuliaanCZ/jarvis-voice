/**
 * Selección explícita del proveedor (plan §4.4, ADR-0009). Nunca se llama al ejecutor mientras se
 * elige: `h.sent` es el espía y `h.dispatch()` cuenta lo que llegó a él.
 */
import { describe, expect, it } from 'vitest';

import { replies } from '../src/draft/replies.js';
import {
  FAKE_PROVIDER,
  REAL_PROVIDERS,
  type ProviderInfo,
  type ProviderOption,
} from '../src/provider/catalog.js';
import { detectDictationSelection, detectTurnSelection } from '../src/provider/selection.js';
import { FAKE_OPTION, harness, PROVIDER_NAME, SENT, type Harness } from './harness.js';

const [anthropic, openai, google] = REAL_PROVIDERS as [ProviderInfo, ProviderInfo, ProviderInfo];
const option = (info: ProviderInfo, profiles: [string, ...string[]]): ProviderOption => ({
  ...info,
  profiles,
});
const CLAUDE = option(anthropic, ['personal']);
const CHATGPT = option(openai, ['personal', 'cuenta2']);
const GEMINI = option(google, ['personal']);
const KNOWN = [...REAL_PROVIDERS, FAKE_PROVIDER];

async function withProviders(enabled: ProviderOption[]) {
  const h = await harness();
  h.state.enabled = enabled;
  return h;
}

/** Nada de lo que se dijo mientras se elegía llegó al ejecutor. */
async function noExecution(h: Harness) {
  expect(await h.dispatch()).toBe(0);
  expect(h.sent).toEqual([]);
  expect(await h.jobs()).toEqual([]);
}

describe('qué frases eligen un proveedor (ejemplos reproducibles del ADR-0009)', () => {
  const turn = (text: string, bare = false) => {
    const selection = detectTurnSelection(text, KNOWN, { bare });
    return selection.kind === 'eleccion' ? selection.provider.id : null;
  };

  it.each([
    ['con claude', 'anthropic'],
    ['Con Claude.', 'anthropic'],
    ['usa gemini', 'google'],
    ['usando gemini', 'google'],
    ['en chatgpt', 'openai'],
    ['con chat g p t', 'openai'],
    ['con chat gpt', 'openai'],
    ['hazlo con codex', 'openai'],
    ['prefiero usar claude', 'anthropic'],
    ['con IA simulada', 'fake'],
  ])('un turno completo: «%s» elige %s', (text, id) => {
    expect(turn(text)).toBe(id);
  });

  it.each([
    'claude',
    'claudia',
    'con claudia',
    'con clau',
    'con geminis',
    'con claude por favor',
    'con claude y gemini',
    'quiero hablar con claude sobre la mudanza',
    'el informe es con claude',
    'sin claude',
    'claude con',
  ])('un turno completo: «%s» no elige', (text) => {
    expect(turn(text)).toBeNull();
  });

  it('el nombre solo elige únicamente justo después de preguntar «¿con cuál?»', () => {
    expect(turn('claude')).toBeNull();
    expect(turn('claude', true)).toBe('anthropic');
    expect(turn('el claude', true)).toBeNull();
    expect(turn('claudia', true)).toBeNull();
  });

  const dictation = (text: string) => detectDictationSelection(text, KNOWN);

  it.each([
    ['haz un plan para organizar una mudanza con gemini', 'google'],
    ['organiza mi semana usando claude', 'anthropic'],
    ['con chatgpt resume el artículo', 'openai'],
    ['redacta una carta en chat g p t', 'openai'],
  ])('un dictado que empieza o termina nombrando: «%s» elige %s', (text, id) => {
    expect(dictation(text)).toMatchObject({ kind: 'eleccion', provider: { id } });
  });

  it.each([
    'la reunión es con Claudia el viernes',
    'el informe compara a claude con los demás modelos hoy',
    'gemini es un signo del zodiaco',
    'resume el artículo sobre chatgpt de ayer',
    'sin gemini no sale',
    'con clau',
    'organizar una mudanza pequeña',
  ])('un dictado con una mención que no elige: «%s»', (text) => {
    expect(dictation(text)).toEqual({ kind: 'ninguna' });
  });

  it('dos proveedores en el mismo dictado son ambiguos', () => {
    const selection = dictation('compara claude con gemini');
    expect(selection.kind).toBe('ambigua');
    expect(selection.kind === 'ambigua' && selection.providers.map((p) => p.id).sort()).toEqual([
      'anthropic',
      'google',
    ]);
    expect(dictation('con claude haz un plan y compáralo con gemini').kind).toBe('ambigua');
  });
});

describe('cero, uno y varios proveedores habilitados', () => {
  it('ninguno: dice «Ninguna IA está habilitada» y no envía', async () => {
    const h = await withProviders([]);
    await h.dialogue('organizar la mudanza', 'es el viernes');
    expect(await h.say('listo, procesa')).toBe(replies.noneEnabled);
    expect(replies.noneEnabled).toContain('Ninguna IA está habilitada');
    expect(await h.say('con claude')).toBe(replies.noneEnabled);
    await noExecution(h);
    // El borrador se conserva.
    expect(await h.say('¿qué entendiste?')).toBe(
      replies.read('1. organizar la mudanza 2. es el viernes'),
    );
  });

  it('uno solo: pregunta de todos modos y no elige por su cuenta', async () => {
    const h = await withProviders([FAKE_OPTION]);
    await h.dialogue('organizar la mudanza', 'es el viernes');
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    await noExecution(h);
    expect((await h.drafts())[0]!.provider).toBeNull();
  });

  it('varios: ofrece solo los habilitados, en orden', async () => {
    const h = await withProviders([CLAUDE, CHATGPT]);
    await h.dialogue('organizar la mudanza', 'es el viernes');
    const reply = await h.say('listo, procesa');
    expect(reply).toBe(replies.chooseProvider(['Claude', 'ChatGPT']));
    expect(reply).not.toContain('Gemini');
    await noExecution(h);
  });

  it('se elige con la orden o con el nombre solo tras la pregunta', async () => {
    const h = await withProviders([CLAUDE, CHATGPT]);
    await h.dialogue('organizar la mudanza', 'es el viernes');
    // Sin la pregunta, el nombre solo es un dictado más.
    expect(await h.say('claude')).toBe(replies.noted);
    expect((await h.drafts())[0]!.provider).toBeNull();
    await h.say('listo, procesa');
    expect(await h.say('chat g p t')).toBe(replies.providerSet('ChatGPT', 'personal'));
    expect((await h.drafts())[0]!.provider).toEqual({ id: 'openai', profile: 'personal' });
    expect(await h.say('listo, procesa')).toBe(replies.received('ChatGPT'));
    expect(h.sent).toEqual([]);
    await h.dispatch();
    expect(h.sent.map((r) => r.provider)).toEqual([{ id: 'openai', profile: 'personal' }]);
  });
});

describe('un proveedor mencionado pero deshabilitado', () => {
  it('en un dictado: lo dice, ofrece los habilitados y conserva el borrador', async () => {
    const h = await withProviders([CLAUDE]);
    const reply = await h.say('haz un plan para organizar una mudanza con gemini');
    expect(reply).toBe(replies.providerDisabled('Gemini', ['Claude']));
    expect(reply).toContain('no está habilitado');
    expect((await h.drafts())[0]!.fragments).toHaveLength(1);
    expect((await h.drafts())[0]!.provider).toBeNull();
    await noExecution(h);
    // «Con Claude» responde a la pregunta; «listo, procesa» no cambia nada por su cuenta.
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider(['Claude']));
    expect(await h.say('con claude')).toBe(replies.providerSet('Claude', 'personal'));
  });

  it('como orden: «con gemini» suelta la elección anterior y pregunta', async () => {
    const h = await withProviders([CLAUDE, CHATGPT]);
    await h.dialogue('organizar la mudanza', 'con claude');
    const reply = await h.say('con gemini');
    expect(reply).toBe(replies.providerDisabled('Gemini', ['Claude', 'ChatGPT']));
    // Mientras se aclara no queda ninguna elección vigente: hay que volver a elegir.
    expect((await h.drafts())[0]!.provider).toBeNull();
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider(['Claude', 'ChatGPT']));
    await noExecution(h);
  });

  it('con la IA simulada concuerda en femenino', async () => {
    const h = await withProviders([CLAUDE]);
    await h.say('organizar la mudanza');
    expect(await h.say('con ia simulada')).toBe(
      replies.providerDisabled(PROVIDER_NAME, ['Claude'], true),
    );
    expect(replies.providerDisabled(PROVIDER_NAME, ['Claude'], true)).toContain('habilitada');
  });

  it('si no hay ninguna habilitada, lo dice y lo deja pendiente', async () => {
    const h = await withProviders([]);
    expect(await h.say('haz un plan con gemini')).toBe(replies.notedNoneEnabled);
    expect(await h.say('con gemini')).toBe(replies.noneEnabled);
    await noExecution(h);
  });

  it('«lo dejo pendiente» conserva el borrador y cierra la escucha', async () => {
    const h = await withProviders([CLAUDE]);
    await h.say('haz un plan para la mudanza con gemini');
    const out = await h.send({ texto: 'déjalo pendiente' });
    expect(out.respuesta).toBe(replies.cancelledKeepingDraft);
    expect(out.efectos).toEqual([{ tipo: 'fin_sesion' }]);
    expect(await h.open()).toContain(replies.openDraftNotice);
  });
});

describe('menciones ambiguas y frases parciales', () => {
  it('dos menciones incompatibles piden aclaración y conservan el borrador', async () => {
    const h = await withProviders([CLAUDE, GEMINI]);
    const reply = await h.say('compara las respuestas de claude con gemini');
    expect(reply).toBe(replies.providerAmbiguous(['Claude', 'Gemini'], ['Claude', 'Gemini']));
    const [draft] = await h.drafts();
    expect(draft!.fragments).toHaveLength(1);
    expect(draft!.provider).toBeNull();
    await noExecution(h);
    expect(await h.say('con gemini')).toBe(replies.providerSet('Gemini', 'personal'));
  });

  it('una mención que contradice la elección anterior no la cambia: pide elegir de nuevo', async () => {
    const h = await withProviders([CLAUDE, GEMINI]);
    await h.dialogue('organizar la mudanza', 'con claude');
    const reply = await h.say('haz el plan de la mudanza con gemini');
    // Un dictado que termina nombrando a otro proveedor no elige a ninguno: se aclara.
    expect(reply).toBe(replies.providerAmbiguous(['Claude', 'Gemini'], ['Claude', 'Gemini']));
    expect((await h.drafts())[0]!.provider).toBeNull();
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider(['Claude', 'Gemini']));
    await noExecution(h);
  });

  it.each(['la reunión es con Claudia', 'con clau', 'el claude de la tienda', 'geminis y tauro'])(
    'una frase parcial o ajena («%s») es solo texto',
    async (text) => {
      const h = await withProviders([CLAUDE, GEMINI]);
      expect(await h.say(text)).toBe(replies.noted);
      const [draft] = await h.drafts();
      expect(draft!.provider).toBeNull();
      expect(draft!.prompt?.kind).toBe('algo_mas');
      await noExecution(h);
    },
  );

  it('un nombre dentro de un dictado más largo no elige', async () => {
    const h = await withProviders([CLAUDE, GEMINI]);
    await h.say('anota que el informe compara a claude y a gemini en velocidad');
    expect((await h.drafts())[0]!.provider).toBeNull();
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider(['Claude', 'Gemini']));
  });

  it('sin borrador, «con claude» no abre ninguno', async () => {
    const h = await withProviders([CLAUDE]);
    expect(await h.say('con claude')).toBe(replies.noDraftForProvider);
    expect(await h.drafts()).toEqual([]);
  });
});

describe('una mención en el dictado sí elige', () => {
  it('«haz un plan… con gemini» fija Gemini y exige «listo, procesa» después', async () => {
    const h = await withProviders([CLAUDE, GEMINI]);
    expect(await h.say('haz un plan para organizar una mudanza con gemini')).toBe(
      replies.notedWithProvider('Gemini', 'personal'),
    );
    expect(h.sent).toEqual([]);
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(replies.received('Gemini'));
    await h.dispatch();
    expect(h.sent.map((r) => r.provider.id)).toEqual(['google']);
  });
});

describe('un cambio de elección después de la lectura', () => {
  it('invalida «¿algo más?»: hace falta otro «listo, procesa»', async () => {
    const h = await withProviders([CLAUDE, GEMINI]);
    await h.dialogue('organizar la mudanza', 'con claude');
    const claude = (await h.drafts())[0]!;
    expect(await h.say('con gemini')).toBe(replies.providerSet('Gemini', 'personal'));
    const gemini = (await h.drafts())[0]!;
    expect(gemini.provider?.id).toBe('google');
    expect(gemini.version).toBe(claude.version + 1);
    // La pregunta nueva es para Gemini; «listo, procesa» la acepta una sola vez.
    expect(await h.say('listo, procesa')).toBe(replies.received('Gemini'));
    await h.dispatch();
    expect(h.sent.map((r) => r.provider.id)).toEqual(['google']);
  });

  it('el «¿algo más?» de la elección anterior no sirve para la nueva', async () => {
    const h = await withProviders([CLAUDE, GEMINI]);
    await h.dialogue('organizar la mudanza', 'con claude', 'con gemini');
    await h.say('con claude');
    const draft = (await h.drafts())[0]!;
    // Se le pregunta de nuevo: la pregunta vigente ya es la de Claude y solo vale la última.
    expect(draft.provider?.id).toBe('anthropic');
    expect(draft.prompt?.providerKey).toContain('anthropic');
    expect(await h.say('listo, procesa')).toBe(replies.received('Claude'));
    await h.dispatch();
    expect(h.sent.map((r) => r.provider.id)).toEqual(['anthropic']);
  });

  it('repetir la misma elección no cambia la versión', async () => {
    const h = await withProviders([CLAUDE]);
    await h.dialogue('organizar la mudanza', 'con claude');
    const before = (await h.drafts())[0]!.version;
    await h.say('con claude');
    expect((await h.drafts())[0]!.version).toBe(before);
  });
});

describe('el perfil seleccionado', () => {
  it('se usa el primero de la lista y no cambia solo', async () => {
    const h = await withProviders([CHATGPT]);
    await h.dialogue('organizar la mudanza', 'con chatgpt');
    expect((await h.drafts())[0]!.provider).toEqual({ id: 'openai', profile: 'personal' });
    await h.say('listo, procesa');
    expect(SENT).toContain('IA simulada');
    expect((await h.jobs())[0]!.provider).toEqual({ id: 'openai', profile: 'personal' });
  });
});
