/**
 * Google simulado: el servidor OAuth y la parte de Calendar API v3 que usa Jarvis, como un
 * `Transport`. Todo es sintético (clientes, cuentas, códigos y tokens) y no hay red.
 *
 * Reproduce lo que importa para la seguridad: PKCE `S256`, token de acceso con vencimiento, 401
 * con un token vencido, ámbito `calendar.app.created` (sin `calendarList`), 409 por un identificador
 * repetido (también tras cancelar), eventos `cancelled` casi vacíos, páginas cortas con
 * `nextPageToken` y fallos inyectables por ruta: respuesta perdida después de aplicar, solicitud
 * que nunca responde y solicitud retenida hasta que la prueba la libere.
 */
import { createHash } from 'node:crypto';

import {
  TransportAbortError,
  TransportNetworkError,
  type HttpRequest,
  type HttpResponse,
  type Transport,
} from '../src/transport.js';

export type Route =
  | 'token'
  | 'revoke'
  | 'calendars.insert'
  | 'calendars.get'
  | 'events.insert'
  | 'events.get'
  | 'events.list'
  | 'calendarList';

export interface Recorded {
  route: Route | 'desconocida';
  method: string;
  host: string;
  path: string;
  /** Parámetros de la URL (nunca el cuerpo). */
  query: Record<string, string>;
  /** `true` si traía un token de acceso. */
  authorized: boolean;
}

export type Effect =
  /** Responde este estado de error (con la razón de Google) sin aplicar nada. */
  | { kind: 'status'; status: number; reason?: string; error?: string }
  /** Aplica el cambio y después pierde la respuesta: la conexión se corta. */
  | { kind: 'lose' }
  /** Aplica el cambio (si `apply`) y no responde nunca: solo termina cuando se corta la solicitud. */
  | { kind: 'hang'; apply?: boolean }
  /** No hay conexión: no llega nada. */
  | { kind: 'network' };

interface Armed {
  route: Route;
  effect: Effect;
  left: number;
}

interface Account {
  id: string;
}

interface Calendar {
  id: string;
  summary: string;
  description: string;
  timeZone: string;
  owner: string;
  clientId: string;
}

type Resource = Record<string, unknown> & { id: string; status: string };

interface RefreshRecord {
  clientId: string;
  account: string;
  scope: string;
}

export interface FakeGoogleOptions {
  now(): number;
  clientId?: string;
  clientSecret?: string;
  /** Eventos por página como máximo. */
  pageSize?: number;
}

/** Una retención: la solicitud espera en la ruta hasta `release()`. */
export interface Hold {
  /** Se cumple cuando la solicitud ya llegó a la ruta. */
  reached: Promise<void>;
  release(): void;
}

export const DEFAULT_CLIENT_ID = '000000000000-fake.apps.googleusercontent.com';
export const DEFAULT_CLIENT_SECRET = 'GOCSPX-sintetico-no-es-un-secreto';
export const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
const EVENT_ID = /^[0-9a-v]{5,1024}$/;

const json = (status: number, value: unknown): HttpResponse => ({
  status,
  body: JSON.stringify(value),
});

const apiError = (status: number, reason: string): HttpResponse =>
  json(status, {
    error: { code: status, message: 'mensaje sintético', errors: [{ domain: 'global', reason }] },
  });

const oauthError = (status: number, error: string): HttpResponse => json(status, { error });

export class FakeGoogle implements Transport {
  readonly requests: Recorded[] = [];
  readonly clientId: string;
  readonly clientSecret: string;
  readonly #now: () => number;
  readonly #pageSize: number;
  #armed: Armed[] = [];
  #holds = new Map<Route, { open: Promise<void>; reach: () => void }>();
  #counter = 0;

