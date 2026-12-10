import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CalendarAuthError,
  CalendarConflictError,
  CalendarNetworkError,
  CalendarRejectedError,
  CalendarTimeoutError,
  CalendarUncertainError,
  CalendarWriteRefusedError,
  ManualClock,
} from '../../core/src/index.js';
import {
  CALENDAR,
  describeCalendarContract,
  sampleEvent,
} from '../../core/test/calendar-contract.js';
import { GoogleCalendar } from '../src/adapter.js';
import { RefreshingTokenSource } from '../src/tokens.js';
import { FakeGoogle } from './fake-google.js';

const START = Date.parse('2026-12-14T15:00:00Z');
const ACCOUNT = 'cuenta-1';

interface Setup {
  clock: ManualClock;
  google: FakeGoogle;
  calendar: GoogleCalendar;
  tokens: RefreshingTokenSource;
  authRequired: string[];
  refreshToken: string;
}

function setup(
  options: { pageSize?: number; maxPages?: number; requestTimeoutMs?: number } = {},
): Setup {
  const clock = new ManualClock(START);
  const google = new FakeGoogle({ now: () => clock.now(), ...pick(options, ['pageSize']) });
  for (const id of [CALENDAR, 'cal-2']) google.seedCalendar(id, ACCOUNT);
  const refreshToken = google.issueRefreshToken(ACCOUNT);
  const authRequired: string[] = [];
  const tokens = new RefreshingTokenSource({
    transport: google,
    client: { clientId: google.clientId, clientSecret: google.clientSecret },
    refreshToken: () => refreshToken,
    now: () => clock.now(),
    onAuthRequired: (failure) => authRequired.push(failure),
  });
  const calendar = new GoogleCalendar({
    transport: google,
    tokens,
    calendarIds: [CALENDAR, 'cal-2'],
    onAuthRequired: () => authRequired.push('401'),
    ...options,
  });
  return { clock, google, calendar, tokens, authRequired, refreshToken };
}

function pick<T extends object, K extends keyof T>(value: T, keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.flatMap((k) => (k in value ? [[k, value[k]]] : []))) as Pick<T, K>;
}

afterEach(() => vi.useRealTimers());

describeCalendarContract('calendar-google con Google simulado', async () => {
  const { google, calendar } = setup();
  return { calendar, cancel: (calendarId, eventId) => google.deleteEvent(calendarId, eventId) };
});

describe('calendar-google: lo que se envía', () => {
  it('conserva fechas, zona, color, disponibilidad, recordatorios y huellas', async () => {
    const { google, calendar } = setup();
    const created = await calendar.insert(CALENDAR, sampleEvent(1));
    const sent = google.event(CALENDAR, 'jv0001')!;
    expect(sent).toMatchObject({
      id: 'jv0001',
      summary: '[Entrega] evento 1',
      transparency: 'transparent',
      colorId: '11',
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'popup', minutes: 1440 },
          { method: 'popup', minutes: 120 },
        ],
      },
      extendedProperties: {
        private: {
          jv_kind: 'entrega',
          jv_proposal: 'r-1',
          jv_hash: 'hash-1',
          jv_dedupe: 'dedupe-1',
        },
      },
    });
    // Se envía el instante en UTC con su zona; lo que vuelve se normaliza a ISO UTC.
    expect(sent['start']).toMatchObject({ timeZone: 'America/Guayaquil' });
    expect(created).toMatchObject({
      start: '2026-12-23T00:30:00.000Z',
      end: '2026-12-23T01:00:00.000Z',
      timeZone: 'America/Guayaquil',
      reminders: [1440, 120],
    });
  });

  it('inserta con sendUpdates=none y no usa calendarList ni el calendario principal', async () => {
    const { google, calendar } = setup();
    await calendar.insert(CALENDAR, sampleEvent(1));
    await calendar.get(CALENDAR, 'jv0001');
    await calendar.findByDedupe(CALENDAR, 'x');
    await calendar.list(CALENDAR);
    expect(google.count('calendarList')).toBe(0);
    expect(google.requests.every((r) => !r.path.includes('/primary'))).toBe(true);
    expect(google.requests.find((r) => r.route === 'events.insert')?.query).toEqual({
      sendUpdates: 'none',
    });
    expect(new Set(google.requests.map((r) => r.host))).toEqual(
      new Set(['www.googleapis.com', 'oauth2.googleapis.com']),
    );
  });

  it('solo toca el calendario vinculado: nada sale para otro identificador', async () => {
    const { google, calendar } = setup();
    google.seedCalendar('otro@group.calendar.google.com', ACCOUNT);
    for (const other of ['primary', 'otro@group.calendar.google.com', '']) {
      await expect(
        calendar.insert(other, { ...sampleEvent(1), calendarId: other }),
      ).rejects.toMatchObject({ code: 'rechazado', reason: 'destino_no_disponible' });
      await expect(calendar.get(other, 'jv0001')).rejects.toBeInstanceOf(CalendarRejectedError);
      await expect(calendar.findByDedupe(other, 'x')).rejects.toBeInstanceOf(CalendarRejectedError);
      await expect(calendar.list(other)).rejects.toBeInstanceOf(CalendarRejectedError);
    }
    expect(google.requests).toHaveLength(0);
    expect(calendar.serves(CALENDAR)).toBe(true);
    expect(calendar.serves('primary')).toBe(false);
  });

  it('busca por jv_dedupe con privateExtendedProperty y sin eventos borrados', async () => {
    const { google, calendar } = setup();
    await calendar.findByDedupe(CALENDAR, 'abc=def');
    const request = google.requests.find((r) => r.route === 'events.list')!;
    expect(request.query).toMatchObject({
      privateExtendedProperty: 'jv_dedupe=abc=def',
      showDeleted: 'false',
      singleEvents: 'true',
      orderBy: 'startTime',
    });
  });
});

