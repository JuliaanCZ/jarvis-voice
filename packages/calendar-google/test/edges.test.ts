import { afterEach, describe, expect, it, vi } from 'vitest';

import { ManualClock } from '../../core/src/index.js';
import { GoogleApi } from '../src/api.js';
import { createCalendar, markerOf, markerText, probeCalendar } from '../src/calendars.js';
import {
  exchangeCode,
  refreshAccessToken,
  revokeToken,
  type ClientCredentials,
} from '../src/oauth.js';
import { RefreshingTokenSource } from '../src/tokens.js';
import {
  assertGoogleUrl,
  fetchTransport,
  MAX_RESPONSE_BYTES,
  TransportAbortError,
  TransportNetworkError,
} from '../src/transport.js';
import { FakeGoogle } from './fake-google.js';

const START = Date.parse('2026-12-14T15:00:00Z');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('transporte real: solo Google, solo HTTPS', () => {
  it.each([
    'http://www.googleapis.com/calendar/v3/calendars',
    'https://ataque.example/calendar/v3',
    'https://www.googleapis.com.ataque.example/',
    'https://www.googleapis.com@ataque.example/',
    'https://www.googleapis.com:8443/calendar/v3',
    'https://accounts.google.com/o/oauth2/v2/auth',
    'ftp://www.googleapis.com/',
  ])('rechaza %s sin enviar nada', async (url) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    expect(() => assertGoogleUrl(url)).toThrow(TransportNetworkError);
    await expect(fetchTransport().send({ method: 'GET', url })).rejects.toBeInstanceOf(
      TransportNetworkError,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('acepta los dos servidores de Google', () => {
    expect(assertGoogleUrl('https://www.googleapis.com/calendar/v3').hostname).toBe(
      'www.googleapis.com',
    );
    expect(assertGoogleUrl('https://oauth2.googleapis.com/token').hostname).toBe(
      'oauth2.googleapis.com',
    );
  });

  it('envía con el método, las cabeceras y el cuerpo, sin seguir redirecciones', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"ok":true}', { status: 201 }));
    vi.stubGlobal('fetch', fetchSpy);
    const signal = new AbortController().signal;
    const response = await fetchTransport().send({
      method: 'POST',
      url: 'https://oauth2.googleapis.com/token',
      headers: { 'content-type': 'x' },
      body: 'a=b',
      signal,
    });
    expect(response).toEqual({ status: 201, body: '{"ok":true}' });
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://oauth2.googleapis.com/token');
    expect(init).toMatchObject({
      method: 'POST',
      body: 'a=b',
      redirect: 'error',
      headers: { 'content-type': 'x' },
      signal,
    });
  });

  it('una solicitud GET sin cuerpo ni cabeceras tampoco falla', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 200 })),
    );
    expect(
      await fetchTransport().send({ method: 'GET', url: 'https://www.googleapis.com/x' }),
    ).toEqual({ status: 200, body: '' });
  });

  it('un corte por plazo o por señal es TransportAbortError; cualquier otro fallo, de red', async () => {
    for (const name of ['AbortError', 'TimeoutError']) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Promise.reject(Object.assign(new Error('x'), { name }))),
      );
      await expect(
        fetchTransport().send({ method: 'GET', url: 'https://www.googleapis.com/x' }),
      ).rejects.toBeInstanceOf(TransportAbortError);
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('fetch failed'))),
    );
    await expect(
      fetchTransport().send({ method: 'GET', url: 'https://www.googleapis.com/x' }),
    ).rejects.toBeInstanceOf(TransportNetworkError);
  });

  it('una respuesta enorme se rechaza, declarada o no', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('x', { headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } }),
      ),
    );
    await expect(
      fetchTransport().send({ method: 'GET', url: 'https://www.googleapis.com/x' }),
    ).rejects.toBeInstanceOf(TransportNetworkError);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('x'.repeat(MAX_RESPONSE_BYTES + 1))),
    );
    await expect(
      fetchTransport().send({ method: 'GET', url: 'https://www.googleapis.com/x' }),
    ).rejects.toBeInstanceOf(TransportNetworkError);
  });

  it('los errores no llevan la URL ni el cuerpo', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('https://x?code=SECRETO'))),
    );
    const error = (await fetchTransport()
      .send({ method: 'POST', url: 'https://oauth2.googleapis.com/token', body: 'code=SECRETO' })
      .catch((e: unknown) => e)) as Error;
    expect(`${error.message}${error.stack}`).not.toContain('SECRETO');
  });
});

