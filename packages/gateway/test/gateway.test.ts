import { request as httpRequest } from 'node:http';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AlexaService,
  Endpoint,
  RequestVerifier,
  type EndpointResult,
} from '../../alexa/src/index.js';
import { fakeSignature, signedHeaders } from '../../alexa/test/fakes.js';
import { launch, say, SKILL_ID, USER_ID } from '../../alexa/test/envelopes.js';
import { harness } from '../../core/test/harness.js';
import {
  Gateway,
  LISTEN_HOST,
  MAX_BODY_BYTES,
  SlidingWindowLimiter,
  startListener,
  type GatewayReason,
} from '../src/index.js';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

async function setup(options: { limit?: number } = {}) {
  const h = await harness();
  await h.store.transaction((tx) =>
    tx.insertIdentity({
      id: 'i-1',
      userHash: h.deps.fingerprint('usuario', USER_ID),
      personHash: null,
      personSeen: false,
      pairedAt: h.clock.now(),
      revokedAt: null,
    }),
  );
  const endpoint = new Endpoint({
    verifier: new RequestVerifier({ signature: fakeSignature, skillId: SKILL_ID }),
    service: new AlexaService({
      store: h.store,
      fingerprint: h.deps.fingerprint,
      clock: h.clock,
      newId: h.deps.newId,
      turno: (entrada) => h.turno(entrada),
    }),
  });
  const logs: string[] = [];
  const limiter = new SlidingWindowLimiter(options.limit ?? 100, 60_000, () => h.clock.now());
  const gateway = new Gateway({
    endpoint,
    limiter,
    log: (status, reason) => logs.push(`${status} ${reason}`),
  });
  const stamp = () => {
    h.clock.advance(1_000);
    vi.setSystemTime(h.clock.now());
    return h.clock.now();
  };
  const post = (build: (at: number) => unknown, extra: { age?: number } = {}) => {
    const body = JSON.stringify(build(stamp() - (extra.age ?? 0)));
    return gateway.handle({
      method: 'POST',
      url: '/alexa',
      headers: signedHeaders(body),
      body: Buffer.from(body),
    });
  };
  return { h, gateway, logs, post, stamp };
}