describe('calendar-google: paginación', () => {
  const at = (n: number) => ({
    inicio: `2026-12-${String(10 + n).padStart(2, '0')}T10:00:00.000Z`,
    fin: `2026-12-${String(10 + n).padStart(2, '0')}T11:00:00.000Z`,
  });

  it('recorre todas las páginas y las devuelve por hora de inicio', async () => {
    const { google, calendar } = setup({ pageSize: 2 });
    for (const n of [5, 3, 1, 4, 2]) await calendar.insert(CALENDAR, sampleEvent(n, at(n)));
    const events = await calendar.list(CALENDAR);
    expect(events.map((e) => e.id)).toEqual(['jv0001', 'jv0002', 'jv0003', 'jv0004', 'jv0005']);
    expect(google.requests.filter((r) => r.route === 'events.list')).toHaveLength(3);
  });

  it('una página vacía con nextPageToken no corta la búsqueda', async () => {
    const { google, calendar } = setup();
    await calendar.insert(CALENDAR, sampleEvent(1, {}, { dedupe: 'igual' }));
    google.emptyFirstPage = true;
    expect((await calendar.findByDedupe(CALENDAR, 'igual')).map((e) => e.id)).toEqual(['jv0001']);
  });

  it('si una página falla, no devuelve un resultado parcial', async () => {
    const { google, calendar } = setup({ pageSize: 1 });
    for (const n of [1, 2, 3]) await calendar.insert(CALENDAR, sampleEvent(n, at(n)));
    google.fail('events.list', { kind: 'status', status: 503 }, 1);
    // La primera página sale bien; la segunda es la que falla.
    await calendar.list(CALENDAR).catch(() => undefined);
    google.clearFaults();
    google.fail('events.list', { kind: 'network' });
    await expect(calendar.list(CALENDAR)).rejects.toBeInstanceOf(CalendarNetworkError);
  });

  it('más páginas que el tope: incierto, no parcial', async () => {
    const { calendar } = setup({ pageSize: 1, maxPages: 2 });
    for (const n of [1, 2, 3]) await calendar.insert(CALENDAR, sampleEvent(n, at(n)));
    await expect(calendar.list(CALENDAR)).rejects.toBeInstanceOf(CalendarUncertainError);
  });
});

describe('calendar-google: ausencia, cancelación y conflicto', () => {
  it('un evento que nunca existió es ausente solo si el calendario responde', async () => {
    const { google, calendar } = setup();
    expect(await calendar.get(CALENDAR, 'jv9999')).toBeNull();
    expect(google.count('calendars.get')).toBe(1);
  });

  it('si el calendario desapareció, un 404 no cuenta como ausencia confirmada', async () => {
    const { google, calendar } = setup();
    google.dropCalendar(CALENDAR);
    await expect(calendar.get(CALENDAR, 'jv0001')).rejects.toMatchObject({
      code: 'rechazado',
      reason: 'destino_no_disponible',
    });
  });

  it('un evento cancelado llega casi vacío y se reconoce como cancelado', async () => {
    const { google, calendar } = setup();
    await calendar.insert(CALENDAR, sampleEvent(1));
    google.deleteEvent(CALENDAR, 'jv0001');
    expect(await calendar.get(CALENDAR, 'jv0001')).toMatchObject({
      id: 'jv0001',
      status: 'cancelled',
      properties: {},
    });
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarConflictError,
    );
  });
});

