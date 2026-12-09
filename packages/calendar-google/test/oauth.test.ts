import { request as httpRequest } from 'node:http';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ManualClock } from '../../core/src/index.js';
import { authorize } from '../src/authorize.js';
import { startCallback, StateWindow } from '../src/callback.js';
import { parseClientFile, readClientFile } from '../src/client-file.js';
import {
  buildAuthorizationUrl,
  challengeFor,
  createPkce,
  exchangeCode,
  REQUIRED_SCOPE,
  refreshAccessToken,
  revokeToken,
} from '../src/oauth.js';
import { FakeGoogle, SCOPE } from './fake-google.js';

const START = Date.parse('2026-12-14T15:00:00Z');
const clientOf = (google: FakeGoogle) => ({
  clientId: google.clientId,
  clientSecret: google.clientSecret,
});

afterEach(() => vi.useRealTimers());

describe('PKCE y la dirección de autorización', () => {
  it('el desafío es BASE64URL(SHA256(verificador)): vector de la RFC 7636, apéndice B', () => {
    expect(challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('el verificador cumple los límites de la RFC y no se repite', () => {
    const a = createPkce();
    const b = createPkce();
    expect(a.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.challenge).toBe(challengeFor(a.verifier));
    expect(a.challenge).not.toBe(a.verifier);
  });

  it('la dirección lleva exactamente un ámbito y los parámetros esperados', () => {
    const url = buildAuthorizationUrl({
      clientId: 'cliente.apps.googleusercontent.com',
      redirectUri: 'http://127.0.0.1:5555/callback',
      state: 'estado',
      challenge: 'desafio',
    });
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const params = url.searchParams;
    expect(params.getAll('scope')).toEqual([REQUIRED_SCOPE]);
    expect(REQUIRED_SCOPE).toBe('https://www.googleapis.com/auth/calendar.app.created');
    expect(params.get('scope')?.includes(' ')).toBe(false);
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toBe('desafio');
    expect(params.get('response_type')).toBe('code');
    expect(params.get('access_type')).toBe('offline');
    expect(params.get('prompt')).toBe('consent');
    expect(params.get('state')).toBe('estado');
    expect(params.get('redirect_uri')).toBe('http://127.0.0.1:5555/callback');
    // No se piden los ámbitos que se hubieran concedido antes.
    expect(params.has('include_granted_scopes')).toBe(false);
    expect(url.toString()).not.toContain('openid');
    expect(url.toString()).not.toContain('email');
  });
});

describe('StateWindow', () => {
  it('acepta el estado correcto una sola vez', () => {
    const window = new StateWindow(new ManualClock(START));
    expect(window.check(window.value)).toBe('ok');
    expect(window.check(window.value)).toBe('usado');
  });

  it('un valor erróneo no gasta el estado', () => {
    const window = new StateWindow(new ManualClock(START));
    expect(window.check('otro')).toBe('invalido');
    expect(window.check(null)).toBe('invalido');
    expect(window.check(`${window.value}x`)).toBe('invalido');
    expect(window.check(window.value)).toBe('ok');
  });

  it('caduca con la ventana', () => {
    const clock = new ManualClock(START);
    const window = new StateWindow(clock, 1000);
    clock.advance(1000);
    expect(window.check(window.value)).toBe('ok');
    const late = new StateWindow(clock, 1000);
    clock.advance(1001);
    expect(late.check(late.value)).toBe('vencido');
  });

  it('cada ventana tiene un estado distinto', () => {
    const clock = new ManualClock(START);
    expect(new StateWindow(clock).value).not.toBe(new StateWindow(clock).value);
  });
});

/** Una solicitud con el encabezado Host a voluntad. */
function rawGet(port: number, path: string, host: string, method = 'GET') {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>(
    (resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port, path, method, headers: { host } },
        (res) => {
          let body = '';
          res.on('data', (chunk) => (body += String(chunk)));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, body, headers: { ...res.headers } }),
          );
        },
      );
      req.on('error', reject);
      req.end();
    },
  );
}