describe('solo POST /alexa es operativa', () => {
  it('atiende una solicitud válida con JSON de Alexa', async () => {
    const { post } = await setup();
    const response = await post((at) => launch({ at }));
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(JSON.parse(response.body).response.outputSpeech.ssml).toContain('<speak>');
  });

  it.each([
    '/',
    '/alexa/',
    '/ALEXA',
    '/alexa?x=1',
    '/alexa/../',
    '/admin',
    '/health',
    '/.env',
    '//alexa',
  ])('responde 404 vacío a POST %s', async (url) => {
    const { gateway, logs } = await setup();
    const body = Buffer.from('{}');
    const response = await gateway.handle({ method: 'POST', url, headers: {}, body });
    expect(response).toEqual({ status: 404, headers: {}, body: '' });
    expect(logs).toEqual(['404 ruta']);
  });

  it.each(['GET', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', undefined])(
    'responde 405 a %s /alexa y no toca el estado',
    async (method) => {
      const { gateway } = await setup();
      const response = await gateway.handle({
        method,
        url: '/alexa',
        headers: {},
        body: Buffer.from('{}'),
      });
      expect(response.status).toBe(405);
      expect(response.headers['allow']).toBe('POST');
      expect(response.body).toBe('');
    },
  );

  it('una solicitud sin URL tampoco es operativa', async () => {
    const { gateway } = await setup();
    const response = await gateway.handle({
      method: 'POST',
      url: undefined,
      headers: {},
      body: Buffer.alloc(0),
    });
    expect(response.status).toBe(404);
  });
});

describe('tamaño del cuerpo', () => {
  it('acepta hasta 64 KB y rechaza un byte más con 413', async () => {
    expect(MAX_BODY_BYTES).toBe(65_536);
    const { gateway, logs } = await setup();
    const at = (n: number) => ({
      method: 'POST',
      url: '/alexa',
      headers: {},
      body: Buffer.alloc(n),
    });
    // Con 64 KB llega a la verificación, que lo rechaza por la firma (400), no por el tamaño.
    expect((await gateway.handle(at(MAX_BODY_BYTES))).status).toBe(400);
    expect((await gateway.handle(at(MAX_BODY_BYTES + 1))).status).toBe(413);
    expect(logs).toEqual(['400 firma', '413 tamano']);
  });

  it('rechaza por Content-Length sin leer el cuerpo', async () => {
    const { gateway } = await setup();
    const response = gateway.precheck('POST', '/alexa', {
      'content-length': String(MAX_BODY_BYTES + 1),
    });
    expect(response?.status).toBe(413);
    expect(gateway.precheck('POST', '/alexa', { 'content-length': '100' })).toBeUndefined();
  });
});

describe('límite de tasa', () => {
  it('rechaza con 429 lo que pasa del límite y vuelve a atender al pasar la ventana', async () => {
    const { h, post, logs } = await setup({ limit: 3 });
    expect((await post((at) => launch({ at }))).status).toBe(200);
    expect((await post((at) => say('uno', { at }))).status).toBe(200);
    expect((await post((at) => say('dos', { at }))).status).toBe(200);
    const blocked = await post((at) => say('tres', { at }));
    expect(blocked).toEqual({ status: 429, headers: { 'retry-after': '60' }, body: '' });
    expect(await h.drafts().then((d) => d[0]?.fragments.length)).toBe(2);

    h.clock.advance(60_000);
    expect((await post((at) => say('cuatro', { at }))).status).toBe(200);
    expect(logs).toContain('429 tasa');
  });

  it('la ventana es deslizante y lo rechazado no cuenta', () => {
    let now = 0;
    const limiter = new SlidingWindowLimiter(2, 1_000, () => now);
    expect([limiter.allow(), limiter.allow(), limiter.allow()]).toEqual([true, true, false]);
    now = 999;
    expect(limiter.allow()).toBe(false);
    now = 1_000;
    expect(limiter.allow()).toBe(true);
  });
});

describe('rechazos de la verificación', () => {
  it.each([
    ['firma', {}, 0],
    ['tiempo', undefined, 151_000],
  ])('%s: 400 vacío', async (reason, headers, age) => {
    const { gateway, h, logs, stamp } = await setup();
    const body = JSON.stringify(say('hola', { at: stamp() - age }));
    const response = await gateway.handle({
      method: 'POST',
      url: '/alexa',
      headers: headers ?? signedHeaders(body),
      body: Buffer.from(body),
    });
    expect(response).toEqual({ status: 400, headers: {}, body: '' });
    expect(logs).toEqual([`400 ${reason}`]);
    expect(await h.drafts()).toEqual([]);
  });

  it('un fallo interno devuelve 500 sin detalles', async () => {
    const limiter = new SlidingWindowLimiter(10, 1_000);
    const logs: string[] = [];
    const gateway = new Gateway({
      endpoint: {
        process: async (): Promise<EndpointResult> => {
          throw new Error('texto dictado secreto');
        },
      },
      limiter,
      log: (status, reason) => logs.push(`${status} ${reason}`),
    });
    const response = await gateway.handle({
      method: 'POST',
      url: '/alexa',
      headers: {},
      body: Buffer.from('{}'),
    });
    expect(response).toEqual({ status: 500, headers: {}, body: '' });
    expect(logs).toEqual(['500 error']);
  });
});

describe('registros: sin texto dictado, cuerpos ni cabeceras', () => {
  it('solo quedan estados y motivos enumerados', async () => {
    const { post, gateway, logs } = await setup();
    const SECRET = 'contraseña-del-wifi-9981';
    await post((at) => say(`anota ${SECRET}`, { at }));
    await post((at) => launch({ at }), { age: 200_000 });
    await gateway.handle({
      method: 'POST',
      url: '/alexa',
      headers: { 'x-prueba': 'valor-sensible-abc', 'signature-256': 'firma-sensible-xyz' },
      body: Buffer.from(JSON.stringify(say(SECRET))),
    });
    const everything = logs.join('\n');
    expect(logs.length).toBe(3);
    for (const secret of [SECRET, 'valor-sensible-abc', 'firma-sensible-xyz', USER_ID, SKILL_ID]) {
      expect(everything).not.toContain(secret);
    }
    const reasons: GatewayReason[] = ['atendida', 'tiempo', 'firma'];
    expect(logs.map((l) => l.split(' ')[1])).toEqual(reasons);
  });
});

describe('el listener: cuerpos sin Content-Length y fallos', () => {
  it('corta un cuerpo por partes que pasa de 64 KB con 413', async () => {
    vi.useRealTimers();
    const { gateway, logs } = await setup();
    const listener = await startListener(gateway, { port: 0 });
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          {
            host: LISTEN_HOST,
            port: listener.port,
            method: 'POST',
            path: '/alexa',
            headers: { 'transfer-encoding': 'chunked' },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.write('x'.repeat(40_000));
        req.write('x'.repeat(40_000));
        req.end();
      });
      expect(status).toBe(413);
      expect(logs).toContain('413 tamano');
    } finally {
      await listener.close();
    }
  });

  it('un fallo inesperado responde 500 vacío', async () => {
    vi.useRealTimers();
    const broken = {
      precheck: () => undefined,
      tooLarge: () => ({ status: 413, headers: {}, body: '' }),
      handle: async () => {
        throw new Error('texto dictado secreto');
      },
    } as unknown as Gateway;
    const listener = await startListener(broken, { port: 0 });
    try {
      const response = await fetch(`http://${LISTEN_HOST}:${listener.port}/alexa`, {
        method: 'POST',
        body: '{}',
      });
      expect(response.status).toBe(500);
      expect(await response.text()).toBe('');
    } finally {
      await listener.close();
    }
  });
});

