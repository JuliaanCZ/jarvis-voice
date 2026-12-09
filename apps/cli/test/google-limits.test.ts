/**
 * Los límites del calendario remoto con reloj y transporte controlados: el plazo de 2,5 s por
 * turno, una renovación de credenciales lenta que cruza un cambio de época, y la reaprobación
 * con la misma propuesta y el mismo identificador de evento.
 */
import { rmSync } from 'node:fs';

import { loadConfigFile } from '@jarvis/config';
import type { Entrada } from '@jarvis/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openBinding } from '../src/commands/calendar-binding.js';
import { createGatewayCore, TURN_BUDGET_MS } from '../src/commands/gateway-core.js';
import { openStorage } from '../src/commands/gateway.js';
import { directories, login, world, type World } from './google-helpers.js';

const NOW = Date.parse('2026-12-14T15:00:00.000Z');
const opened: { store: { close(): Promise<void> } }[] = [];

beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW }));
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(opened.splice(0).map((storage) => storage.store.close()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function core(options: { budgetMs?: number } = {}) {
  const w = await world();
  await login(w);
  const loaded = loadConfigFile(w.home.file);
  const config = loaded.config!;
  const storage = await openStorage(config, w.home.db, w.deps.provider);
  opened.push(storage);
  const binding = await openBinding({
    config,
    baseDir: loaded.baseDir,
    db: w.home.db,
    cipher: storage.cipher,
    fake: storage.calendar.fake,
    saveFake: storage.calendar.save,
    google: w.cli.google,
  });
  const gateway = await createGatewayCore({
    store: storage.store,
    fingerprint: storage.fingerprint,
    config,
    binding,
    now: Date.now,
    ...(options.budgetMs !== undefined ? { budgetMs: options.budgetMs } : {}),
  });
  let counter = 0;
  const entry = (extra: Partial<Entrada>): Entrada => ({
    tipo: 'texto',
    usuario: 'persona-demo',
    sesion: 's-1',
    solicitud: `solicitud-${(counter += 1)}`,
    hora: Date.now(),
    ...extra,
  });
  const say = async (texto: string, sesion = 's-1') => {
    vi.setSystemTime(Date.now() + 1_000);
    return (await gateway.turno(entry({ texto, sesion }))).respuesta;
  };
  /** Todo hasta la lectura: solo falta «sí, guárdalo». */
  const readyToSave = async (sesion = 's-1') => {
    await say('agrega 1 entrega', sesion);
    await say('informe de laboratorio', sesion);
    return say('el 22 de diciembre a las 8 de la noche', sesion);
  };
  const actions = () => storage.store.transaction((tx) => tx.listActions());
  const proposals = () => storage.store.transaction((tx) => tx.listProposals());
  const events = (w2: World) =>
    w2.google.allEvents(w2.google.calendarIds()[0]!).filter((e) => e.status !== 'cancelled');
  return { w, gateway, entry, say, readyToSave, actions, proposals, events: () => events(w) };
}

describe('el plazo de 2,5 s por turno', () => {
  it('el límite es de 2,5 s', () => {
    expect(TURN_BUDGET_MS).toBe(2_500);
  });

  it('una escritura que no responde deja la acción incierta justo a los 2,5 s', async () => {
    const c = await core();
    await c.readyToSave();
    c.w.google.fail('events.insert', { kind: 'hang', apply: false });

    let reply: string | undefined;
    const turn = c.say('sí, guárdalo').then((text) => (reply = text));
    await vi.advanceTimersByTimeAsync(2_499);
    expect(reply).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await turn;

    expect(reply).toContain('todavía no está confirmado');
    expect(reply).not.toContain('Guardada');
    expect(c.events()).toHaveLength(0);
    expect(await c.actions()).toMatchObject([{ status: 'incierta', errorCode: 'tiempo_agotado' }]);
  });

  it('si se aplicó pero la respuesta no llegó a tiempo, la siguiente pasada lo reconoce sin duplicar', async () => {
    const c = await core();
    await c.readyToSave();
    // Se crea el evento, pero Google «tarda»: el turno corta a los 2,5 s.
    c.w.google.fail('events.insert', { kind: 'hang', apply: true });
    const turn = c.say('sí, guárdalo');
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await turn).toContain('todavía no está confirmado');
    expect(c.events()).toHaveLength(1);
    expect((await c.actions())[0]!.status).toBe('incierta');

    await vi.advanceTimersByTimeAsync(5_000);
    await c.gateway.tick();
    expect(c.events()).toHaveLength(1);
    expect(c.w.google.count('events.insert')).toBe(1);
    expect((await c.actions())[0]!.status).toBe('hecha');
  });

  it('una consulta de duplicados que se cuelga no impide seguir con lo que Jarvis sabe', async () => {
    const c = await core();
    c.w.google.fail('events.list', { kind: 'hang', apply: false });
    await c.say('agrega 1 entrega');
    await c.say('informe de laboratorio');
    const read = c.say('el 22 de diciembre a las 8 de la noche');
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await read).toContain('informe de laboratorio');
  });
});