describe('callback temporal en 127.0.0.1', () => {
  const open = async (ttlMs = 5 * 60_000) => {
    const clock = { now: () => Date.now() };
    const window = new StateWindow(clock, ttlMs);
    const server = await startCallback(window, { ttlMs });
    const port = Number(new URL(server.redirectUri).port);
    return { window, server, port };
  };
  const hit = (port: number, query: string, path = '/callback') =>
    fetch(`http://127.0.0.1:${port}${path}?${query}`);

  it('usa el bucle local y un puerto que elige el sistema', async () => {
    const a = await open();
    const b = await open();
    try {
      const urlA = new URL(a.server.redirectUri);
      expect(urlA.hostname).toBe('127.0.0.1');
      expect(urlA.pathname).toBe('/callback');
      expect(Number(urlA.port)).toBeGreaterThan(1023);
      expect(urlA.port).not.toBe(new URL(b.server.redirectUri).port);
    } finally {
      await a.server.close();
      await b.server.close();
    }
  });

  it('acepta solo el estado válido, una vez, y entrega el código', async () => {
    const { window, server, port } = await open();
    try {
      const wrong = await hit(port, 'state=otro&code=robado');
      expect(wrong.status).toBe(400);
      const ok = await hit(port, `state=${window.value}&code=4%2Fabc`);
      expect(ok.status).toBe(200);
      expect(await server.result).toEqual({ kind: 'codigo', code: '4/abc' });
      // El estado ya se usó: una segunda llamada con el mismo valor no sirve.
      expect((await hit(port, `state=${window.value}&code=otro`)).status).toBe(400);
    } finally {
      await server.close();
    }
  });

  it('las respuestas no reflejan lo recibido y llevan cabeceras de protección', async () => {
    const { server, port } = await open();
    try {
      const response = await hit(port, 'state=%3Cscript%3Ealert(1)%3C%2Fscript%3E&code=%3Cb%3E');
      const text = await response.text();
      expect(text).not.toContain('script');
      expect(text).not.toContain('<b>');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('content-security-policy')).toBe("default-src 'none'");
    } finally {
      await server.close();
    }
  });

  it('otra ruta es 404, otro método es 405 y un Host ajeno es 400, sin gastar el estado', async () => {
    const { window, server, port } = await open();
    try {
      expect((await hit(port, `state=${window.value}&code=x`, '/otra')).status).toBe(404);
      const post = await rawGet(port, '/callback', `127.0.0.1:${port}`, 'POST');
      expect(post.status).toBe(405);
      expect(post.headers['allow']).toBe('GET');
      const foreign = await rawGet(
        port,
        `/callback?state=${window.value}&code=x`,
        'ataque.example.com',
      );
      expect(foreign.status).toBe(400);
      const localhost = await rawGet(
        port,
        `/callback?state=${window.value}&code=x`,
        `localhost:${port}`,
      );
      expect(localhost.status).toBe(400);
      // Nada de lo anterior gastó el estado.
      expect((await hit(port, `state=${window.value}&code=bueno`)).status).toBe(200);
      expect(await server.result).toEqual({ kind: 'codigo', code: 'bueno' });
    } finally {
      await server.close();
    }
  });

  it('si la persona no autoriza, entrega solo el código del error', async () => {
    const { window, server, port } = await open();
    try {
      await hit(port, `state=${window.value}&error=access_denied`);
      expect(await server.result).toEqual({ kind: 'denegado', error: 'access_denied' });
    } finally {
      await server.close();
    }
  });

  it('un error con forma rara se reduce a un valor fijo', async () => {
    const { window, server, port } = await open();
    try {
      await hit(port, `state=${window.value}&error=${encodeURIComponent('<x> secreto 123')}`);
      expect(await server.result).toEqual({ kind: 'denegado', error: 'error' });
    } finally {
      await server.close();
    }
  });

  it('un código vacío o enorme no vale', async () => {
    const { window, server, port } = await open();
    try {
      expect((await hit(port, `state=${window.value}&code=${'a'.repeat(3000)}`)).status).toBe(400);
      expect(await server.result).toEqual({ kind: 'denegado', error: 'error' });
    } finally {
      await server.close();
    }
  });

  it('tras cinco intentos con un estado inválido, la autorización se cancela', async () => {
    const { server, port } = await open();
    try {
      for (let i = 0; i < 5; i += 1) await hit(port, `state=falso${i}&code=x`);
      expect(await server.result).toEqual({ kind: 'demasiados_intentos' });
    } finally {
      await server.close();
    }
  });

  it('vence con la ventana de tiempo y el puerto se cierra', async () => {
    vi.useFakeTimers();
    const { server, port } = await open(1000);
    const result = server.result;
    await vi.advanceTimersByTimeAsync(1001);
    expect(await result).toEqual({ kind: 'vencido' });
    await server.close();
    vi.useRealTimers();
    await expect(hit(port, 'state=x')).rejects.toThrow();
  });

  it('un estado correcto fuera de la ventana no vale', async () => {
    vi.useFakeTimers();
    const { window, server, port } = await open(1000);
    vi.setSystemTime(Date.now() + 1500);
    const response = await hit(port, `state=${window.value}&code=tarde`);
    expect(response.status).toBe(400);
    expect(await server.result).toEqual({ kind: 'vencido' });
    await server.close();
  });

  it('se cancela con la señal', async () => {
    const stop = new AbortController();
    const window = new StateWindow({ now: () => Date.now() });
    const server = await startCallback(window, { signal: stop.signal });
    stop.abort();
    expect(await server.result).toEqual({ kind: 'cancelado' });
    await server.close();
  });
});

