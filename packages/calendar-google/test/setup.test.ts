import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ManualClock } from '../../core/src/index.js';
import { deriveKeys, DecryptionError } from '../../security/src/index.js';
import { sampleEvent, CALENDAR } from '../../core/test/calendar-contract.js';
import { GoogleIntegration } from '../src/integration.js';
import { GoogleSetup, type Resolution, type SetupDeps } from '../src/setup.js';
import {
  emptyState,
  googleFile,
  GoogleStateError,
  GoogleStateStore,
  parseState,
  summarize,
  TESTING_EXPIRY_MS,
} from '../src/state.js';
import { FakeGoogle } from './fake-google.js';

const START = Date.parse('2026-12-14T15:00:00Z');
const INSTALLATION = 'jv-demodemodemodemodemodemode';
const NAME = 'Jarvis Pruebas';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'jarvis-google-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

interface World {
  clock: ManualClock;
  google: FakeGoogle;
  keys: ReturnType<typeof deriveKeys>;
  file: string;
  store(): GoogleStateStore;
  /** La persona autoriza en el navegador con esta cuenta. */
  as: { account: string };
  opened: string[];
  setup(overrides?: Partial<SetupDeps>): GoogleSetup;
}

function world(): World {
  const clock = new ManualClock(START);
  const google = new FakeGoogle({ now: () => clock.now() });
  const keys = deriveKeys(randomBytes(32), INSTALLATION);
  const file = googleFile(join(directory, 'jarvis.db'));
  const as = { account: 'cuenta-A' };
  const opened: string[] = [];
  const store = () => new GoogleStateStore(file, keys.cipher, INSTALLATION);
  const browser = async (authorizationUrl: string) => {
    opened.push('abierto');
    const url = new URL(authorizationUrl);
    const code = google.consent(url, { id: as.account });
    const redirect = new URL(url.searchParams.get('redirect_uri')!);
    redirect.search = new URLSearchParams({
      code,
      state: url.searchParams.get('state')!,
    }).toString();
    await fetch(redirect);
  };
  return {
    clock,
    google,
    keys,
    file,
    store,
    as,
    opened,
    setup: (overrides = {}) =>
      new GoogleSetup({
        store: store(),
        transport: google,
        client: { clientId: google.clientId, clientSecret: google.clientSecret },
        clock,
        calendarName: NAME,
        timeZone: 'America/Guayaquil',
        audience: 'personal',
        openBrowser: browser,
        announce: () => undefined,
        ...overrides,
      }),
  };
}

describe('login: acceso, calendario y persistencia cifrada', () => {
  it('autoriza, crea «Jarvis Pruebas» una sola vez y guarda su ID', async () => {
    const w = world();
    const result = await w.setup().login();
    expect(result).toMatchObject({ ok: true, created: true, calendar: { name: NAME } });
    const state = w.store().read();
    expect(state.calendar?.id).toBe(w.google.calendarIds()[0]);
    expect(state.access).toMatchObject({ status: 'activo', clientId: w.google.clientId });
    const created = w.google.calendar(state.calendar!.id)!;
    expect(created).toMatchObject({ summary: NAME, timeZone: 'America/Guayaquil' });
    expect(created.description).toContain(`[jv:${state.calendar!.marker}]`);
    expect(state.creation).toBeNull();
    expect(w.setup().status()).toMatchObject({ kind: 'activo', calendar: { name: NAME } });
  });

  it('un segundo login reutiliza el calendario y lo comprueba con el ámbito mínimo', async () => {
    const w = world();
    await w.setup().login();
    const again = await w.setup().login();
    expect(again).toMatchObject({ ok: true, created: false });
    expect(w.google.count('calendars.insert')).toBe(1);
    expect(w.google.calendarIds()).toHaveLength(1);
    expect(w.google.count('calendars.get')).toBe(1);
    expect(w.google.count('calendarList')).toBe(0);
  });

  it('el token de actualización se guarda cifrado: el archivo no contiene nada legible', async () => {
    const w = world();
    await w.setup().login();
    const state = w.store().read();
    const raw = readFileSync(w.file).toString('latin1');
    for (const secret of [
      state.access!.refreshToken,
      state.access!.clientId,
      state.calendar!.id,
      state.calendar!.marker,
      'refresco',
      'group.calendar',
    ]) {
      expect(raw).not.toContain(secret);
    }
  });

  it('el archivo no se descifra con otra clave, otra instalación ni si se altera', async () => {
    const w = world();
    await w.setup().login();
    const other = deriveKeys(randomBytes(32), INSTALLATION);
    expect(() => new GoogleStateStore(w.file, other.cipher, INSTALLATION).read()).toThrow(
      DecryptionError,
    );
    expect(() =>
      new GoogleStateStore(w.file, w.keys.cipher, 'jv-otrainstalacionotrainstalac').read(),
    ).toThrow(DecryptionError);
    const bytes = readFileSync(w.file);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    writeFileSync(w.file, bytes);
    expect(() => w.store().read()).toThrow(DecryptionError);
  });

  it('un archivo con la forma equivocada se rechaza', () => {
    for (const bad of [
      null,
      {},
      { version: 2 },
      { ...emptyState(), access: { status: 'activo' } },
      { ...emptyState(), calendar: { id: 1 } },
      { ...emptyState(), creation: { marker: 'x', startedAt: 1, outcome: 'otro' } },
      { ...emptyState(), calendarProblem: 'otro' },
      { ...emptyState(), pendingRevocation: 5 },
    ]) {
      expect(() => parseState(bad)).toThrow(GoogleStateError);
    }
    expect(parseState(emptyState())).toEqual(emptyState());
  });

  it('si la persona deniega o se concede otro ámbito, no se guarda ningún acceso', async () => {
    const w = world();
    w.google.grantedScope = 'https://www.googleapis.com/auth/calendar';
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'ambito_incorrecto' });
    expect(w.store().read().access).toBeNull();
    expect(existsSync(w.file)).toBe(false);
    expect(w.google.count('calendars.insert')).toBe(0);
  });
});