  /** Códigos de autorización emitidos y a qué petición pertenecen. */
  readonly #codes = new Map<
    string,
    { challenge: string; redirectUri: string; account: string; scope: string }
  >();
  readonly #refresh = new Map<string, RefreshRecord>();
  readonly #access = new Map<string, { refresh: string; expiresAt: number; scope: string }>();
  readonly #calendars = new Map<string, Calendar>();
  readonly #events = new Map<string, Resource>();
  /** Si es `true`, el siguiente token de actualización devuelto no se acepta (revocado). */
  readonly #revoked = new Set<string>();
  /** Cuánto dura un token de acceso. */
  accessLifetimeSec = 3600;
  /** Si no es `null`, las respuestas de token anuncian este vencimiento (modo Testing). */
  refreshLifetimeSec: number | null = null;
  /** El canje del código no devuelve un token de actualización. */
  omitRefreshToken = false;
  /** La primera página de una lista viene vacía, pero con `nextPageToken`. */
  emptyFirstPage = false;
  /** El ámbito que devuelve Google al canjear un código (para probar ámbitos de más). */
  grantedScope: string = SCOPE;

  constructor(options: FakeGoogleOptions) {
    this.#now = options.now;
    this.clientId = options.clientId ?? DEFAULT_CLIENT_ID;
    this.clientSecret = options.clientSecret ?? DEFAULT_CLIENT_SECRET;
    this.#pageSize = options.pageSize ?? 250;
  }

  /* ---------- lo que hace la persona en el navegador ---------- */

