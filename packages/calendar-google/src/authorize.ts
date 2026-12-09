/**
 * La autorización de escritorio completa: abre el navegador del sistema, espera la devolución de
 * llamada en el bucle local, comprueba el ámbito concedido y devuelve los tokens. No guarda nada:
 * quien llama decide cuándo es seguro guardar el acceso.
 */
import { startCallback, StateWindow, DEFAULT_TTL_MS, type CallbackResult } from './callback.js';
import {
  buildAuthorizationUrl,
  createPkce,
  exchangeCode,
  grantedExactScope,
  OAuthError,
  revokeToken,
  type ClientCredentials,
  type OAuthFailure,
  type TokenGrant,
} from './oauth.js';
import type { Transport } from './transport.js';

export type AuthorizeFailure =
  | 'denegado'
  | 'vencido'
  | 'demasiados_intentos'
  | 'cancelado'
  /** Google concedió otros ámbitos además del pedido (o ninguno): no se guarda el acceso. */
  | 'ambito_incorrecto'
  /** Google no devolvió un token de actualización. */
  | 'sin_token_de_actualizacion'
  | OAuthFailure;

export type AuthorizeResult =
  | { ok: true; grant: TokenGrant & { refreshToken: string } }
  | { ok: false; reason: AuthorizeFailure };

export interface AuthorizeDeps {
  transport: Transport;
  client: ClientCredentials;
  clock: { now(): number };
  /** Abre la dirección en el navegador del sistema. Si falla, la persona la abre a mano. */
  openBrowser(url: string): Promise<void>;
  /** Muestra la dirección en la terminal por si el navegador no se abre. */
  announce(url: string): void;
  ttlMs?: number;
  signal?: AbortSignal;
}

/** Revoca lo concedido por error. Si falla, igual no se guarda nada. */
async function discard(deps: AuthorizeDeps, grant: TokenGrant): Promise<void> {
  const token = grant.refreshToken ?? grant.accessToken;
  await revokeToken(deps.transport, token).catch(() => undefined);
}

export async function authorize(deps: AuthorizeDeps): Promise<AuthorizeResult> {
  const pkce = createPkce();
  const window = new StateWindow(deps.clock, deps.ttlMs ?? DEFAULT_TTL_MS);
  const server = await startCallback(window, {
    ...(deps.ttlMs === undefined ? {} : { ttlMs: deps.ttlMs }),
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  try {
    const url = buildAuthorizationUrl({
      clientId: deps.client.clientId,
      redirectUri: server.redirectUri,
      state: window.value,
      challenge: pkce.challenge,
    }).toString();
    deps.announce(url);
    await deps.openBrowser(url).catch(() => undefined);

    const callback: CallbackResult = await server.result;
    if (callback.kind !== 'codigo') return { ok: false, reason: callback.kind };

    let grant: TokenGrant;
    try {
      grant = await exchangeCode(
        deps.transport,
        deps.client,
        { code: callback.code, verifier: pkce.verifier, redirectUri: server.redirectUri },
        deps.signal,
      );
    } catch (error) {
      return { ok: false, reason: error instanceof OAuthError ? error.failure : 'sin_red' };
    }
    // El ámbito se comprueba antes de guardar nada: ni uno de más ni uno de menos.
    if (!grantedExactScope(grant.scope)) {
      await discard(deps, grant);
      return { ok: false, reason: 'ambito_incorrecto' };
    }
    if (grant.refreshToken === null) {
      await discard(deps, grant);
      return { ok: false, reason: 'sin_token_de_actualizacion' };
    }
    return { ok: true, grant: { ...grant, refreshToken: grant.refreshToken } };
  } finally {
    await server.close();
  }
}