describe('login concurrente', () => {
  it('dos login a la vez crean un solo calendario', async () => {
    const w = world();
    const [first, second] = await Promise.all([w.setup().login(), w.setup().login()]);
    const results = [first, second];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, reason: 'ocupado' });
    expect(w.google.count('calendars.insert')).toBe(1);
    expect(w.google.calendarIds()).toHaveLength(1);
    // El bloqueo se retiró: un tercer login reutiliza el calendario.
    expect(existsSync(`${w.file}.lock`)).toBe(false);
    expect(await w.setup().login()).toMatchObject({ ok: true, created: false });
    expect(w.google.count('calendars.insert')).toBe(1);
  });

  it('un bloqueo abandonado no se retira solo: se informa dónde está', async () => {
    const w = world();
    writeFileSync(`${w.file}.lock`, 'otro-proceso');
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'ocupado' });
    expect(readFileSync(`${w.file}.lock`, 'utf8')).toBe('otro-proceso');
    expect(w.opened).toHaveLength(0);
  });
});

describe('resultado incierto al crear el calendario', () => {
  /** La creación se aplicó en Google, pero la respuesta se perdió. */
  async function lostCreation(w: World) {
    w.google.fail('calendars.insert', { kind: 'lose' });
    return w.setup().login();
  }

  it('deja un diario abierto y no crea otro calendario por su cuenta', async () => {
    const w = world();
    expect(await lostCreation(w)).toEqual({ ok: false, reason: 'creacion_incierta' });
    expect(w.store().read().creation).toMatchObject({ outcome: 'incierta' });
    expect(w.store().read().calendar).toBeNull();
    expect(w.setup().status().kind).toBe('creacion_incierta');

    const opened = w.opened.length;
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'creacion_incierta' });
    // Ni siquiera se abrió el navegador, y no hubo otra creación.
    expect(w.opened).toHaveLength(opened);
    expect(w.google.count('calendars.insert')).toBe(1);
    expect(w.google.calendarIds()).toHaveLength(1);
  });

  it('un proceso cortado a mitad de la creación (diario en_curso) se trata igual', async () => {
    const w = world();
    w.store().update((s) => ({
      ...s,
      creation: { marker: 'a'.repeat(32), startedAt: START, outcome: 'en_curso' },
    }));
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'creacion_incierta' });
    expect(w.google.count('calendars.insert')).toBe(0);
    expect(w.opened).toHaveLength(0);
  });

  it('un tiempo agotado también es incierto', async () => {
    const w = world();
    w.google.fail('calendars.insert', { kind: 'hang' });
    const setup = w.setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const attempt = setup.login();
    await vi.waitFor(() => expect(w.google.count('calendars.insert')).toBe(1));
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await attempt).toEqual({ ok: false, reason: 'creacion_incierta' });
    expect(w.google.calendarIds()).toHaveLength(1);
  });

  it('--asociar enlaza el calendario que sí se creó, sin crear otro', async () => {
    const w = world();
    await lostCreation(w);
    const id = w.google.calendarIds()[0]!;
    const resolution: Resolution = { kind: 'asociar', calendarId: id };
    expect(await w.setup().login(resolution)).toMatchObject({
      ok: true,
      created: false,
      calendar: { id },
    });
    expect(w.store().read().creation).toBeNull();
    expect(w.store().read().calendar?.id).toBe(id);
    expect(w.google.count('calendars.insert')).toBe(1);
    expect(w.setup().status().kind).toBe('activo');
  });

  it('--asociar rechaza lo que no es un calendario de Jarvis o no es el del diario', async () => {
    const w = world();
    await lostCreation(w);
    w.google.seedCalendar('ajeno@group.calendar.google.com', 'cuenta-A', 'sin marcador');
    w.google.seedCalendar(
      'otro@group.calendar.google.com',
      'cuenta-A',
      `Calendario de Jarvis [jv:${'b'.repeat(32)}]`,
    );
    for (const calendarId of [
      'ajeno@group.calendar.google.com',
      'otro@group.calendar.google.com',
      'no-existe@group.calendar.google.com',
      'primary',
    ]) {
      expect(await w.setup().login({ kind: 'asociar', calendarId })).toEqual({
        ok: false,
        reason: 'asociacion_invalida',
      });
    }
    expect(w.store().read().creation).not.toBeNull();
    expect(w.store().read().calendar).toBeNull();
  });

  it('--crear-nuevo crea otro calendario de forma explícita y deja el anterior intacto', async () => {
    const w = world();
    await lostCreation(w);
    const first = w.google.calendarIds()[0]!;
    const result = await w.setup().login({ kind: 'crear_nuevo' });
    expect(result).toMatchObject({ ok: true, created: true });
    expect(w.google.calendarIds()).toHaveLength(2);
    expect(w.google.calendar(first)).toBeDefined();
    expect(w.store().read().calendar?.id).not.toBe(first);
    expect(w.store().read().creation).toBeNull();
  });

  it('un rechazo definitivo de Google no deja diario: se puede volver a intentar', async () => {
    const w = world();
    w.google.fail('calendars.insert', { kind: 'status', status: 403, reason: 'forbidden' });
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'creacion_rechazada' });
    expect(w.store().read().creation).toBeNull();
    expect(await w.setup().login()).toMatchObject({ ok: true, created: true });
    expect(w.google.calendarIds()).toHaveLength(1);
  });

  it('un límite de uso no permite concluir que no se creó', async () => {
    const w = world();
    w.google.fail('calendars.insert', { kind: 'status', status: 403, reason: 'rateLimitExceeded' });
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'creacion_incierta' });
  });

  it('si no hay ni token (sin red al renovar), no se anota ninguna creación', async () => {
    const w = world();
    // El token del canje se reutiliza, así que se simula que no hay forma de obtener uno.
    w.google.fail('calendars.insert', { kind: 'status', status: 401, reason: 'authError' }, 2);
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'autorizacion' });
    expect(w.store().read().creation).toBeNull();
  });
});

