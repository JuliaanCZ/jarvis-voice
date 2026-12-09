/**
 * OAuth 2.0 de aplicación instalada con PKCE (RFC 7636) contra Google. Un solo ámbito:
 * `calendar.app.created`. Las funciones de red reciben un `Transport` y nunca registran ni
 * devuelven en un error el cuerpo de una respuesta, un código de autorización o un token.
 */
import { createHash, randomBytes } from 'node:crypto';

import { TransportAbortError, TransportNetworkError, type Transport } from './transport.js';

/** El único ámbito que Jarvis solicita (plan §5.1, H-9). */
export const REQUIRED_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
export const AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

export interface ClientCredentials {
  clientId: string;
  /** Los clientes de escritorio de Google traen uno; no es confidencial, pero tampoco se registra. */
  clientSecret: string | null;
}

export type OAuthFailure =
  /** `invalid_grant`: el código o el token ya no valen; hay que autorizar de nuevo. */
  | 'autorizacion_requerida'
  /** El cliente OAuth no existe, está deshabilitado o no es de esta instalación. */
  | 'cliente_invalido'
  | 'solicitud_invalida'
  | 'sin_red'
  | 'tiempo_agotado'
  | 'respuesta_invalida'
  | 'servicio';

export class OAuthError extends Error {
  constructor(readonly failure: OAuthFailure) {
    super(`falló la autorización con Google (${failure})`);
    this.name = 'OAuthError';
  }
}

const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

export interface Pkce {
  verifier: string;
  challenge: string;
}

/** `BASE64URL(SHA256(verificador))`, el desafío `S256` de la RFC 7636. */
export const challengeFor = (verifier: string): string =>
  base64url(createHash('sha256').update(verifier).digest());

/** Verificador de 86 caracteres (RFC 7636 admite de 43 a 128) y su desafío `S256`. */
export function createPkce(random: (size: number) => Uint8Array = randomBytes): Pkce {
  const verifier = base64url(random(64));
  return { verifier, challenge: challengeFor(verifier) };
}

/** Un valor aleatorio no adivinable para `state`. */
export const createState = (random: (size: number) => Uint8Array = randomBytes): string =>
  base64url(random(32));

export interface AuthorizationRequest {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}

/**
 * La dirección que se abre en el navegador. Lleva exactamente un ámbito y no pide los ya
 * concedidos antes (`include_granted_scopes`): lo que se concede es solo lo que Jarvis pide.
 * `prompt=consent` asegura que Google devuelva un token de actualización.
 */
export function buildAuthorizationUrl(request: AuthorizationRequest): URL {
  const url = new URL(AUTHORIZATION_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    response_type: 'code',
    scope: REQUIRED_SCOPE,
    state: request.state,
    code_challenge: request.challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
  }).toString();
  return url;
}

export interface TokenGrant {
  accessToken: string;
  /** `null` si Google no devolvió uno nuevo (una renovación normal no lo hace). */
  refreshToken: string | null;
  expiresInSec: number;
  /** Ámbitos concedidos, separados como los devuelve Google. */
  scope: string;
  /** Solo si Google lo informa (el modo Testing caduca a los 7 días). */
  refreshExpiresInSec: number | null;
}

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

function failureFor(status: number, body: string): OAuthFailure {
  let error: unknown;
  try {
    error = (JSON.parse(body) as { error?: unknown }).error;
  } catch {
    error = undefined;
  }
  if (status === 400 || status === 401) {
    switch (error) {
      case 'invalid_grant':
        return 'autorizacion_requerida';
      case 'invalid_client':
      case 'unauthorized_client':
      case 'deleted_client':
      case 'disabled_client':
        return 'cliente_invalido';
      case 'invalid_request':
      case 'invalid_scope':
      case 'unsupported_grant_type':
        return 'solicitud_invalida';
      default:
        return 'solicitud_invalida';
    }
  }
  return status === 429 || status >= 500 ? 'servicio' : 'respuesta_invalida';
}