const client = (google: FakeGoogle): ClientCredentials => ({
  clientId: google.clientId,
  clientSecret: google.clientSecret,
});

describe('respuestas del servidor OAuth', () => {
  const grant = (google: FakeGoogle) =>
    refreshAccessToken(google, client(google), google.issueRefreshToken('a'));

  it.each([
    [400, 'invalid_client', 'cliente_invalido'],
    [401, 'unauthorized_client', 'cliente_invalido'],
    [400, 'deleted_client', 'cliente_invalido'],
    [400, 'invalid_request', 'solicitud_invalida'],
    [400, 'invalid_scope', 'solicitud_invalida'],
    [400, 'algo_nuevo', 'solicitud_invalida'],
    [400, 'invalid_grant', 'autorizacion_requerida'],
    [429, 'rate', 'servicio'],
    [503, 'backend_error', 'servicio'],
    [302, 'x', 'respuesta_invalida'],
  ] as const)('%i %s → %s', async (status, error, failure) => {
    const google = new FakeGoogle({ now: () => START });
    google.fail('token', { kind: 'status', status, error });
    await expect(grant(google)).rejects.toMatchObject({ failure });
  });

  it('un cuerpo que no es JSON en un error cuenta como solicitud inválida', async () => {
    const google = new FakeGoogle({ now: () => START });
    const send = google.send.bind(google);
    google.send = async (request) => ({ ...(await send(request)), status: 400, body: 'no json' });
    await expect(grant(google)).rejects.toMatchObject({ failure: 'solicitud_invalida' });
  });

  it.each([
    ['no es JSON', 'no json'],
    ['no trae token de acceso', '{"expires_in":3600}'],
    ['trae un token vacío', '{"access_token":"","expires_in":3600}'],
    ['no trae vencimiento', '{"access_token":"x"}'],
    ['trae un vencimiento no válido', '{"access_token":"x","expires_in":-5}'],
  ])('un 200 que %s es una respuesta inválida', async (_name, body) => {
    const google = new FakeGoogle({ now: () => START });
    google.send = async () => ({ status: 200, body });
    await expect(grant(google)).rejects.toMatchObject({ failure: 'respuesta_invalida' });
  });

  it('sin ámbito en la respuesta, el campo queda vacío (se comprueba aparte)', async () => {
    const google = new FakeGoogle({ now: () => START });
    google.send = async () => ({ status: 200, body: '{"access_token":"x","expires_in":60}' });
    expect(await grant(google)).toMatchObject({ scope: '', refreshToken: null });
  });

  it('un corte por plazo y un fallo de red tienen su propio motivo', async () => {
    const google = new FakeGoogle({ now: () => START });
    google.fail('token', { kind: 'hang' });
    const stop = new AbortController();
    const attempt = refreshAccessToken(google, client(google), 'x', stop.signal);
    await vi.waitFor(() => expect(google.count('token')).toBe(1));
    stop.abort();
    await expect(attempt).rejects.toMatchObject({ failure: 'tiempo_agotado' });
    google.fail('token', { kind: 'network' });
    await expect(grant(google)).rejects.toMatchObject({ failure: 'sin_red' });
  });

  it('el canje de un código inexistente es autorización requerida', async () => {
    const google = new FakeGoogle({ now: () => START });
    await expect(
      exchangeCode(google, client(google), { code: 'x', verifier: 'y', redirectUri: 'z' }),
    ).rejects.toMatchObject({ failure: 'autorizacion_requerida' });
  });

  it('revocar con una respuesta inesperada es un error, no un éxito', async () => {
    const google = new FakeGoogle({ now: () => START });
    google.send = async () => ({ status: 418, body: '' });
    await expect(revokeToken(google, 'x')).rejects.toMatchObject({ failure: 'respuesta_invalida' });
  });

  it('un cliente sin secreto no envía client_secret', async () => {
    const google = new FakeGoogle({ now: () => START });
    const bodies: string[] = [];
    const send = google.send.bind(google);
    google.send = async (request) => {
      bodies.push(request.body ?? '');
      return send(request);
    };
    await refreshAccessToken(
      google,
      { clientId: google.clientId, clientSecret: null },
      google.issueRefreshToken('a'),
    ).catch(() => undefined);
    expect(bodies[0]).not.toContain('client_secret');
  });
});