describe('cambia la identidad autorizada', () => {
  it('otra cuenta no ve el calendario: se detiene y no crea ni asocia nada', async () => {
    const w = world();
    await w.setup().login();
    const linked = w.store().read().calendar!.id;
    w.as.account = 'cuenta-B';
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'calendario_inaccesible' });
    expect(w.google.calendarIds()).toEqual([linked]);
    expect(w.google.count('calendars.insert')).toBe(1);
    const state = w.store().read();
    expect(state.calendar?.id).toBe(linked);
    expect(state.calendarProblem).toBe('inaccesible');
    expect(w.setup().status().kind).toBe('calendario_inaccesible');
  });

  it('con la resolución explícita se crea uno nuevo o se asocia uno propio', async () => {
    const w = world();
    await w.setup().login();
    const first = w.google.calendarIds()[0]!;
    w.as.account = 'cuenta-B';
    await w.setup().login();
    expect(await w.setup().login({ kind: 'asociar', calendarId: first })).toEqual({
      ok: false,
      reason: 'asociacion_invalida',
    });
    const created = await w.setup().login({ kind: 'crear_nuevo' });
    expect(created).toMatchObject({ ok: true, created: true });
    expect(w.store().read().calendarProblem).toBeNull();
    expect(w.google.calendarIds()).toHaveLength(2);
    expect(w.google.calendar(first)).toBeDefined();
  });

  it('un calendario borrado se trata igual: no se recrea solo', async () => {
    const w = world();
    await w.setup().login();
    w.google.dropCalendar(w.store().read().calendar!.id);
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'calendario_inaccesible' });
    expect(w.google.count('calendars.insert')).toBe(1);
  });

  it('sin red al comprobar el calendario, el acceso queda guardado y se informa', async () => {
    const w = world();
    await w.setup().login();
    w.google.fail('calendars.get', { kind: 'network' });
    expect(await w.setup().login()).toEqual({ ok: false, reason: 'calendario_sin_verificar' });
    expect(w.store().read().access?.status).toBe('activo');
  });
});

