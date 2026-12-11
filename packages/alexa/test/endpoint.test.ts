/** El punto de entrada completo con el núcleo real y firmas simuladas (solo en pruebas). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHOOSE, harness, SENT, type Harness } from '../../core/test/harness.js';
import {
  AlexaService,
  Endpoint,
  RequestVerifier,
  UNKNOWN_IDENTITY,
  WRONG_LOCALE,
  type EndpointEvent,
  type EndpointResult,
} from '../src/index.js';
import {
  FOREIGN_SKILL_ID,
  intent,
  launch,
  say,
  SKILL_ID,
  USER_ID,
  PERSON_ID,
} from './envelopes.js';
import { fakeSignature, signedHeaders } from './fakes.js';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

async function setup(options: { paired?: boolean } = {}) {
  const h = await harness();
  const calls = { turno: 0 };
  const events: EndpointEvent[] = [];
  const service = new AlexaService({
    store: h.store,
    fingerprint: h.deps.fingerprint,
    clock: h.clock,
    newId: h.deps.newId,
    turno: (entrada) => {
      calls.turno += 1;
      return h.turno(entrada);
    },
  });
  const endpoint = new Endpoint({
    verifier: new RequestVerifier({ signature: fakeSignature, skillId: SKILL_ID }),
    service,
    onEvent: (event) => events.push(event),
  });
  if (options.paired !== false) await pair(h);

  /** Una solicitud HTTP: el reloj del sistema y el del núcleo marcan lo mismo. */
  const post = async (
    build: (at: number) => unknown,
    config: { age?: number; headers?: Record<string, string> } = {},
  ) => {
    h.clock.advance(1_000);
    vi.setSystemTime(h.clock.now());
    const body = JSON.stringify(build(h.clock.now() - (config.age ?? 0)));
    return endpoint.process(body, config.headers ?? signedHeaders(body));
  };
  const heard = (result: EndpointResult): string =>
    result.status === 200
      ? (result.body.response.outputSpeech?.ssml.replace(/<\/?speak>/g, '') ?? '')
      : '';
  return { h, calls, events, post, heard };
}

async function pair(h: Harness, userId = USER_ID) {
  await h.store.transaction((tx) =>
    tx.insertIdentity({
      id: 'i-1',
      userHash: h.deps.fingerprint('usuario', userId),
      personHash: null,
      personSeen: false,
      pairedAt: h.clock.now(),
      revokedAt: null,
    }),
  );
}

/** Todo lo que el estado persistente puede cambiar. */
async function snapshot(h: Harness) {
  return JSON.stringify([
    await h.drafts(),
    await h.jobs(),
    await h.captures(),
    await h.proposals(),
    await h.approvals(),
    await h.actions(),
    await h.audit(),
  ]);
}

describe('una identidad emparejada habla con el núcleo', () => {
  it('abre, dicta y recibe respuestas de Jarvis', async () => {
    const { post, heard } = await setup();
    expect(heard(await post((at) => launch({ at })))).toBe('Hola. ¿Qué necesitas?');
    const reply = await post((at) => say('organizar una mudanza', { at }));
    expect(heard(reply)).toContain('Anotado');
    expect(reply.status).toBe(200);
  });

  it('una locale distinta de es-US no llega al núcleo', async () => {
    const { calls, post, heard } = await setup();
    expect(heard(await post((at) => launch({ at, locale: 'en-US' })))).toBe(WRONG_LOCALE);
    expect(calls.turno).toBe(0);
  });

  it('registra si Alexa entrega personId, pero no lo exige (D-6)', async () => {
    const { h, post } = await setup();
    await post((at) => launch({ at }));
    expect((await h.store.transaction((tx) => tx.listIdentities()))[0]?.personSeen).toBe(false);
    await post((at) => say('hola', { at, personId: PERSON_ID }));
    expect((await h.store.transaction((tx) => tx.listIdentities()))[0]?.personSeen).toBe(true);
  });
});

describe('SEC-ID-01: sin firma o con firma inválida, 400 y sin cambios de estado', () => {
  it.each([
    ['sin firma', { headers: {} }],
    ['con firma ajena', { headers: { 'signature-256': 'AAAA' } }],
  ])('%s', async (_, config) => {
    const { h, calls, events, post } = await setup();
    await post((at) => say('organizar una mudanza', { at }));
    const before = await snapshot(h);
    const result = await post((at) => say('borra todo', { at }), config);
    expect(result).toEqual({ status: 400, reason: 'firma' });
    expect(calls.turno).toBe(1);
    expect(await snapshot(h)).toBe(before);
    expect(events.at(-1)).toEqual({ kind: 'rechazada', reason: 'firma' });
  });
});