function api(google: FakeGoogle, account = 'a') {
  const clock = new ManualClock(START);
  const refresh = google.issueRefreshToken(account);
  const tokens = new RefreshingTokenSource({
    transport: google,
    client: client(google),
    refreshToken: () => refresh,
    now: () => clock.now(),
    onAuthRequired: () => undefined,
  });
  return new GoogleApi({ transport: google, tokens });
}

describe('crear y comprobar el calendario', () => {
  const spec = { name: 'Jarvis Pruebas', marker: 'a'.repeat(32), timeZone: 'UTC' };

  it('el marcador se escribe y se reconoce en la descripción', () => {
    expect(markerOf(markerText('ab'.repeat(16)))).toBe('ab'.repeat(16));
    expect(markerOf('sin marcador')).toBeNull();
    expect(markerOf('[jv:corto]')).toBeNull();
  });

  it.each([
    [400, undefined, 'rechazado'],
    [404, undefined, 'rechazado'],
    [403, 'forbidden', 'rechazado'],
    [403, 'rateLimitExceeded', 'incierto'],
    [429, undefined, 'incierto'],
    [500, undefined, 'incierto'],
    [401, 'authError', 'autorizacion'],
  ] as const)('crear: %i %s → %s', async (status, reason, kind) => {
    const google = new FakeGoogle({ now: () => START });
    google.fail('calendars.insert', { kind: 'status', status, ...(reason ? { reason } : {}) }, 2);
    expect((await createCalendar(api(google), spec)).kind).toBe(kind);
  });

  it('crear: un 200 sin ID válido, o que no es JSON, es incierto', async () => {
    const google = new FakeGoogle({ now: () => START });
    const send = google.send.bind(google);
    for (const body of ['{"id":5}', 'no json']) {
      google.send = async (request) =>
        request.url.endsWith('/calendars') && request.method === 'POST'
          ? { status: 200, body }
          : send(request);
      expect((await createCalendar(api(google), spec)).kind).toBe('incierto');
    }
  });

  it('crear: sin conexión, no hay respuesta que permita concluir', async () => {
    const google = new FakeGoogle({ now: () => START });
    google.fail('calendars.insert', { kind: 'network' });
    expect((await createCalendar(api(google), spec)).kind).toBe('incierto');
  });

  it('crear: un token revocado es una autorización requerida', async () => {
    const google = new FakeGoogle({ now: () => START });
    const revoked = api(google, 'b');
    google.revokeFromAccount('b');
    expect((await createCalendar(revoked, spec)).kind).toBe('autorizacion');
  });

  it('crear con la señal de quien llama', async () => {
    const google = new FakeGoogle({ now: () => START });
    const stop = new AbortController();
    stop.abort();
    expect((await createCalendar(api(google), spec, stop.signal)).kind).toBe('incierto');
  });

  it.each([
    [404, undefined, 'inaccesible'],
    [403, 'forbidden', 'inaccesible'],
    [403, 'userRateLimitExceeded', 'incierto'],
    [500, undefined, 'incierto'],
    [401, 'authError', 'autorizacion'],
  ] as const)('comprobar: %i %s → %s', async (status, reason, kind) => {
    const google = new FakeGoogle({ now: () => START });
    google.seedCalendar('c', 'a');
    google.fail('calendars.get', { kind: 'status', status, ...(reason ? { reason } : {}) }, 2);
    expect((await probeCalendar(api(google), 'c')).kind).toBe(kind);
  });

  it('comprobar: un 200 de otro calendario o ilegible no sirve', async () => {
    const google = new FakeGoogle({ now: () => START });
    const send = google.send.bind(google);
    for (const body of ['{"id":"otro"}', 'no json']) {
      google.send = async (request) =>
        request.url.includes('/calendars/') ? { status: 200, body } : send(request);
      expect((await probeCalendar(api(google), 'c')).kind).toBe('incierto');
    }
  });

  it('comprobar: sin red, con plazo agotado y con un calendario sin nombre', async () => {
    const google = new FakeGoogle({ now: () => START });
    google.seedCalendar('c', 'a');
    google.fail('calendars.get', { kind: 'network' });
    expect((await probeCalendar(api(google), 'c')).kind).toBe('sin_red');
    const stop = new AbortController();
    stop.abort();
    expect((await probeCalendar(api(google), 'c', stop.signal)).kind).toBe('incierto');
    const send = google.send.bind(google);
    google.send = async (request) =>
      request.url.includes('/calendars/') ? { status: 200, body: '{"id":"c"}' } : send(request);
    expect(await probeCalendar(api(google), 'c')).toEqual({
      kind: 'accesible',
      name: '',
      description: '',
    });
  });
});