describe('verify y estado', () => {
  it('comprueba el calendario y anota lo que encuentra', async () => {
    const w = world();
    await w.setup().login();
    const setup = w.setup();
    expect(await setup.verify()).toMatchObject({ probe: 'accesible', status: { kind: 'activo' } });
    w.google.dropCalendar(w.store().read().calendar!.id);
    expect(await setup.verify()).toMatchObject({
      probe: 'inaccesible',
      status: { kind: 'calendario_inaccesible' },
    });
  });

  it('si Google exige autorizar de nuevo, lo anota y detiene la integración', async () => {
    const w = world();
    await w.setup().login();
    w.google.revokeFromAccount('cuenta-A');
    const result = await w.setup().verify();
    expect(result.status).toMatchObject({
      kind: 'requiere_autorizacion',
      lost: 'autorizacion_requerida',
    });
    expect(w.store().read().access).toMatchObject({
      status: 'requiere_autorizacion',
      lost: 'autorizacion_requerida',
    });
    // Un login nuevo lo repara y reutiliza el calendario.
    expect(await w.setup().login()).toMatchObject({ ok: true, created: false });
    expect(w.setup().status().kind).toBe('activo');
  });

  it('sin acceso no hay nada que comprobar y no se llama a Google', async () => {
    const w = world();
    expect(await w.setup().verify()).toMatchObject({
      probe: 'no_aplica',
      status: { kind: 'sin_acceso' },
    });
    expect(w.google.requests).toHaveLength(0);
  });

  it('el modo Testing caduca a los 7 días; Google puede decir otra cosa', () => {
    const state = {
      ...emptyState(),
      access: {
        status: 'activo' as const,
        refreshToken: 'x',
        clientId: 'y',
        grantedAt: START,
        refreshExpiresAt: null,
        lost: null,
      },
    };
    expect(summarize(state, 'personal').expiresAt).toBeNull();
    expect(summarize(state, 'testing').expiresAt).toBe(START + TESTING_EXPIRY_MS);
    const told = { ...state, access: { ...state.access, refreshExpiresAt: START + 1000 } };
    expect(summarize(told, 'personal').expiresAt).toBe(START + 1000);
  });

  it('el aviso de Google sobre la caducidad del token se guarda', async () => {
    const w = world();
    w.google.refreshLifetimeSec = 604_800;
    await w.setup().login();
    expect(w.store().read().access?.refreshExpiresAt).toBe(START + 604_800_000);
  });
});

