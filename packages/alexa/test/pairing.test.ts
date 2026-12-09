/** El emparejamiento por voz, de punta a punta: firma, skill y código, con firmas simuladas. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { harness } from '../../core/test/harness.js';
import { openPairing, MAX_PAIRING_ATTEMPTS, PAIRING_TTL_MS } from '../../core/src/index.js';
import {
  AlexaService,
  Endpoint,
  PAIRED,
  parsePairingCode,
  RequestVerifier,
  silent,
  UNKNOWN_IDENTITY,
} from '../src/index.js';
import {
  FOREIGN_SKILL_ID,
  intent,
  launch,
  PERSON_ID,
  say,
  SKILL_ID,
  USER_ID,
} from './envelopes.js';
import { fakeSignature, signedHeaders } from './fakes.js';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

async function setup() {
  const h = await harness();
  const deps = {
    store: h.store,
    clock: h.clock,
    fingerprint: h.deps.fingerprint,
    newId: h.deps.newId,
  };
  let turnos = 0;
  const endpoint = new Endpoint({
    verifier: new RequestVerifier({ signature: fakeSignature, skillId: SKILL_ID }),
    service: new AlexaService({
      ...deps,
      turno: (entrada) => {
        turnos += 1;
        return h.turno(entrada);
      },
    }),
  });
  const post = async (build: (at: number) => unknown) => {
    h.clock.advance(1_000);
    vi.setSystemTime(h.clock.now());
    const body = JSON.stringify(build(h.clock.now()));
    return endpoint.process(body, signedHeaders(body));
  };
  const heard = (result: Awaited<ReturnType<typeof post>>): string =>
    result.status === 200
      ? (result.body.response.outputSpeech?.ssml.replace(/<\/?speak>/g, '') ?? '')
      : `(${result.status})`;
  const identities = () => h.store.transaction((tx) => tx.listIdentities());
  return { h, deps, endpoint, post, heard, identities, turnos: () => turnos };
}

describe('código dictado', () => {
  it.each([
    ['1234', '1234'],
    ['1 2 3 4', '1234'],
    ['1-2-3-4', '1234'],
    ['uno dos tres cuatro', '1234'],
    ['Cero, cero, siete, una', '0071'],
    ['0007', '0007'],
  ])('«%s» es el código %s', (text, code) => {
    expect(parsePairingCode(text)).toBe(code);
  });

  it.each([
    'organizar una mudanza',
    '123',
    '12345',
    'el código es 1234',
    '1234 pesos',
    'uno dos tres',
    '',
    '   ',
    'mil doscientos treinta y cuatro',
  ])('«%s» no es un intento', (text) => {
    expect(parsePairingCode(text)).toBeUndefined();
  });
});

describe('SEC-ID: una identidad desconocida solo puede emparejar', () => {
  it('con el código correcto queda emparejada y de ahí en adelante habla con el núcleo', async () => {
    const { deps, post, heard, identities, turnos } = await setup();
    const { code } = await openPairing(deps, () => 4821);

    expect(heard(await post((at) => launch({ at })))).toBe(UNKNOWN_IDENTITY);
    expect(heard(await post((at) => say('agrega una entrega', { at })))).toBe(UNKNOWN_IDENTITY);
    expect(turnos()).toBe(0);

    expect(heard(await post((at) => say('cuatro ocho dos uno', { at, personId: PERSON_ID })))).toBe(
      PAIRED,
    );
    expect(code).toBe('4821');
    expect(await identities()).toHaveLength(1);
    expect(heard(await post((at) => launch({ at })))).toBe('Hola. ¿Qué necesitas?');
    expect(turnos()).toBe(1);
  });

  it('un código incorrecto, vencido o consumido no autoriza nada', async () => {
    const { h, deps, post, heard, identities, turnos } = await setup();
    const { code } = await openPairing(deps, () => 4821);

    expect(heard(await post((at) => say('0000', { at })))).toBe(UNKNOWN_IDENTITY);
    expect(await identities()).toEqual([]);

    expect(heard(await post((at) => say(code, { at })))).toBe(PAIRED);
    // Consumido: otra persona con el mismo código.
    expect(heard(await post((at) => say(code, { at, userId: 'otra-persona' })))).toBe(
      UNKNOWN_IDENTITY,
    );
    expect(await identities()).toHaveLength(1);

    // Vencido.
    const second = await openPairing(deps, () => 1357);
    h.clock.advance(PAIRING_TTL_MS);
    expect(heard(await post((at) => say(second.code, { at, userId: 'otra-persona' })))).toBe(
      UNKNOWN_IDENTITY,
    );
    expect(await identities()).toHaveLength(1);
    expect(turnos()).toBe(0);
  });

  it('los intentos tienen límite: tras cinco errores ni el código correcto sirve', async () => {
    const { deps, post, heard, identities } = await setup();
    const { code } = await openPairing(deps, () => 4821);
    for (let i = 0; i < MAX_PAIRING_ATTEMPTS; i += 1) await post((at) => say('0000', { at }));
    expect(heard(await post((at) => say(code, { at })))).toBe(UNKNOWN_IDENTITY);
    expect(await identities()).toEqual([]);
  });

  it('un dictado que no es un código no gasta intentos', async () => {
    const { deps, post, heard, identities } = await setup();
    const { code } = await openPairing(deps, () => 4821);
    for (const text of ['agrega una entrega', '1234 pesos', 'listo procesa', '']) {
      await post((at) => say(text, { at }));
    }
    await post((at) => intent('AMAZON.YesIntent', {}, { at }));
    expect(heard(await post((at) => say(code, { at })))).toBe(PAIRED);
    expect(await identities()).toHaveLength(1);
  });

  it('el fin de sesión de un desconocido no dice nada ni cuenta como intento', async () => {
    const { deps, post, heard } = await setup();
    await openPairing(deps, () => 4821);
    const ended = await post((at) => ({
      ...launch({ at }),
      request: { ...launch({ at }).request, type: 'SessionEndedRequest', reason: 'USER_INITIATED' },
    }));
    expect(ended).toEqual({ status: 200, body: silent() });
    expect(heard(await post((at) => say('4821', { at })))).toBe(PAIRED);
  });

  it('una solicitud de otra skill no puede emparejar, aunque el código sea correcto', async () => {
    const { h, deps, post, identities } = await setup();
    const { code } = await openPairing(deps, () => 4821);
    const result = await post((at) => say(code, { at, skillId: FOREIGN_SKILL_ID }));
    expect(result).toEqual({ status: 400, reason: 'skill_ajena' });
    expect(await identities()).toEqual([]);
    const window = await h.store.transaction((tx) => tx.getPairingWindow());
    expect(window).toMatchObject({ failedAttempts: 0, consumedAt: null });
  });

  it('una solicitud sin firma o vieja no puede emparejar', async () => {
    const { h, deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 4821);
    const endpoint = new Endpoint({
      verifier: new RequestVerifier({ signature: fakeSignature, skillId: SKILL_ID }),
      service: new AlexaService({ ...deps, turno: (entrada) => h.turno(entrada) }),
    });
    vi.setSystemTime(h.clock.now());
    const body = JSON.stringify(say(code, { at: h.clock.now() }));
    expect((await endpoint.process(body, {})).status).toBe(400);
    const stale = JSON.stringify(say(code, { at: h.clock.now() - 151_000 }));
    expect((await endpoint.process(stale, signedHeaders(stale))).status).toBe(400);
    expect(await identities()).toEqual([]);
  });

  it('una identidad revocada solo vuelve emparejándose de nuevo', async () => {
    const { h, deps, post, heard, identities } = await setup();
    const first = await openPairing(deps, () => 1111);
    await post((at) => say(first.code, { at }));
    const [identity] = await identities();
    await h.store.transaction((tx) =>
      tx.updateIdentity({ ...identity!, revokedAt: h.clock.now() }),
    );
    expect(heard(await post((at) => launch({ at })))).toBe(UNKNOWN_IDENTITY);

    const second = await openPairing(deps, () => 2222);
    expect(heard(await post((at) => say(second.code, { at })))).toBe(PAIRED);
    expect(heard(await post((at) => launch({ at })))).toBe('Hola. ¿Qué necesitas?');
    expect(await identities()).toHaveLength(1);
  });

  it('el userId no queda en claro en ningún sitio y el código tampoco', async () => {
    const { h, deps, post } = await setup();
    const { code } = await openPairing(deps, () => 4821);
    await post((at) => say(code, { at, personId: PERSON_ID }));
    const stored = JSON.stringify([
      await h.store.transaction((tx) => tx.listIdentities()),
      await h.store.transaction((tx) => tx.getPairingWindow()),
      await h.audit(),
    ]);
    for (const secret of [USER_ID, PERSON_ID, code]) expect(stored).not.toContain(secret);
  });
});

describe('un requestId repetido no tiene efectos repetidos en el emparejamiento', () => {
  const failedAttempts = (h: Awaited<ReturnType<typeof setup>>['h']) =>
    h.store.transaction((tx) => tx.getPairingWindow()?.failedAttempts);

  /** La misma solicitud, byte a byte, enviada varias veces. */
  async function copies(
    ctx: Awaited<ReturnType<typeof setup>>,
    body: unknown,
    count: number,
    sign = true,
  ) {
    ctx.h.clock.advance(1_000);
    vi.setSystemTime(ctx.h.clock.now());
    const text = JSON.stringify(body);
    return Promise.all(
      Array.from({ length: count }, () =>
        ctx.endpoint.process(text, sign ? signedHeaders(text) : {}),
      ),
    );
  }

  it('dos copias simultáneas de un código incorrecto cuentan un solo intento', async () => {
    const ctx = await setup();
    await openPairing(ctx.deps, () => 4821);
    const body = say('0000', {
      at: ctx.h.clock.now() + 1_000,
      requestId: 'amzn1.echo-api.request.fija',
    });
    const results = await copies(ctx, body, 2);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await failedAttempts(ctx.h)).toBe(1);
    // Y una copia posterior tampoco.
    await copies(ctx, body, 3);
    expect(await failedAttempts(ctx.h)).toBe(1);
  });

  it('seis copias del mismo error no cierran la ventana: el código correcto aún sirve', async () => {
    const ctx = await setup();
    const { code } = await openPairing(ctx.deps, () => 4821);
    await copies(ctx, say('0000', { at: ctx.h.clock.now() + 1_000, requestId: 'r-mala' }), 6);
    expect(await failedAttempts(ctx.h)).toBe(1);
    expect(ctx.heard(await ctx.post((at) => say(code, { at })))).toBe(PAIRED);
  });

  it('copias simultáneas de la solicitud correcta emparejan una vez y no repiten nada', async () => {
    const ctx = await setup();
    const { code } = await openPairing(ctx.deps, () => 4821);
    const results = await copies(
      ctx,
      say(code, { at: ctx.h.clock.now() + 1_000, requestId: 'r-buena', personId: PERSON_ID }),
      2,
    );
    const spoken = results.map((r) => (r.status === 200 ? r.body.response.outputSpeech?.ssml : ''));
    expect(spoken.filter((s) => s?.includes(PAIRED))).toHaveLength(1);
    expect(spoken.filter((s) => s?.includes('ya la había recibido'))).toHaveLength(1);
    expect(await ctx.identities()).toHaveLength(1);
    expect((await ctx.h.audit()).filter((e) => e.event === 'emparejamiento_ok')).toHaveLength(1);
  });

  it('repetir después del emparejamiento la solicitud con el código no llega al núcleo', async () => {
    const ctx = await setup();
    const { code } = await openPairing(ctx.deps, () => 4821);
    const body = say(code, { at: ctx.h.clock.now() + 1_000, requestId: 'r-buena' });
    await copies(ctx, body, 1);
    const [replay] = await copies(ctx, body, 1);
    expect(replay?.status).toBe(200);
    expect(ctx.heard(replay!)).toContain('ya la había recibido');
    expect(await ctx.h.drafts()).toEqual([]);
  });

  it('una copia falsificada no gasta el ID: la verdadera se atiende', async () => {
    const ctx = await setup();
    await openPairing(ctx.deps, () => 4821);
    const body = say('0000', { at: ctx.h.clock.now() + 1_000, requestId: 'r-1' });
    const [forged] = await copies(ctx, body, 1, false);
    expect(forged).toEqual({ status: 400, reason: 'firma' });
    expect(await failedAttempts(ctx.h)).toBe(0);
    await copies(ctx, body, 1);
    expect(await failedAttempts(ctx.h)).toBe(1);
  });

  it('IDs distintos siguen contando como intentos distintos', async () => {
    const ctx = await setup();
    await openPairing(ctx.deps, () => 4821);
    for (const id of ['a', 'b', 'c']) {
      await ctx.post((at) => say('0000', { at, requestId: id }));
    }
    expect(await failedAttempts(ctx.h)).toBe(3);
  });
});
