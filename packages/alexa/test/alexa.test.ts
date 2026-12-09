import { describe, expect, it } from 'vitest';

import { harness } from '../../core/test/harness.js';
import {
  answer,
  CARRIER_PHRASES,
  ending,
  escapeSsml,
  listening,
  MAX_SPEECH_CHARS,
  parseEnvelope,
  renderModel,
  serializeModel,
  speak,
  translate,
  type AlexaEnvelope,
  type AlexaResponse,
} from '../src/index.js';
import { ended, intent, launch, say, SKILL_ID, USER_ID } from './envelopes.js';

const parse = (body: unknown): AlexaEnvelope => {
  const parsed = parseEnvelope(JSON.stringify(body));
  if (!parsed.ok) throw new Error('solicitud sintética inválida');
  return parsed.envelope;
};

const spoken = (response: AlexaResponse): string =>
  response.response.outputSpeech?.ssml.replace(/^<speak>|<\/speak>$/g, '') ?? '';

describe('modelo de interacción es-US', () => {
  const model = renderModel({ invocationName: 'asistente jarvis' });
  const { languageModel, dialog, prompts } = model.interactionModel;

  it('es reproducible: la misma entrada da los mismos bytes', () => {
    expect(serializeModel(renderModel({ invocationName: 'asistente jarvis' }))).toBe(
      serializeModel(model),
    );
    expect(serializeModel(model).endsWith('}\n')).toBe(true);
  });

  it('lleva el nombre de invocación y no inventa otros datos', () => {
    expect(languageModel.invocationName).toBe('asistente jarvis');
    expect(
      renderModel({ invocationName: 'otro nombre' }).interactionModel.languageModel.invocationName,
    ).toBe('otro nombre');
    expect(languageModel.types).toEqual([]);
  });

  it('cada intent tiene como mucho un slot, y es AMAZON.SearchQuery', () => {
    for (const intent of languageModel.intents) {
      expect(intent.slots?.length ?? 0).toBeLessThanOrEqual(1);
      for (const slot of intent.slots ?? []) expect(slot.type).toBe('AMAZON.SearchQuery');
    }
    expect(languageModel.intents.filter((i) => i.slots).map((i) => i.name)).toEqual([
      'DictarIntent',
    ]);
  });

  it('todo ejemplo con el slot lleva una frase portadora y solo un {texto}', () => {
    const dictation = languageModel.intents.find((i) => i.name === 'DictarIntent')!;
    expect(dictation.samples).toEqual([...CARRIER_PHRASES]);
    for (const sample of dictation.samples) {
      expect(sample.match(/\{texto\}/g)).toHaveLength(1);
      expect(sample.replace('{texto}', '').trim().length).toBeGreaterThan(0);
      expect(sample).not.toMatch(/^\{texto\}/);
    }
    expect(new Set(dictation.samples).size).toBe(dictation.samples.length);
  });

  it('pide el dictado con elicitación, para que la frase siguiente llegue sin portadora', () => {
    const [intent] = dialog.intents;
    expect(intent?.name).toBe('DictarIntent');
    expect(intent?.slots[0]).toMatchObject({
      name: 'texto',
      elicitationRequired: true,
      confirmationRequired: false,
    });
    const promptId = intent!.slots[0]!.prompts.elicitation;
    expect(prompts.find((p) => p.id === promptId)?.variations[0]?.type).toBe('PlainText');
  });

  it('incluye las intenciones integradas que el servidor traduce', () => {
    const names = languageModel.intents.map((i) => i.name);
    for (const name of ['AMAZON.CancelIntent', 'AMAZON.StopIntent', 'AMAZON.HelpIntent']) {
      expect(names).toContain(name);
    }
  });
});