describe('revoke', () => {
  it('deshabilita el acceso en local, revoca en Google y conserva el calendario y los eventos', async () => {
    const w = world();
    await w.setup().login();
    const state = w.store().read();
    // Un evento ya guardado antes de revocar.
    const { GoogleCalendar } = await import('../src/adapter.js');
    const { RefreshingTokenSource } = await import('../src/tokens.js');
    const tokens = new RefreshingTokenSource({
      transport: w.google,
      client: { clientId: w.google.clientId, clientSecret: w.google.clientSecret },
      refreshToken: () => state.access!.refreshToken,
      now: () => w.clock.now(),
      onAuthRequired: () => undefined,
    });
    const calendar = new GoogleCalendar({
      transport: w.google,
      tokens,
      calendarIds: [state.calendar!.id],
    });
    await calendar.insert(state.calendar!.id, {
      ...sampleEvent(1),
      calendarId: state.calendar!.id,
    });

    const result = await w.setup().revoke();
    expect(result).toEqual({ local: 'deshabilitado', google: 'revocado' });
    const after = w.store().read();
    expect(after.access).toBeNull();
    expect(after.pendingRevocation).toBeNull();
    expect(after.revokedAt).toBe(START);
    expect(after.calendar?.id).toBe(state.calendar!.id);
    expect(w.setup().status().kind).toBe('revocado');
    expect(w.google.calendar(state.calendar!.id)).toBeDefined();
    expect(w.google.allEvents(state.calendar!.id)).toHaveLength(1);
    expect(w.google.event(state.calendar!.id, 'jv0001')?.status).toBe('confirmed');
    void CALENDAR;
  });

  it('sin red, el acceso local queda deshabilitado y la revocación en Google, pendiente', async () => {
    const w = world();
    await w.setup().login();
    const token = w.store().read().access!.refreshToken;
    w.google.fail('revoke', { kind: 'network' });
    expect(await w.setup().revoke()).toEqual({
      local: 'deshabilitado',
      google: 'pendiente',
      reason: 'sin_red',
    });
    const pending = w.store().read();
    expect(pending.access).toBeNull();
    expect(pending.pendingRevocation).toBe(token);
    expect(w.setup().status()).toMatchObject({ kind: 'revocado', revocationPending: true });

    // Repetir revoke reintenta solo lo pendiente.
    expect(await w.setup().revoke()).toEqual({ local: 'deshabilitado', google: 'revocado' });
    expect(w.store().read().pendingRevocation).toBeNull();
  });

  it('un error del servicio también deja la revocación pendiente', async () => {
    const w = world();
    await w.setup().login();
    w.google.fail('revoke', { kind: 'status', status: 503, error: 'backend_error' });
    expect(await w.setup().revoke()).toMatchObject({ google: 'pendiente', reason: 'servicio' });
  });

  it('si Google dice que el token ya no valía, queda cerrado', async () => {
    const w = world();
    await w.setup().login();
    w.google.revokeFromAccount('cuenta-A');
    expect(await w.setup().revoke()).toEqual({ local: 'deshabilitado', google: 'ya_invalido' });
  });

  it('sin acceso no hay nada que revocar', async () => {
    const w = world();
    expect(await w.setup().revoke()).toEqual({ local: 'sin_acceso', google: 'no_aplica' });
    expect(w.google.requests).toHaveLength(0);
  });

  it('después de revocar, el token ya no renueva y un login nuevo vuelve a funcionar', async () => {
    const w = world();
    await w.setup().login();
    await w.setup().revoke();
    expect(await w.setup().login()).toMatchObject({ ok: true, created: false });
    expect(w.setup().status().kind).toBe('activo');
  });
});