describe('calendar-google: códigos de Google', () => {
  const status = (code: number, reason?: string) => ({
    kind: 'status' as const,
    status: code,
    ...(reason ? { reason } : {}),
  });

  it.each([
    [400, undefined, 'rechazado', 'solicitud_invalida'],
    [403, 'forbidden', 'rechazado', 'prohibido'],
    [403, 'calendarUsageLimitsExceeded', 'rechazado', 'cuota'],
    [403, 'forbiddenForNonOrganizer', 'rechazado', 'prohibido'],
    [404, 'notFound', 'rechazado', 'destino_no_disponible'],
  ] as const)('%i %s en insert: rechazo definitivo (%s)', async (code, reason, kind, why) => {
    const { google, calendar } = setup();
    google.fail('events.insert', status(code, reason));
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toMatchObject({
      code: kind,
      reason: why,
    });
    expect(google.event(CALENDAR, 'jv0001')).toBeUndefined();
  });

  it.each([
    [403, 'rateLimitExceeded'],
    [403, 'userRateLimitExceeded'],
    [429, 'rateLimitExceeded'],
    [500, 'backendError'],
    [503, 'backendError'],
    [410, 'deleted'],
    [412, 'conditionNotMet'],
    [418, undefined],
  ] as const)(
    '%i %s en insert: incierto, nunca se concluye que no se aplicó',
    async (code, reason) => {
      const { google, calendar } = setup();
      google.fail('events.insert', status(code, reason));
      await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toMatchObject({
        code: 'incierto',
      });
    },
  );

  it('409 es el identificador repetido', async () => {
    const { calendar } = setup();
    await calendar.insert(CALENDAR, sampleEvent(1));
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toMatchObject({
      code: 'conflicto',
    });
  });

  it('un 410 al consultar un evento no permite concluir nada', async () => {
    const { google, calendar } = setup();
    google.fail('events.get', status(410, 'deleted'));
    await expect(calendar.get(CALENDAR, 'jv0001')).rejects.toBeInstanceOf(CalendarUncertainError);
  });

  it('una respuesta que no se entiende deja el resultado incierto', async () => {
    const { calendar, google } = setup();
    const send = google.send.bind(google);
    google.send = async (request) => {
      const response = await send(request);
      return request.url.includes('/events') && request.method === 'POST'
        ? { status: 200, body: 'no es json' }
        : response;
    };
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarUncertainError,
    );
    // El evento sí se creó: por eso el resultado es incierto y no un fallo.
    expect(google.event(CALENDAR, 'jv0001')).toBeDefined();
  });

  it('los errores no llevan tokens ni el cuerpo de la respuesta', async () => {
    const { google, calendar, refreshToken } = setup();
    google.fail('events.insert', status(403, 'rateLimitExceeded'));
    const error = (await calendar
      .insert(CALENDAR, sampleEvent(1))
      .catch((e: unknown) => e)) as Error;
    for (const secret of [refreshToken, 'acceso-', 'mensaje sintético', google.clientSecret]) {
      expect(`${error.message}${error.stack}`).not.toContain(secret);
    }
  });
});