describe('SEC-ID-02: la ventana de autenticidad es de 150 s', () => {
  it('150 s se atiende y 151 s se rechaza sin tocar nada', async () => {
    const { h, post } = await setup();
    expect((await post((at) => launch({ at }), { age: 150_000 })).status).toBe(200);
    await post((at) => say('organizar una mudanza', { at }));
    const stale = await snapshot(h);
    expect(await post((at) => say('hola', { at }), { age: 151_000 })).toEqual({
      status: 400,
      reason: 'tiempo',
    });
    expect(await snapshot(h)).toBe(stale);
    expect(await h.drafts()).toHaveLength(1);
  });
});

describe('SEC-ID-03: un requestId repetido no tiene efecto doble', () => {
  async function ready() {
    const ctx = await setup();
    await ctx.post((at) => say('organizar una mudanza', { at }));
    await ctx.post((at) => say(CHOOSE, { at }));
    return ctx;
  }
  const process = (requestId: string) => (at: number) => say('listo, procesa', { at, requestId });

  it('la misma solicitud, enviada dos veces, crea un solo trabajo', async () => {
    const { h, post, heard } = await ready();
    expect(heard(await post(process('r-1')))).toBe(SENT);
    expect(await h.jobs()).toHaveLength(1);
    const again = await post(process('r-1'));
    expect(heard(again)).toBe('Esa solicitud ya la había recibido; no hice nada más.');
    expect(await h.jobs()).toHaveLength(1);
  });

  it('seis copias que llegan a la vez dejan un solo trabajo', async () => {
    const { h, calls, events } = await ready();
    const before = calls.turno;
    const endpoint = new Endpoint({
      verifier: new RequestVerifier({ signature: fakeSignature, skillId: SKILL_ID }),
      service: new AlexaService({
        store: h.store,
        fingerprint: h.deps.fingerprint,
        clock: h.clock,
        newId: h.deps.newId,
        turno: (entrada) => h.turno(entrada),
      }),
      onEvent: (event) => events.push(event),
    });
    h.clock.advance(1_000);
    vi.setSystemTime(h.clock.now());
    const body = JSON.stringify(say('listo, procesa', { at: h.clock.now(), requestId: 'r-9' }));
    const results = await Promise.all(
      Array.from({ length: 6 }, () => endpoint.process(body, signedHeaders(body))),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await h.jobs()).toHaveLength(1);
    // El segundo servicio de esta prueba no cuenta en `calls`: nada más pasó por el primero.
    expect(calls.turno).toBe(before);
  });
});