describe('integración del gateway', () => {
  const open = (
    w: World,
    client?: Parameters<typeof GoogleIntegration.open>[0]['client'],
  ): Promise<GoogleIntegration> =>
    GoogleIntegration.open({
      store: w.store(),
      transport: w.google,
      client: client ?? { clientId: w.google.clientId, clientSecret: w.google.clientSecret },
      clock: w.clock,
      audience: 'personal',
    });

  it('con acceso y calendario vinculado, el adaptador solo sirve ese calendario', async () => {
    const w = world();
    await w.setup().login();
    const integration = await open(w);
    const id = w.store().read().calendar!.id;
    expect(integration.available()).toBe(true);
    expect(integration.calendarId()).toBe(id);
    expect(integration.calendar?.serves?.(id)).toBe(true);
    expect(integration.calendar?.serves?.('primary')).toBe(false);
    expect(w.google.count('calendars.get')).toBe(1);
  });

  it.each([
    ['sin acceso', async (): Promise<void> => undefined, 'sin_acceso'],
    [
      'revocado',
      async (w: World): Promise<void> => {
        await w.setup().login();
        await w.setup().revoke();
      },
      'revocado',
    ],
    [
      'creación incierta',
      async (w: World): Promise<void> => {
        w.google.fail('calendars.insert', { kind: 'lose' });
        await w.setup().login();
      },
      'creacion_incierta',
    ],
  ] as const)(
    '%s: no hay adaptador y no se usa ningún otro calendario',
    async (_name, prepare, reason) => {
      const w = world();
      await prepare(w);
      const integration = await open(w);
      expect(integration.available()).toBe(false);
      expect(integration.calendar).toBeNull();
      expect(integration.unavailableReason()).toBe(reason);
    },
  );

  it('sin el archivo de cliente, o con otro cliente, no se usa el acceso guardado', async () => {
    const w = world();
    await w.setup().login();
    const missing = await open(w, { problem: 'no_existe' });
    expect(missing.unavailableReason()).toBe('cliente_ausente');
    const other = await open(w, {
      clientId: 'otro.apps.googleusercontent.com',
      clientSecret: null,
    });
    expect(other.unavailableReason()).toBe('cliente_distinto');
    expect(w.google.count('events.insert')).toBe(0);
  });

  it('si al arrancar Google exige autorizar de nuevo, se detiene y lo deja anotado', async () => {
    const w = world();
    await w.setup().login();
    w.google.revokeFromAccount('cuenta-A');
    const integration = await open(w);
    expect(integration.available()).toBe(false);
    expect(integration.unavailableReason()).toBe('requiere_autorizacion');
    expect(w.store().read().access?.status).toBe('requiere_autorizacion');
    // Un arranque posterior ni siquiera intenta usar el acceso.
    const again = await open(w);
    expect(again.unavailableReason()).toBe('requiere_autorizacion');
  });

  it('si al arrancar el calendario ya no es accesible, se detiene', async () => {
    const w = world();
    await w.setup().login();
    w.google.dropCalendar(w.store().read().calendar!.id);
    const integration = await open(w);
    expect(integration.unavailableReason()).toBe('calendario_inaccesible');
    expect(w.store().read().calendarProblem).toBe('inaccesible');
    expect((await open(w)).unavailableReason()).toBe('calendario_inaccesible');
  });

  it('sin red al arrancar, sigue disponible: ya se verá al escribir', async () => {
    const w = world();
    await w.setup().login();
    w.google.fail('token', { kind: 'network' });
    const integration = await open(w);
    expect(integration.available()).toBe(true);
  });

  it('un 404 al escribir (calendario borrado en marcha) detiene la integración', async () => {
    const w = world();
    await w.setup().login();
    const integration = await open(w);
    const id = integration.calendarId()!;
    w.google.dropCalendar(id);
    await expect(
      integration.calendar!.insert(id, { ...sampleEvent(1), calendarId: id }),
    ).rejects.toMatchObject({ reason: 'destino_no_disponible' });
    expect(integration.available()).toBe(false);
    expect(integration.unavailableReason()).toBe('calendario_inaccesible');
    expect(w.store().read().calendarProblem).toBe('inaccesible');
  });

  it('dos 401 seguidos al escribir detienen la integración', async () => {
    const w = world();
    await w.setup().login();
    const integration = await open(w);
    const id = integration.calendarId()!;
    w.google.fail('events.insert', { kind: 'status', status: 401, reason: 'authError' }, 2);
    await expect(
      integration.calendar!.insert(id, { ...sampleEvent(1), calendarId: id }),
    ).rejects.toMatchObject({ code: 'autorizacion' });
    expect(integration.unavailableReason()).toBe('requiere_autorizacion');
    expect(w.store().read().access).toMatchObject({
      status: 'requiere_autorizacion',
      lost: 'rechazo_401',
    });
  });

  it('si Google rota el token de actualización, se guarda el nuevo cifrado', async () => {
    const w = world();
    await w.setup().login();
    const send = w.google.send.bind(w.google);
    let rotate = false;
    w.google.send = async (request) => {
      const response = await send(request);
      return rotate && request.url.endsWith('/token')
        ? {
            status: 200,
            body: response.body.replace('"token_type"', '"refresh_token":"rotado-1","token_type"'),
          }
        : response;
    };
    const integration = await open(w);
    rotate = true;
    w.clock.advance(3_600_000);
    await integration.calendar!.list(integration.calendarId()!);
    expect(w.store().read().access?.refreshToken).toBe('rotado-1');
    expect(readFileSync(w.file).toString('latin1')).not.toContain('rotado-1');
  });
});