describe('SSML', () => {
  it('escapa lo que podría abrir una etiqueta o una entidad', () => {
    expect(escapeSsml(`a & b < c > d "e" 'f'`)).toBe(
      'a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;',
    );
  });

  it('quita los caracteres de control y conserva los saltos de línea y los emojis', () => {
    expect(escapeSsml('uno\u0000dos\u0007\ntres 🦜 ñ')).toBe('unodos\ntres 🦜 ñ');
  });

  it('no deja pasar etiquetas ni audio ajeno', () => {
    const ssml = speak('</speak><speak><audio src="https://mal.example/x.mp3"/>');
    expect(ssml.match(/<speak>/g)).toHaveLength(1);
    expect(ssml.match(/<\/speak>/g)).toHaveLength(1);
    expect(ssml).not.toContain('<audio');
    expect(ssml).toContain('&lt;audio src=&quot;https://mal.example/x.mp3&quot;/&gt;');
  });

  it('recorta lo muy largo sin partir un carácter', () => {
    const long = '🦜'.repeat(MAX_SPEECH_CHARS + 500);
    const text = speak(long).replace(/^<speak>|<\/speak>$/g, '');
    expect([...text]).toHaveLength(MAX_SPEECH_CHARS);
    expect(text.endsWith('…')).toBe(true);
    expect(speak('corto')).toBe('<speak>corto</speak>');
  });

  it('lo dictado que vuelve en una respuesta sale escapado', async () => {
    const response = await answer(parse(say('hola')), async () => ({
      respuesta: 'Anotado: <break time="10s"/> & más',
      efectos: [],
    }));
    expect(spoken(response)).toBe('Anotado: &lt;break time=&quot;10s&quot;/&gt; &amp; más');
    expect(response.response.reprompt?.outputSpeech.ssml).toContain('<speak>');
  });
});

describe('respuestas', () => {
  it('«listening» deja la sesión abierta y pide el dictado sin frase portadora', () => {
    const { response } = listening('Anotado.');
    expect(response.shouldEndSession).toBe(false);
    expect(response.directives).toEqual([
      {
        type: 'Dialog.ElicitSlot',
        slotToElicit: 'texto',
        updatedIntent: {
          name: 'DictarIntent',
          confirmationStatus: 'NONE',
          slots: { texto: { name: 'texto', confirmationStatus: 'NONE' } },
        },
      },
    ]);
    expect(response.reprompt).toBeDefined();
  });

  it('«listening» sin texto habla el recordatorio; «ending» sin texto solo cierra', () => {
    expect(listening('').response.outputSpeech?.ssml).toContain('Sigo aquí');
    expect(ending('')).toEqual({ version: '1.0', response: { shouldEndSession: true } });
    expect(ending('Adiós').response.directives).toBeUndefined();
  });
});

describe('traducción a la API de turnos', () => {
  const entrada = (body: unknown) => {
    const result = translate(parse(body));
    if (result.kind !== 'turno' && result.kind !== 'fin') throw new Error(result.kind);
    return result.entrada;
  };

  it('abrir la skill es «inicio»', () => {
    const at = Date.parse('2026-12-14T15:00:00.000Z');
    expect(entrada(launch({ at, sessionId: 's-1', requestId: 'r-1' }))).toEqual({
      tipo: 'inicio',
      usuario: USER_ID,
      sesion: 's-1',
      solicitud: 'r-1',
      hora: at,
    });
  });

  it('el dictado lleva el texto del slot, sin tocarlo', () => {
    expect(entrada(say('  organizar una mudanza  ')).texto).toBe('organizar una mudanza');
    expect(entrada(say('listo, procesa')).texto).toBe('listo, procesa');
  });

  it.each([
    ['AMAZON.CancelIntent', 'cancela'],
    ['AMAZON.StopIntent', 'cancela'],
    ['AMAZON.HelpIntent', 'ayuda'],
    ['AMAZON.YesIntent', 'sí'],
    ['AMAZON.NoIntent', 'no'],
  ])('%s se vuelve «%s»', (name, texto) => {
    expect(entrada(intent(name)).texto).toBe(texto);
  });

  it('el fin de sesión llega como silencio', () => {
    expect(entrada(ended()).tipo).toBe('silencio');
  });

  it('un dictado vacío o un intent desconocido no llegan al núcleo', () => {
    expect(translate(parse(say(undefined))).kind).toBe('vacio');
    expect(translate(parse(say('   '))).kind).toBe('vacio');
    expect(translate(parse(intent('OtroIntent'))).kind).toBe('no_entendido');
    expect(translate(parse(intent('AMAZON.FallbackIntent'))).kind).toBe('no_entendido');
  });

  it('sin sesión, el identificador de la solicitud hace de sesión', () => {
    const body = launch({ requestId: 'r-9' }) as Record<string, unknown>;
    delete body['session'];
    expect(entrada(body).sesion).toBe('r-9');
  });
});