describe('calendar-google: renovación de credenciales sin duplicar una escritura', () => {
  it('renueva el token una sola vez entre llamadas simultáneas', async () => {
    const { google, calendar } = setup();
    await Promise.all([
      calendar.get(CALENDAR, 'jv0001'),
      calendar.get(CALENDAR, 'jv0002'),
      calendar.list(CALENDAR),
    ]);
    expect(google.count('token')).toBe(1);
  });

  it('un 401 renueva el token y repite una vez; el evento queda una sola vez', async () => {
    const { google, calendar } = setup();
    google.fail('events.insert', { kind: 'status', status: 401, reason: 'authError' });
    const created = await calendar.insert(CALENDAR, sampleEvent(1));
    expect(created.id).toBe('jv0001');
    expect(google.count('token')).toBe(2);
    expect(google.count('events.insert')).toBe(2);
    expect(google.allEvents(CALENDAR)).toHaveLength(1);
  });

  it('el token que vence se renueva antes de escribir', async () => {
    const { google, calendar, clock } = setup();
    await calendar.get(CALENDAR, 'jv0001');
    clock.advance(3_600_000);
    await calendar.insert(CALENDAR, sampleEvent(1));
    expect(google.count('token')).toBe(2);
    expect(google.allEvents(CALENDAR)).toHaveLength(1);
  });

  it('dos 401 seguidos exigen autorización nueva y no escriben nada', async () => {
    const { google, calendar, authRequired } = setup();
    google.fail('events.insert', { kind: 'status', status: 401, reason: 'authError' }, 2);
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarAuthError,
    );
    expect(authRequired).toEqual(['401']);
    expect(google.allEvents(CALENDAR)).toHaveLength(0);
  });

  it('invalid_grant detiene la integración antes de llamar a Calendar', async () => {
    const { google, calendar, authRequired } = setup();
    google.revokeFromAccount(ACCOUNT);
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarAuthError,
    );
    expect(authRequired).toEqual(['autorizacion_requerida']);
    expect(google.count('events.insert')).toBe(0);
  });

  it('un token con otro ámbito se rechaza y no se usa', async () => {
    const { google, calendar, authRequired } = setup();
    google.grantedScope = 'https://www.googleapis.com/auth/calendar';
    // El token de actualización ya emitido lleva el ámbito amplio.
    const wide = google.issueRefreshToken(ACCOUNT);
    const tokens = new RefreshingTokenSource({
      transport: google,
      client: { clientId: google.clientId, clientSecret: google.clientSecret },
      refreshToken: () => wide,
      now: () => 0,
      onAuthRequired: (failure) => authRequired.push(failure),
    });
    const wideCalendar = new GoogleCalendar({ transport: google, tokens, calendarIds: [CALENDAR] });
    await expect(wideCalendar.list(CALENDAR)).rejects.toBeInstanceOf(CalendarAuthError);
    expect(authRequired).toContain('ambito');
    expect(google.count('events.list')).toBe(0);
    void calendar;
  });

  it('un cliente inválido también detiene la integración', async () => {
    const { google, authRequired } = setup();
    const tokens = new RefreshingTokenSource({
      transport: google,
      client: { clientId: 'otro-cliente', clientSecret: null },
      refreshToken: () => 'x',
      now: () => 0,
      onAuthRequired: (failure) => authRequired.push(failure),
    });
    await expect(tokens.get()).rejects.toBeInstanceOf(CalendarAuthError);
    expect(authRequired).toEqual(['cliente_invalido']);
  });

  it('sin token de actualización no hay acceso', async () => {
    const { google } = setup();
    const tokens = new RefreshingTokenSource({
      transport: google,
      client: { clientId: google.clientId, clientSecret: null },
      refreshToken: () => null,
      now: () => 0,
      onAuthRequired: () => undefined,
    });
    await expect(tokens.get()).rejects.toBeInstanceOf(CalendarAuthError);
    expect(google.requests).toHaveLength(0);
  });

  it('un fallo de red al renovar no es un cambio de autorización', async () => {
    const { google, calendar, authRequired } = setup();
    google.fail('token', { kind: 'network' });
    await expect(calendar.list(CALENDAR)).rejects.toBeInstanceOf(CalendarNetworkError);
    google.fail('token', { kind: 'status', status: 503, error: 'backend_error' });
    await expect(calendar.list(CALENDAR)).rejects.toBeInstanceOf(CalendarUncertainError);
    expect(authRequired).toEqual([]);
  });

  it('guarda el token de actualización nuevo si Google lo rota', async () => {
    const { google } = setup();
    const rotated: string[] = [];
    const send = google.send.bind(google);
    google.send = async (request) => {
      const response = await send(request);
      return request.url.endsWith('/token')
        ? {
            status: 200,
            body: response.body.replace('"token_type"', '"refresh_token":"nuevo","token_type"'),
          }
        : response;
    };
    const tokens = new RefreshingTokenSource({
      transport: google,
      client: { clientId: google.clientId, clientSecret: google.clientSecret },
      refreshToken: () => google.issueRefreshToken(ACCOUNT),
      now: () => 0,
      onAuthRequired: () => undefined,
      onRefreshToken: (token) => rotated.push(token),
    });
    await tokens.get();
    expect(rotated).toEqual(['nuevo']);
  });
});