describe('una renovación de credenciales lenta cruza un cambio de época', () => {
  /** Google rechaza el token (401): se renueva, y la renovación tarda mientras pasa el tiempo. */
  async function slowRefresh(during: () => void) {
    const c = await core({ budgetMs: 3_600_000 });
    await c.readyToSave();
    c.w.google.fail('events.insert', { kind: 'status', status: 401, reason: 'authError' });
    const held = c.w.google.hold('token');
    const turn = c.say('sí, guárdalo');
    await held.reached;
    during();
    held.release();
    return { c, reply: await turn };
  }

  it('no sale ninguna escritura y queda para otra aprobación', async () => {
    const { c, reply } = await slowRefresh(() => vi.setSystemTime(Date.now() + 40_000));
    expect(reply).toContain('No pude guardarlo');
    expect(c.events()).toHaveLength(0);
    // La única solicitud de escritura fue la que Google rechazó con 401; la segunda no salió.
    expect(c.w.google.count('events.insert')).toBe(1);
    expect(await c.actions()).toMatchObject([
      { status: 'requiere_aprobacion', errorCode: 'cambio_de_epoca' },
    ]);
  });

  it('una confirmación nueva usa la misma propuesta, la misma acción y el mismo ID de evento', async () => {
    const { c } = await slowRefresh(() => vi.setSystemTime(Date.now() + 40_000));
    const [before] = await c.actions();

    vi.setSystemTime(Date.now() + 1_000);
    const welcome = (await c.gateway.turno(c.entry({ tipo: 'inicio', sesion: 's-2' }))).respuesta;
    expect(welcome).toContain('no llegó al calendario');
    expect(c.events()).toHaveLength(0);
    expect(await c.say('sí, guárdalo', 's-2')).toBe('Guardada.');

    const actions = await c.actions();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      id: before!.id,
      proposalId: before!.proposalId,
      eventId: before!.eventId,
      status: 'hecha',
    });
    expect(await c.proposals()).toHaveLength(1);
    expect(c.events().map((e) => e.id)).toEqual([before!.eventId]);
  });

  it('con la autorización perdida durante la renovación tampoco sale nada', async () => {
    const c = await core({ budgetMs: 3_600_000 });
    await c.readyToSave();
    c.w.google.fail('events.insert', { kind: 'status', status: 401, reason: 'authError' });
    // Google revoca el acceso justo mientras se renueva: invalid_grant.
    const held = c.w.google.hold('token');
    const turn = c.say('sí, guárdalo');
    await held.reached;
    c.w.google.revokeFromAccount('cuenta-A');
    held.release();
    expect(await turn).toContain('No pude guardarlo');
    expect(c.events()).toHaveLength(0);
    expect(await c.actions()).toMatchObject([
      { status: 'requiere_aprobacion', errorCode: 'google_requiere_autorizacion' },
    ]);
    // La integración queda detenida: el siguiente turno ni abre una captura.
    expect(await c.say('agrega 1 prueba')).toContain('no puedo guardar en tu calendario');
  });
});