  /** El usuario autoriza: devuelve el código que Google enviaría a la dirección de retorno. */
  consent(authorizationUrl: URL | string, account: Account): string {
    const url = new URL(authorizationUrl);
    const p = url.searchParams;
    if (p.get('client_id') !== this.clientId) throw new Error('cliente desconocido');
    if (p.get('code_challenge_method') !== 'S256') throw new Error('PKCE S256 obligatorio');
    const code = `codigo-${(this.#counter += 1)}`;
    this.#codes.set(code, {
      challenge: p.get('code_challenge') ?? '',
      redirectUri: p.get('redirect_uri') ?? '',
      account: account.id,
      scope: p.get('scope') ?? '',
    });
    return code;
  }

  /** La persona retira el acceso desde su cuenta de Google. */
  revokeFromAccount(account: string): void {
    for (const [token, record] of this.#refresh) {
      if (record.account === account) this.#revoked.add(token);
    }
  }

  /* ---------- fallos y retenciones ---------- */

  /** Arma un fallo para las próximas `times` llamadas a esa ruta. */
  fail(route: Route, effect: Effect, times = 1): void {
    this.#armed.push({ route, effect, left: times });
  }

  clearFaults(): void {
    this.#armed = [];
  }

  /** Retiene las solicitudes de esa ruta hasta que la prueba las libere. */
  hold(route: Route): Hold {
    let reach!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    const open = new Promise<void>((resolve) => (release = resolve));
    this.#holds.set(route, { open, reach });
    return { reached, release };
  }

  /* ---------- inspección ---------- */

  count(route: Route): number {
    return this.requests.filter((request) => request.route === route).length;
  }

  event(calendarId: string, eventId: string): Resource | undefined {
    return this.#events.get(`${calendarId}\u0000${eventId}`);
  }

  calendar(calendarId: string): Calendar | undefined {
    return this.#calendars.get(calendarId);
  }

  calendarIds(): string[] {
    return [...this.#calendars.keys()];
  }

  /** Lo que hace la persona al borrar el evento desde Google Calendar. */
  deleteEvent(calendarId: string, eventId: string): void {
    const key = `${calendarId}\u0000${eventId}`;
    const event = this.#events.get(key);
    if (!event) throw new Error('no existe ese evento');
    this.#events.set(key, {
      id: eventId,
      status: 'cancelled',
      etag: this.#etag(),
      kind: 'calendar#event',
    });
  }

  /** Un calendario con ese identificador, creado por esta cuenta y este cliente. */
  seedCalendar(id: string, account: string, description = ''): void {
    this.#calendars.set(id, {
      id,
      summary: id,
      description,
      timeZone: 'UTC',
      owner: account,
      clientId: this.clientId,
    });
  }

  /** Un token de actualización de esa cuenta, sin pasar por el navegador. */
  issueRefreshToken(account: string, scope: string = this.grantedScope): string {
    const token = `refresco-${(this.#counter += 1)}`;
    this.#refresh.set(token, { clientId: this.clientId, account, scope });
    return token;
  }

  /** Quita un calendario (la persona lo borró, o es de otra cuenta). */
  dropCalendar(calendarId: string): void {
    this.#calendars.delete(calendarId);
  }

  /** Crea un calendario como si una llamada anterior hubiera tenido éxito sin que se supiera. */
  createCalendarSilently(account: string, summary: string, description: string): string {
    const id = `cal${(this.#counter += 1)}@group.calendar.google.com`;
    this.#calendars.set(id, {
      id,
      summary,
      description,
      timeZone: 'UTC',
      owner: account,
      clientId: this.clientId,
    });
    return id;
  }

  /** Todos los eventos, también los cancelados. */
  allEvents(calendarId: string): Resource[] {
    return [...this.#events.entries()]
      .filter(([key]) => key.startsWith(`${calendarId}\u0000`))
      .map(([, value]) => structuredClone(value));
  }

  /* ---------- transporte ---------- */

  async send(request: HttpRequest): Promise<HttpResponse> {
    const url = new URL(request.url);
    const route = this.#route(request.method, url);
    const query = Object.fromEntries(url.searchParams);
    this.requests.push({
      route,
      method: request.method,
      host: url.hostname,
      path: url.pathname,
      query,
      authorized: (request.headers?.['authorization'] ?? '') !== '',
    });
    if (route === 'desconocida') return apiError(404, 'notFound');

    const held = this.#holds.get(route);
    if (held) {
      held.reach();
      await held.open;
      this.#holds.delete(route);
    }
    if (request.signal?.aborted) throw new TransportAbortError();

    const armed = this.#take(route);
    if (armed?.kind === 'status') {
      return armed.error
        ? oauthError(armed.status, armed.error)
        : apiError(armed.status, armed.reason ?? 'backendError');
    }
    if (armed?.kind === 'network') throw new TransportNetworkError();

    const applies = !(armed?.kind === 'hang' && armed.apply === false);
    const response = applies ? this.#handle(route, request, url) : undefined;
    if (armed?.kind === 'lose') throw new TransportNetworkError();
    if (armed?.kind === 'hang') {
      await new Promise<never>((_, reject) => {
        const stop = () => reject(new TransportAbortError());
        if (request.signal?.aborted) stop();
        else request.signal?.addEventListener('abort', stop, { once: true });
      });
    }
    return response!;
  }

  #take(route: Route): Effect | undefined {
    const index = this.#armed.findIndex((armed) => armed.route === route);
    const armed = this.#armed[index];
    if (!armed) return undefined;
    armed.left -= 1;
    if (armed.left <= 0) this.#armed.splice(index, 1);
    return armed.effect;
  }

  #route(method: string, url: URL): Route | 'desconocida' {
    const { hostname, pathname } = url;
    if (hostname === 'oauth2.googleapis.com') {
      if (method === 'POST' && pathname === '/token') return 'token';
      if (method === 'POST' && pathname === '/revoke') return 'revoke';
      return 'desconocida';
    }
    if (hostname !== 'www.googleapis.com') return 'desconocida';
    if (pathname.startsWith('/calendar/v3/users/me/calendarList')) return 'calendarList';
    const parts = pathname.replace('/calendar/v3', '').split('/').filter(Boolean);
    if (parts[0] === 'calendars' && parts.length === 1 && method === 'POST')
      return 'calendars.insert';
    if (parts[0] === 'calendars' && parts.length === 2 && method === 'GET') return 'calendars.get';
    if (parts[0] === 'calendars' && parts[2] === 'events') {
      if (parts.length === 3 && method === 'POST') return 'events.insert';
      if (parts.length === 3 && method === 'GET') return 'events.list';
      if (parts.length === 4 && method === 'GET') return 'events.get';
    }
    return 'desconocida';
  }

  #etag(): string {
    this.#counter += 1;
    return `"etag-${this.#counter}"`;
  }

  #handle(route: Route, request: HttpRequest, url: URL): HttpResponse {
    if (route === 'token') return this.#token(request);
    if (route === 'revoke') return this.#revokeToken(request);

    // El resto exige un token de acceso vigente.
    const bearer = /^Bearer (.+)$/.exec(request.headers?.['authorization'] ?? '')?.[1];
    const access = bearer === undefined ? undefined : this.#access.get(bearer);
    if (!access || access.expiresAt <= this.#now() || this.#revoked.has(access.refresh)) {
      return apiError(401, 'authError');
    }
    const record = this.#refresh.get(access.refresh)!;
    if (route === 'calendarList') return apiError(403, 'insufficientPermissions');

    const parts = url.pathname.replace('/calendar/v3', '').split('/').filter(Boolean);
    if (route === 'calendars.insert') {
      const body = JSON.parse(request.body ?? '{}') as Record<string, string>;
      if (!body['summary']) return apiError(400, 'required');
      const id = `cal${(this.#counter += 1)}@group.calendar.google.com`;
      const calendar: Calendar = {
        id,
        summary: body['summary'],
        description: body['description'] ?? '',
        timeZone: body['timeZone'] ?? 'UTC',
        owner: record.account,
        clientId: record.clientId,
      };
      this.#calendars.set(id, calendar);
      return json(200, {
        kind: 'calendar#calendar',
        ...calendar,
        owner: undefined,
        clientId: undefined,
      });
    }

    const calendarId = decodeURIComponent(parts[1] ?? '');
    const calendar = this.#calendars.get(calendarId);
    // Con el ámbito mínimo solo se ven los calendarios creados por este cliente y esta cuenta.
    const visible =
      calendar && calendar.owner === record.account && calendar.clientId === record.clientId;
    if (!visible) return apiError(404, 'notFound');
    if (route === 'calendars.get') {
      return json(200, {
        kind: 'calendar#calendar',
        id: calendar.id,
        summary: calendar.summary,
        description: calendar.description,
        timeZone: calendar.timeZone,
      });
    }
    if (route === 'events.insert') return this.#insertEvent(calendarId, request);
    if (route === 'events.get') {
      const found = this.#events.get(`${calendarId}\u0000${decodeURIComponent(parts[3] ?? '')}`);
      return found ? json(200, found) : apiError(404, 'notFound');
    }
    return this.#listEvents(calendarId, url);
  }

  #token(request: HttpRequest): HttpResponse {
    const form = new URLSearchParams(request.body ?? '');
    if (form.get('client_id') !== this.clientId) return oauthError(401, 'invalid_client');
    if (form.get('client_secret') !== null && form.get('client_secret') !== this.clientSecret) {
      return oauthError(401, 'invalid_client');
    }
    const grantType = form.get('grant_type');
    if (grantType === 'authorization_code') {
      const issued = this.#codes.get(form.get('code') ?? '');
      if (!issued) return oauthError(400, 'invalid_grant');
      this.#codes.delete(form.get('code') ?? ''); // un solo uso
      const verifier = form.get('code_verifier') ?? '';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (challenge !== issued.challenge || form.get('redirect_uri') !== issued.redirectUri) {
        return oauthError(400, 'invalid_grant');
      }
      const refresh = `refresco-${(this.#counter += 1)}`;
      this.#refresh.set(refresh, {
        clientId: this.clientId,
        account: issued.account,
        scope: this.grantedScope,
      });
      return json(200, this.#grant(refresh, this.grantedScope, true));
    }
    if (grantType === 'refresh_token') {
      const refresh = form.get('refresh_token') ?? '';
      const record = this.#refresh.get(refresh);
      if (!record || this.#revoked.has(refresh)) return oauthError(400, 'invalid_grant');
      return json(200, this.#grant(refresh, record.scope, false));
    }
    return oauthError(400, 'unsupported_grant_type');
  }

  #grant(refresh: string, scope: string, includeRefresh: boolean): Record<string, unknown> {
    const access = `acceso-${(this.#counter += 1)}`;
    this.#access.set(access, {
      refresh,
      expiresAt: this.#now() + this.accessLifetimeSec * 1000,
      scope,
    });
    return {
      access_token: access,
      expires_in: this.accessLifetimeSec,
      scope,
      token_type: 'Bearer',
      ...(includeRefresh && !this.omitRefreshToken ? { refresh_token: refresh } : {}),
      ...(includeRefresh && this.refreshLifetimeSec !== null
        ? { refresh_token_expires_in: this.refreshLifetimeSec }
        : {}),
    };
  }

  #revokeToken(request: HttpRequest): HttpResponse {
    const token = new URLSearchParams(request.body ?? '').get('token') ?? '';
    if (!this.#refresh.has(token) || this.#revoked.has(token))
      return oauthError(400, 'invalid_token');
    this.#revoked.add(token);
    return json(200, {});
  }

  #insertEvent(calendarId: string, request: HttpRequest): HttpResponse {
    const body = JSON.parse(request.body ?? '{}') as Record<string, unknown> & {
      id?: string;
      start?: { dateTime?: string; timeZone?: string };
      end?: { dateTime?: string; timeZone?: string };
    };
    if (typeof body.id !== 'string' || !EVENT_ID.test(body.id)) return apiError(400, 'invalid');
    const key = `${calendarId}\u0000${body.id}`;
    if (this.#events.has(key)) return apiError(409, 'duplicate');
    const zoned = (value: { dateTime?: string; timeZone?: string } | undefined) => ({
      // Google devuelve el instante con el desfase de la zona del evento.
      dateTime: new Date(Date.parse(value?.dateTime ?? '')).toISOString().replace('Z', '+00:00'),
      timeZone: value?.timeZone,
    });
    const created: Resource = {
      ...body,
      id: body.id,
      kind: 'calendar#event',
      status: 'confirmed',
      etag: this.#etag(),
      start: zoned(body.start),
      end: zoned(body.end),
    };
    this.#events.set(key, created);
    return json(200, created);
  }

  #listEvents(calendarId: string, url: URL): HttpResponse {
    const filter = url.searchParams.get('privateExtendedProperty');
    const [name, value] = filter === null ? [] : filter.split(/=(.*)/s);
    const matching = [...this.#events.entries()]
      .filter(([key]) => key.startsWith(`${calendarId}\u0000`))
      .map(([, event]) => event)
      .filter(
        (event) => event.status === 'confirmed' || url.searchParams.get('showDeleted') === 'true',
      )
      .filter((event) => {
        if (name === undefined) return true;
        const priv = (
          event['extendedProperties'] as { private?: Record<string, string> } | undefined
        )?.private;
        return priv?.[name] === value;
      })
      .sort((a, b) => {
        const left = String((a['start'] as { dateTime?: string })?.dateTime ?? '');
        const right = String((b['start'] as { dateTime?: string })?.dateTime ?? '');
        return left.localeCompare(right) || a.id.localeCompare(b.id);
      });
    if (this.emptyFirstPage && !url.searchParams.has('pageToken')) {
      return json(200, { kind: 'calendar#events', items: [], nextPageToken: 'pagina-0' });
    }
    const size = Math.min(Number(url.searchParams.get('maxResults') ?? 250), this.#pageSize);
    const offset = Number(url.searchParams.get('pageToken')?.replace('pagina-', '') ?? 0);
    const items = matching.slice(offset, offset + size);
    const more = offset + size < matching.length;
    return json(200, {
      kind: 'calendar#events',
      items,
      ...(more ? { nextPageToken: `pagina-${offset + size}` } : {}),
    });
  }
}