describe('autorización completa con Google simulado', () => {
  /** El navegador de la persona: autoriza en Google y vuelve a la dirección local. */
  function browser(
    google: FakeGoogle,
    behaviour: 'autoriza' | 'niega' | 'estado-falso-antes' = 'autoriza',
  ) {
    return async (authorizationUrl: string) => {
      const redirect = new URL(new URL(authorizationUrl).searchParams.get('redirect_uri')!);
      const state = new URL(authorizationUrl).searchParams.get('state')!;
      if (behaviour === 'niega') {
        redirect.search = new URLSearchParams({ error: 'access_denied', state }).toString();
      } else {
        const code = google.consent(authorizationUrl, { id: 'cuenta-1' });
        if (behaviour === 'estado-falso-antes') {
          const forged = new URL(redirect);
          forged.search = new URLSearchParams({ code: 'falso', state: 'inventado' }).toString();
          await fetch(forged);
        }
        redirect.search = new URLSearchParams({ code, state }).toString();
      }
      await fetch(redirect);
    };
  }

  const deps = (google: FakeGoogle, open: (url: string) => Promise<void>) => ({
    transport: google,
    client: clientOf(google),
    clock: { now: () => Date.now() },
    openBrowser: open,
    announce: () => undefined,
  });

  it('devuelve los tokens y comprueba PKCE y ámbito', async () => {
    const google = new FakeGoogle({ now: () => Date.now() });
    const result = await authorize(deps(google, browser(google)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.grant.refreshToken).toMatch(/^refresco-/);
    expect(result.grant.scope).toBe(SCOPE);
    expect(google.count('token')).toBe(1);
    expect(google.requests.every((r) => r.host === 'oauth2.googleapis.com')).toBe(true);
  });

  it('un intento con otro estado antes no impide completar la autorización', async () => {
    const google = new FakeGoogle({ now: () => Date.now() });
    const result = await authorize(deps(google, browser(google, 'estado-falso-antes')));
    expect(result.ok).toBe(true);
    expect(google.count('token')).toBe(1);
  });

  it('si la persona niega, no se pide ningún token', async () => {
    const google = new FakeGoogle({ now: () => Date.now() });
    expect(await authorize(deps(google, browser(google, 'niega')))).toEqual({
      ok: false,
      reason: 'denegado',
    });
    expect(google.count('token')).toBe(0);
  });

  it('un código ya usado o un verificador distinto no sirven (PKCE)', async () => {
    const google = new FakeGoogle({ now: () => Date.now() });
    const url = buildAuthorizationUrl({
      clientId: google.clientId,
      redirectUri: 'http://127.0.0.1:1/callback',
      state: 's',
      challenge: createPkce().challenge,
    });
    const code = google.consent(url, { id: 'cuenta-1' });
    await expect(
      exchangeCode(google, clientOf(google), {
        code,
        verifier: createPkce().verifier,
        redirectUri: 'http://127.0.0.1:1/callback',
      }),
    ).rejects.toMatchObject({ failure: 'autorizacion_requerida' });
    // El código se gasta al primer intento, sea cual sea el resultado.
    await expect(
      exchangeCode(google, clientOf(google), {
        code,
        verifier: 'x',
        redirectUri: 'http://127.0.0.1:1/callback',
      }),
    ).rejects.toMatchObject({ failure: 'autorizacion_requerida' });
  });

  it('si Google concede otro ámbito además del pedido, no se guarda y se revoca', async () => {
    const google = new FakeGoogle({ now: () => Date.now() });
    google.grantedScope = `${SCOPE} https://www.googleapis.com/auth/calendar.readonly`;
    expect(await authorize(deps(google, browser(google)))).toEqual({
      ok: false,
      reason: 'ambito_incorrecto',
    });
    expect(google.count('revoke')).toBe(1);
  });

  it('si Google concede un ámbito distinto, tampoco', async () => {
    const google = new FakeGoogle({ now: () => Date.now() });
    google.grantedScope = 'https://www.googleapis.com/auth/calendar';
    expect((await authorize(deps(google, browser(google)))).ok).toBe(false);
    expect(google.count('revoke')).toBe(1);
  });

  it('sin token de actualización no hay acceso que guardar', async () => {
    const google = new FakeGoogle({ now: () => Date.now() });
    google.omitRefreshToken = true;
    expect(await authorize(deps(google, browser(google)))).toEqual({
      ok: false,
      reason: 'sin_token_de_actualizacion',
    });
    expect(google.count('revoke')).toBe(1);
  });

  it('si el navegador no se abre, la dirección se muestra igual y la ventana vence', async () => {
    vi.useFakeTimers();
    const google = new FakeGoogle({ now: () => Date.now() });
    const shown: string[] = [];
    const attempt = authorize({
      ...deps(google, async () => {
        throw new Error('sin navegador');
      }),
      announce: (url) => shown.push(url),
      ttlMs: 2000,
    });
    await vi.advanceTimersByTimeAsync(2001);
    expect(await attempt).toEqual({ ok: false, reason: 'vencido' });
    expect(shown).toHaveLength(1);
    expect(new URL(shown[0]!).searchParams.getAll('scope')).toEqual([REQUIRED_SCOPE]);
    expect(google.count('token')).toBe(0);
  });

  it('el puerto del callback queda cerrado al terminar', async () => {
    const google = new FakeGoogle({ now: () => Date.now() });
    let redirect = '';
    await authorize(
      deps(google, async (url) => {
        redirect = new URL(url).searchParams.get('redirect_uri')!;
        await browser(google)(url);
      }),
    );
    await expect(fetch(redirect)).rejects.toThrow();
  });
});

describe('renovar y revocar', () => {
  it('renovar devuelve un token sin tocar el ámbito ni el token de actualización', async () => {
    const google = new FakeGoogle({ now: () => START });
    const refresh = google.issueRefreshToken('cuenta-1');
    const grant = await refreshAccessToken(google, clientOf(google), refresh);
    expect(grant).toMatchObject({ scope: SCOPE, refreshToken: null });
  });

  it('revocar: 200 es revocado; 400 es que ya no valía; el resto, un error', async () => {
    const google = new FakeGoogle({ now: () => START });
    const refresh = google.issueRefreshToken('cuenta-1');
    expect(await revokeToken(google, refresh)).toBe('revocado');
    expect(await revokeToken(google, refresh)).toBe('ya_invalido');
    google.fail('revoke', { kind: 'status', status: 503, error: 'backend_error' });
    await expect(revokeToken(google, refresh)).rejects.toMatchObject({ failure: 'servicio' });
    google.fail('revoke', { kind: 'network' });
    await expect(revokeToken(google, refresh)).rejects.toMatchObject({ failure: 'sin_red' });
  });

  it('un token revocado ya no renueva', async () => {
    const google = new FakeGoogle({ now: () => START });
    const refresh = google.issueRefreshToken('cuenta-1');
    await revokeToken(google, refresh);
    await expect(refreshAccessToken(google, clientOf(google), refresh)).rejects.toMatchObject({
      failure: 'autorizacion_requerida',
    });
  });
});

describe('archivo de cliente OAuth', () => {
  const valid = (extra: object = {}) =>
    JSON.stringify({
      installed: {
        client_id: '123-abc.apps.googleusercontent.com',
        client_secret: 'GOCSPX-sintetico',
        token_uri: 'https://oauth2.googleapis.com/token',
        redirect_uris: ['http://localhost'],
        ...extra,
      },
    });

  it('lee un cliente de escritorio', () => {
    expect(parseClientFile(valid())).toEqual({
      clientId: '123-abc.apps.googleusercontent.com',
      clientSecret: 'GOCSPX-sintetico',
    });
    expect(parseClientFile(valid({ client_secret: undefined })).clientSecret).toBeNull();
  });

  it.each([
    ['no es JSON', 'esto no es json', 'no_legible'],
    ['es de aplicación web', JSON.stringify({ web: { client_id: 'x' } }), 'no_es_de_escritorio'],
    ['sin client_id válido', valid({ client_id: 'otro' }), 'incompleto'],
    [
      'con un servidor de tokens ajeno',
      valid({ token_uri: 'https://ataque.example/token' }),
      'servidor_ajeno',
    ],
  ])('rechaza un archivo que %s', (_name, text, problem) => {
    expect(() => parseClientFile(text)).toThrowError(
      expect.objectContaining({ problem }) as unknown as Error,
    );
  });

  it('el error no repite el contenido del archivo', () => {
    try {
      parseClientFile(valid({ client_id: 'GOCSPX-no-debe-salir' }));
    } catch (error) {
      expect((error as Error).message).not.toContain('GOCSPX');
    }
  });

  it('un archivo ausente se distingue de uno ilegible', () => {
    expect(() => readClientFile('no-existe-nunca.json')).toThrowError(
      expect.objectContaining({ problem: 'no_existe' }) as unknown as Error,
    );
  });
});