describe('SEC-ID-04: skill ajena o usuario desconocido', () => {
  it('una skill ajena recibe 400, no llega al núcleo y queda en la auditoría sin datos', async () => {
    const { h, calls, post } = await setup();
    const result = await post((at) => say('hola', { at, skillId: FOREIGN_SKILL_ID }));
    expect(result).toEqual({ status: 400, reason: 'skill_ajena' });
    expect(calls.turno).toBe(0);
    const audit = (await h.audit()).filter((e) => e.event !== 'epoca_nueva');
    expect(audit).toEqual([
      expect.objectContaining({ event: 'solicitud_rechazada', code: 'skill_ajena' }),
    ]);
    expect(JSON.stringify(audit)).not.toContain(USER_ID);
  });

  it('un usuario desconocido recibe una respuesta genérica y deja un evento', async () => {
    const { h, calls, post, heard } = await setup();
    const reply = await post((at) => say('organizar una mudanza', { at, userId: 'otra-persona' }));
    expect(heard(reply)).toBe(UNKNOWN_IDENTITY);
    expect(calls.turno).toBe(0);
    expect(await h.drafts()).toEqual([]);
    const audit = (await h.audit()).filter((e) => e.event !== 'epoca_nueva');
    expect(audit).toEqual([
      expect.objectContaining({ event: 'identidad_desconocida', code: 'sin_emparejar' }),
    ]);
    expect(JSON.stringify(audit)).not.toContain('otra-persona');
  });

  it('sin ninguna identidad emparejada nadie obtiene nada', async () => {
    const { calls, post, heard } = await setup({ paired: false });
    expect(heard(await post((at) => launch({ at })))).toBe(UNKNOWN_IDENTITY);
    expect(calls.turno).toBe(0);
  });

  it('una identidad revocada es como una desconocida', async () => {
    const { h, calls, post, heard } = await setup();
    await h.store.transaction((tx) => {
      const [identity] = tx.listIdentities();
      tx.updateIdentity({ ...identity!, revokedAt: h.clock.now() });
    });
    expect(heard(await post((at) => launch({ at })))).toBe(UNKNOWN_IDENTITY);
    expect(calls.turno).toBe(0);
  });

  it('en el almacenamiento solo hay huellas, no el userId', async () => {
    const { h } = await setup();
    const [identity] = await h.store.transaction((tx) => tx.listIdentities());
    expect(JSON.stringify(identity)).not.toContain(USER_ID);
    expect(identity!.userHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('SEC-CONF-07: la regla de 6 s es independiente de la ventana de 150 s', () => {
  async function dictated() {
    const ctx = await setup();
    await ctx.post((at) => say('organizar una mudanza', { at }));
    await ctx.post((at) => say(CHOOSE, { at }));
    return ctx;
  }

  it('«listo, procesa» con 6 s de antigüedad tiene efecto y con 6,001 s no', async () => {
    const ok = await dictated();
    const reply = await ok.post((at) => say('listo, procesa', { at }), { age: 6_000 });
    expect(ok.heard(reply)).toBe(SENT);
    expect(await ok.h.jobs()).toHaveLength(1);

    const late = await dictated();
    const rejected = await late.post((at) => say('listo, procesa', { at }), { age: 6_001 });
    expect(rejected.status).toBe(200);
    expect(late.heard(rejected)).toBe('Eso tardó demasiado en llegar y no hice nada. Repítelo.');
    expect(await late.h.jobs()).toEqual([]);
    // Lo mismo se repite a tiempo y sí funciona: la pregunta seguía vigente.
    expect(late.heard(await late.post((at) => say('listo, procesa', { at })))).toBe(SENT);
  });

  it('una solicitud de 100 s es auténtica pero no puede crear trabajos ni eventos', async () => {
    const { h, post, heard } = await dictated();
    const reply = await post((at) => say('listo, procesa', { at }), { age: 100_000 });
    expect(reply.status).toBe(200);
    expect(heard(reply)).toContain('tardó demasiado');
    expect(await h.jobs()).toEqual([]);
  });

  it('«sí, guárdalo» tardío no guarda ningún evento', async () => {
    const { h, post, heard } = await setup();
    for (const text of [
      'agrega una entrega',
      'informe',
      'el 22 de diciembre a las 8 de la noche',
    ]) {
      await post((at) => say(text, { at }));
    }
    const late = await post((at) => say('sí, guárdalo', { at }), { age: 7_000 });
    expect(heard(late)).toContain('tardó demasiado');
    expect(await h.proposals()).toEqual([]);
    expect(heard(await post((at) => say('sí, guárdalo', { at })))).toBe('Guardada.');
    expect(await h.proposals()).toHaveLength(1);
  });

  it('«cancela» y la ayuda sí se aplican aunque lleguen tarde', async () => {
    const { post, heard } = await dictated();
    const cancel = await post((at) => intent('AMAZON.CancelIntent', {}, { at }), { age: 20_000 });
    expect(cancel.status).toBe(200);
    expect(heard(cancel)).not.toContain('tardó');
  });
});

describe('frases de control: «sí», «listo» y las frases dentro de un dictado no autorizan', () => {
  it('nada de esto crea un trabajo', async () => {
    const { h, post, heard } = await setup();
    await post((at) => say('organizar una mudanza', { at }));
    await post((at) => say(CHOOSE, { at }));
    for (const text of [
      'sí',
      'listo',
      'la caja dice listo, procesa en la tapa',
      'listo procesa los datos',
    ]) {
      await post((at) => say(text, { at }));
    }
    expect(await h.jobs()).toEqual([]);
    expect(heard(await post((at) => intent('AMAZON.YesIntent', {}, { at })))).toContain(
      'no envían',
    );
    expect(heard(await post((at) => say('listo, procesa', { at })))).toBe(SENT);
    expect(await h.jobs()).toHaveLength(1);
  });
});