describe('calendar-google: respuesta perdida y plazos', () => {
  it('perder la respuesta después de insertar deja el evento y el resultado incierto', async () => {
    const { google, calendar } = setup();
    google.fail('events.insert', { kind: 'lose' });
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarNetworkError,
    );
    expect(google.allEvents(CALENDAR)).toHaveLength(1);
    // Reconciliar con el mismo identificador lo encuentra; repetir la escritura da 409.
    expect(await calendar.get(CALENDAR, 'jv0001')).toMatchObject({ status: 'confirmed' });
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarConflictError,
    );
    expect(google.allEvents(CALENDAR)).toHaveLength(1);
  });

  it('una solicitud que nunca responde se corta con el plazo y queda incierta', async () => {
    vi.useFakeTimers();
    const { google, calendar } = setup({ requestTimeoutMs: 2_500 });
    google.fail('events.insert', { kind: 'hang' });
    const attempt = calendar.insert(CALENDAR, sampleEvent(1)).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_499);
    let settled = false;
    void attempt.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await attempt).toBeInstanceOf(CalendarTimeoutError);
    // Google sí la aplicó: por eso es incierta y no «no ocurrió».
    expect(google.allEvents(CALENDAR)).toHaveLength(1);
  });

  it('la señal de quien llama corta la espera', async () => {
    const { google, calendar } = setup();
    google.fail('events.insert', { kind: 'hang', apply: false });
    const stop = new AbortController();
    const attempt = calendar.insert(CALENDAR, sampleEvent(1), { signal: stop.signal });
    await vi.waitFor(() => expect(google.count('events.insert')).toBe(1));
    stop.abort();
    await expect(attempt).rejects.toBeInstanceOf(CalendarTimeoutError);
    expect(google.allEvents(CALENDAR)).toHaveLength(0);
  });

  it('una renovación lenta cuenta para el plazo y no escribe nada si vence', async () => {
    const { google, calendar } = setup();
    const hold = google.hold('token');
    const stop = new AbortController();
    const attempt = calendar.insert(CALENDAR, sampleEvent(1), { signal: stop.signal });
    await hold.reached;
    stop.abort();
    await expect(attempt).rejects.toBeInstanceOf(CalendarTimeoutError);
    hold.release();
    expect(google.count('events.insert')).toBe(0);
  });
});

describe('calendar-google: la última comprobación va después de renovar y justo antes de enviar', () => {
  it('se llama con el token ya listo y antes de la solicitud de escritura', async () => {
    const { google, calendar } = setup();
    const order: string[] = [];
    await calendar.insert(CALENDAR, sampleEvent(1), {
      beforeSend: async () => {
        order.push(
          `antes de enviar (tokens: ${google.count('token')}, escrituras: ${google.count('events.insert')})`,
        );
        return null;
      },
    });
    expect(order).toEqual(['antes de enviar (tokens: 1, escrituras: 0)']);
  });

  it('si la renovación tarda y la autorización vence mientras tanto, no se envía nada', async () => {
    const { google, calendar } = setup();
    let authorized = true;
    const hold = google.hold('token');
    const attempt = calendar.insert(CALENDAR, sampleEvent(1), {
      beforeSend: async () => (authorized ? null : 'vencida'),
    });
    await hold.reached;
    authorized = false; // la aprobación venció (o cambió la época) durante la espera
    hold.release();
    await expect(attempt).rejects.toBeInstanceOf(CalendarWriteRefusedError);
    expect(google.count('events.insert')).toBe(0);
    expect(google.allEvents(CALENDAR)).toHaveLength(0);
  });

  it('tras un 401 se vuelve a comprobar antes del segundo envío', async () => {
    const { google, calendar } = setup();
    google.fail('events.insert', { kind: 'status', status: 401, reason: 'authError' });
    let calls = 0;
    const attempt = calendar.insert(CALENDAR, sampleEvent(1), {
      beforeSend: async () => ((calls += 1) === 1 ? null : 'cambio_de_epoca'),
    });
    await expect(attempt).rejects.toMatchObject({ code: 'no_enviado', reason: 'cambio_de_epoca' });
    expect(calls).toBe(2);
    expect(google.allEvents(CALENDAR)).toHaveLength(0);
  });
});
