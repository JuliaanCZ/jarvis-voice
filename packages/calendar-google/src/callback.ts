/**
 * La devolución de llamada de OAuth: un servidor temporal en `127.0.0.1`, en un puerto que elige
 * el sistema, que vive solo mientras dura la autorización. No usa Funnel ni ninguna otra vía de
 * acceso desde fuera del equipo.
 *
 * Solo atiende `GET /callback` con el `state` de la solicitud en curso, una sola vez y dentro de la
 * ventana de tiempo. Cualquier otra cosa recibe una respuesta fija que no refleja lo recibido y no
 * gasta el `state`. Tras unos pocos intentos inválidos, la autorización se cancela.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';

import { createState } from './oauth.js';

export const LISTEN_HOST = '127.0.0.1';
export const CALLBACK_PATH = '/callback';
/** Lo que tiene la persona para completar el consentimiento en el navegador. */
export const DEFAULT_TTL_MS = 5 * 60_000;
export const MAX_INVALID_ATTEMPTS = 5;
const MAX_CODE_CHARS = 2048;

export type StateCheck = 'ok' | 'invalido' | 'vencido' | 'usado';

/** Un `state` de un solo uso con caducidad. */
export class StateWindow {
  readonly value: string;
  readonly expiresAt: number;
  #used = false;

  constructor(
    private readonly clock: { now(): number },
    ttlMs: number = DEFAULT_TTL_MS,
    random: (size: number) => Uint8Array = randomBytes,
  ) {
    this.value = createState(random);
    this.expiresAt = clock.now() + ttlMs;
  }

  /** Solo `ok` gasta el `state`: un valor erróneo no cierra la ventana a quien sí lo tiene. */
  check(candidate: string | null): StateCheck {
    if (this.#used) return 'usado';
    if (this.clock.now() > this.expiresAt) return 'vencido';
    if (candidate === null) return 'invalido';
    const a = Buffer.from(candidate);
    const b = Buffer.from(this.value);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return 'invalido';
    this.#used = true;
    return 'ok';
  }
}

export type CallbackResult =
  | { kind: 'codigo'; code: string }
  /** La persona no autorizó (o Google devolvió un error): solo el código enumerado. */
  | { kind: 'denegado'; error: string }
  | { kind: 'vencido' }
  | { kind: 'demasiados_intentos' }
  | { kind: 'cancelado' };

export interface CallbackServer {
  /** `http://127.0.0.1:<puerto>/callback`: es el `redirect_uri` de la solicitud. */
  redirectUri: string;
  result: Promise<CallbackResult>;
  close(): Promise<void>;
}

const PAGES = {
  ok: 'Jarvis recibió la autorización. Ya puedes cerrar esta pestaña y volver a la terminal.',
  denied: 'La autorización no se completó. Puedes cerrar esta pestaña y volver a la terminal.',
  invalid: 'Solicitud no válida.',
} as const;

const page = (message: string): string =>
  `<!doctype html><html lang="es"><meta charset="utf-8"><title>Jarvis</title><p>${message}</p></html>`;

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'",
  'x-content-type-options': 'nosniff',
} as const;

/** El código enumerado de un error de OAuth: solo letras y guiones bajos, con tope. */
const safeError = (value: string | null): string =>
  value !== null && /^[a-z_]{1,40}$/.test(value) ? value : 'error';

export async function startCallback(
  window: StateWindow,
  options: { ttlMs?: number; maxInvalid?: number; signal?: AbortSignal } = {},
): Promise<CallbackServer> {
  let finish!: (result: CallbackResult) => void;
  const result = new Promise<CallbackResult>((resolve) => (finish = resolve));
  let invalid = 0;
  let port = 0;

  const server: Server = createServer((request, response) => {
    const reply = (status: number, message: string, extra: Record<string, string> = {}) => {
      response.writeHead(status, { ...HEADERS, ...extra });
      response.end(page(message));
    };
    // Solo el nombre exacto del bucle local: ningún nombre de equipo ni de otro dominio.
    if (request.headers.host !== `${LISTEN_HOST}:${port}`) return reply(400, PAGES.invalid);
    const url = new URL(request.url ?? '/', `http://${LISTEN_HOST}:${port}`);
    if (url.pathname !== CALLBACK_PATH) return reply(404, PAGES.invalid);
    if (request.method !== 'GET') return reply(405, PAGES.invalid, { allow: 'GET' });

    const verdict = window.check(url.searchParams.get('state'));
    if (verdict !== 'ok') {
      reply(400, PAGES.invalid);
      if (verdict === 'vencido') finish({ kind: 'vencido' });
      else if (
        verdict === 'invalido' &&
        (invalid += 1) >= (options.maxInvalid ?? MAX_INVALID_ATTEMPTS)
      ) {
        finish({ kind: 'demasiados_intentos' });
      }
      return;
    }
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    if (error !== null) {
      reply(200, PAGES.denied);
      finish({ kind: 'denegado', error: safeError(error) });
    } else if (code !== null && code.length > 0 && code.length <= MAX_CODE_CHARS) {
      reply(200, PAGES.ok);
      finish({ kind: 'codigo', code });
    } else {
      reply(400, PAGES.invalid);
      finish({ kind: 'denegado', error: 'error' });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: LISTEN_HOST, port: 0 }, resolve);
  });
  const address = server.address();
  port = typeof address === 'object' && address !== null ? address.port : 0;

  const timer = setTimeout(() => finish({ kind: 'vencido' }), options.ttlMs ?? DEFAULT_TTL_MS);
  const onAbort = () => finish({ kind: 'cancelado' });
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) onAbort();

  return {
    redirectUri: `http://${LISTEN_HOST}:${port}${CALLBACK_PATH}`,
    result,
    close: () =>
      new Promise<void>((resolve) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