describe('el listener real, solo en el bucle local', () => {
  const call = (
    port: number,
    options: { method: string; path: string; body?: string; headers?: Record<string, string> },
  ) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          host: LISTEN_HOST,
          port,
          method: options.method,
          path: options.path,
          headers: options.headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString() }),
          );
        },
      );
      req.on('error', reject);
      req.end(options.body);
    });

  it('escucha en 127.0.0.1, atiende POST /alexa y rechaza el resto', async () => {
    vi.useRealTimers();
    const { gateway } = await setup();
    const listener = await startListener(gateway, { port: 0 });
    try {
      expect(listener.server.address()).toMatchObject({ address: '127.0.0.1' });
      const body = JSON.stringify(launch());
      expect(await call(listener.port, { method: 'POST', path: '/alexa', body })).toMatchObject({
        status: 400, // sin firma
      });
      expect(await call(listener.port, { method: 'GET', path: '/alexa' })).toMatchObject({
        status: 405,
      });
      expect(await call(listener.port, { method: 'POST', path: '/otra', body })).toMatchObject({
        status: 404,
      });
      const big = 'x'.repeat(MAX_BODY_BYTES + 10);
      const huge = await call(listener.port, { method: 'POST', path: '/alexa', body: big }).catch(
        () => ({ status: 413, text: '' }),
      );
      expect(huge.status).toBe(413);
    } finally {
      await listener.close();
    }
  });

  it('atiende una solicitud firmada de punta a punta', async () => {
    vi.useRealTimers();
    const { gateway } = await setup();
    const listener = await startListener(gateway, { port: 0 });
    try {
      const body = JSON.stringify(launch({ at: Date.now() }));
      const response = await call(listener.port, {
        method: 'POST',
        path: '/alexa',
        body,
        headers: Object.fromEntries(
          Object.entries(signedHeaders(body)).map(([k, v]) => [k, String(v)]),
        ),
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text).response.outputSpeech.ssml).toContain('Hola');
    } finally {
      await listener.close();
    }
  });
});