describe('forma de la solicitud', () => {
  it.each([
    ['JSON ilegible', '{no es json'],
    ['sin request', JSON.stringify({ context: { System: {} } })],
    [
      'tipo no atendido',
      JSON.stringify({
        ...launch(),
        request: { ...launch().request, type: 'CanFulfillIntentRequest' },
      }),
    ],
    [
      'marca de tiempo mal formada',
      JSON.stringify({ ...launch(), request: { ...launch().request, timestamp: 'ayer' } }),
    ],
    [
      'sin usuario',
      JSON.stringify({
        ...launch(),
        context: { System: { application: { applicationId: SKILL_ID } } },
      }),
    ],
  ])('rechaza %s', (_, body) => {
    expect(parseEnvelope(body).ok).toBe(false);
  });
});

describe('diálogo completo con el núcleo (sesión abierta y cerrada)', () => {
  async function conversation() {
    const h = await harness();
    const send = async (build: (at: number) => unknown, options: { session?: string } = {}) => {
      h.clock.advance(1_000);
      const envelope = parse(build(h.clock.now()));
      void options;
      return answer(envelope, (entrada) => h.turno(entrada));
    };
    return { h, send };
  }

  it('abre, dicta por partes, cierra por silencio y retoma sin perder fragmentos', async () => {
    const { h, send } = await conversation();
    const session = (n: number) => ({ sessionId: `sesion-${n}` });

    expect(spoken(await send((at) => launch({ at, ...session(1) })))).toBe('Hola. ¿Qué necesitas?');
    expect(
      spoken(await send((at) => say('organizar una mudanza pequeña', { at, ...session(1) }))),
    ).toContain('Anotado');
    await send((at) => say('es el viernes', { at, ...session(1) }));
    // Alexa cierra la sesión por falta de respuesta.
    expect((await send((at) => ended({ at, ...session(1) }))).response.shouldEndSession).toBe(true);

    expect(await h.drafts()).toHaveLength(1);
    const reopened = await send((at) => launch({ at, ...session(2) }));
    expect(spoken(reopened)).toContain('borrador');
    const read = await send((at) => say('qué entendiste', { at, ...session(2) }));
    expect(spoken(read)).toContain('1. organizar una mudanza pequeña 2. es el viernes');
  });

  it('«cancela» cierra la sesión y conserva el borrador', async () => {
    const { h, send } = await conversation();
    await send((at) => say('comprar pan', { at }));
    const cancel = await send((at) => intent('AMAZON.CancelIntent', {}, { at }));
    expect(cancel.response.shouldEndSession).toBe(true);
    expect(cancel.response.directives).toBeUndefined();
    const [draft] = await h.drafts();
    expect(draft).toMatchObject({ status: 'abierto' });
    expect(draft!.fragments.filter((f) => f.status === 'activo')).toHaveLength(1);
  });

  it('la ayuda explica las frases y deja la sesión abierta', async () => {
    const { send } = await conversation();
    const help = await send((at) => intent('AMAZON.HelpIntent', {}, { at }));
    expect(help.response.shouldEndSession).toBe(false);
    expect(spoken(help)).toContain('listo, procesa');
  });

  it('un dictado vacío no cambia nada', async () => {
    const { h, send } = await conversation();
    const response = await send((at) => say(undefined, { at }));
    expect(spoken(response)).toBe('No te escuché bien. Dilo otra vez.');
    expect(await h.drafts()).toEqual([]);
  });

  it('un intent desconocido pide ayuda sin tocar el estado', async () => {
    const { h, send } = await conversation();
    const response = await send((at) => intent('AMAZON.FallbackIntent', {}, { at }));
    expect(spoken(response)).toContain('Di «ayuda»');
    expect(await h.drafts()).toEqual([]);
  });

  it('el título dictado con marcas SSML llega escapado a la voz', async () => {
    const { send } = await conversation();
    await send((at) => say('agrega una entrega', { at }));
    const reply = await send((at) => say('informe <break time="9s"/> & cía', { at }));
    expect(spoken(reply)).not.toContain('<break');
  });
});