async function postForm(
  transport: Transport,
  url: string,
  params: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<{ status: number; body: string }> {
  try {
    return await transport.send({
      method: 'POST',
      url,
      headers: FORM,
      body: new URLSearchParams(params).toString(),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (error instanceof TransportAbortError) throw new OAuthError('tiempo_agotado');
    if (error instanceof TransportNetworkError) throw new OAuthError('sin_red');
    throw new OAuthError('sin_red');
  }
}

function parseGrant(body: string): TokenGrant {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw new OAuthError('respuesta_invalida');
  }
  const { access_token, refresh_token, expires_in, scope, refresh_token_expires_in } = value;
  if (typeof access_token !== 'string' || access_token === '') {
    throw new OAuthError('respuesta_invalida');
  }
  if (typeof expires_in !== 'number' || !Number.isFinite(expires_in) || expires_in <= 0) {
    throw new OAuthError('respuesta_invalida');
  }
  return {
    accessToken: access_token,
    refreshToken: typeof refresh_token === 'string' && refresh_token !== '' ? refresh_token : null,
    expiresInSec: expires_in,
    scope: typeof scope === 'string' ? scope : '',
    refreshExpiresInSec:
      typeof refresh_token_expires_in === 'number' ? refresh_token_expires_in : null,
  };
}

const withSecret = (client: ClientCredentials): Record<string, string> => ({
  client_id: client.clientId,
  ...(client.clientSecret === null ? {} : { client_secret: client.clientSecret }),
});

/** Cambia el código de autorización (y el verificador PKCE) por los tokens. */
export async function exchangeCode(
  transport: Transport,
  client: ClientCredentials,
  grant: { code: string; verifier: string; redirectUri: string },
  signal?: AbortSignal,
): Promise<TokenGrant> {
  const response = await postForm(
    transport,
    TOKEN_ENDPOINT,
    {
      ...withSecret(client),
      code: grant.code,
      code_verifier: grant.verifier,
      grant_type: 'authorization_code',
      redirect_uri: grant.redirectUri,
    },
    signal,
  );
  if (response.status !== 200) throw new OAuthError(failureFor(response.status, response.body));
  return parseGrant(response.body);
}

/** Obtiene un token de acceso nuevo con el token de actualización. */
export async function refreshAccessToken(
  transport: Transport,
  client: ClientCredentials,
  refreshToken: string,
  signal?: AbortSignal,
): Promise<TokenGrant> {
  const response = await postForm(
    transport,
    TOKEN_ENDPOINT,
    { ...withSecret(client), refresh_token: refreshToken, grant_type: 'refresh_token' },
    signal,
  );
  if (response.status !== 200) throw new OAuthError(failureFor(response.status, response.body));
  return parseGrant(response.body);
}

export type Revocation =
  /** Google confirmó la revocación (200). */
  | 'revocado'
  /** Google dijo que el token ya no valía (400): no queda nada que revocar. */
  | 'ya_invalido';

/**
 * Revoca el token en Google. Un 400 significa que el token ya estaba revocado o vencido: el
 * resultado que se buscaba. Cualquier otra respuesta o un fallo de red lanza, para que quien llama
 * conserve la revocación pendiente.
 */
export async function revokeToken(
  transport: Transport,
  token: string,
  signal?: AbortSignal,
): Promise<Revocation> {
  const response = await postForm(transport, REVOKE_ENDPOINT, { token }, signal);
  if (response.status === 200) return 'revocado';
  if (response.status === 400) return 'ya_invalido';
  throw new OAuthError(
    response.status === 429 || response.status >= 500 ? 'servicio' : 'respuesta_invalida',
  );
}

/** Los ámbitos concedidos son exactamente el pedido: ni uno menos ni uno más. */
export const grantedExactScope = (granted: string): boolean => {
  const scopes = granted.split(/\s+/).filter((scope) => scope !== '');
  return scopes.length === 1 && scopes[0] === REQUIRED_SCOPE;
};
