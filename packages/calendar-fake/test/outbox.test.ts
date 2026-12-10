/** La cola de acciones contra el calendario simulado, con núcleo y almacenamiento reales. */
import { describe, expect, it } from 'vitest';

import {
  CalendarAuthError,
  CalendarRejectedError,
  CalendarUncertainError,
  toCalendarEvent,
  type CalendarPort,
} from '../../core/src/calendar/port.js';
import { base32hex, EVENT_ID_PATTERN, eventId } from '../../core/src/outbox/ids.js';
import { Outbox } from '../../core/src/outbox/outbox.js';
import type { Runtime } from '../../core/src/runtime/runtime.js';
import { harness, type Harness } from '../../core/test/harness.js';
import { FakeCalendar } from '../src/index.js';

const DEMO = [
  'agrega una entrega',
  'informe mensual',
  'el próximo martes a las 8',
  'el 22',
  'de la noche',
  'sí, guárdalo',
] as const;
const CALENDAR = 'Jarvis Pruebas';

/** El calendario con un contador de llamadas, para probar que algo NO se llama. */
function spied(calendar: FakeCalendar) {
  const calls = { insert: 0, get: 0 };
  const proxy = {
    backend: 'fake' as const,
    insert: (...args: Parameters<FakeCalendar['insert']>) => {
      calls.insert += 1;
      return calendar.insert(...args);
    },
    get: (...args: Parameters<FakeCalendar['get']>) => {
      calls.get += 1;
      return calendar.get(...args);
    },
    findByDedupe: (...args: Parameters<FakeCalendar['findByDedupe']>) =>
      calendar.findByDedupe(...args),
    list: (...args: Parameters<FakeCalendar['list']>) => calendar.list(...args),
  };
  return { proxy, calls };
}

async function setup(prepare?: (calendar: FakeCalendar) => void) {
  const h = await harness();
  const calendar = new FakeCalendar();
  prepare?.(calendar);
  const { proxy, calls } = spied(calendar);
  const outbox = () => new Outbox(h.deps, h.runtime, proxy);
  await h.dialogue(...DEMO);
  const status = async () => (await h.actions())[0]!;
  return { h, calendar, calls, outbox, status };
}

describe('identificadores de evento', () => {
  it('base32hex coincide con los vectores de RFC 4648 (en minúsculas y sin relleno)', () => {
    const encode = (text: string) => base32hex(new TextEncoder().encode(text));
    expect(encode('')).toBe('');
    expect(encode('f')).toBe('co');
    expect(encode('fo')).toBe('cpng');
    expect(encode('foo')).toBe('cpnmu');
    expect(encode('foob')).toBe('cpnmuog');
    expect(encode('fooba')).toBe('cpnmuoj1');
    expect(encode('foobar')).toBe('cpnmuoj1e8');
  });

  it('dependen solo de la propuesta y de la clave de la instalación', async () => {
    const a = (await harness()).deps.fingerprint;
    const b = (await harness()).deps.fingerprint;
    const id = eventId(a, 'r-1');
    expect(id).toMatch(EVENT_ID_PATTERN);
    expect(id).toHaveLength(34);
    expect(eventId(a, 'r-1')).toBe(id);
    expect(eventId(a, 'r-2')).not.toBe(id);
    // Otra instalación (otra clave) no puede calcular ni adivinar este identificador.
    expect(eventId(b, 'r-1')).not.toBe(id);
  });
});

describe('«sí, guárdalo» deja una acción pendiente', () => {
  it('en la misma transacción que consume la lectura, y una sola aunque se repita', async () => {
    const { h } = await setup();
    await h.say('sí, guárdalo');
    const [proposal] = await h.proposals();
    const actions = await h.actions();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      proposalId: proposal!.id,
      status: 'pendiente',
      attempts: 0,
      type: 'calendar.create',
      eventId: eventId(h.deps.fingerprint, proposal!.id),
    });
    expect(actions[0]!.approvalId).toBe((await h.approvals())[0]!.id);
    expect((await h.audit()).map((e) => e.event)).toContain('accion_encolada');
  });

  it('no escribe nada en el calendario hasta que la cola trabaja', async () => {
    const { calendar, calls } = await setup();
    expect(calendar.all()).toEqual([]);
    expect(calls).toEqual({ insert: 0, get: 0 });
  });
});

describe('ejecución idempotente', () => {
  it('crea el evento una sola vez, con el ID de la propuesta, y consume la aprobación', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    expect(await outbox().procesar()).toBe(1);
    const [event] = calendar.all();
    const [proposal] = await h.proposals();
    expect(event).toMatchObject({
      id: eventId(h.deps.fingerprint, proposal!.id),
      calendarId: CALENDAR,
      summary: '[Entrega] informe mensual',
      start: '2026-12-23T00:30:00.000Z',
      status: 'confirmed',
      properties: { jv_hash: proposal!.payloadHash, jv_dedupe: proposal!.dedupeKey },
    });
    expect(await status()).toMatchObject({ status: 'hecha', attempts: 1, errorCode: null });
    expect((await h.approvals())[0]!.consumedAt).toEqual(expect.any(Number));

    expect(await outbox().procesar()).toBe(0);
    expect(calls.insert).toBe(1);
    expect(calendar.all()).toHaveLength(1);
  });

  it('dos procesos a la vez crean un solo evento', async () => {
    const { calendar, calls, outbox } = await setup();
    await Promise.all([outbox().procesar(), outbox().procesar(), outbox().procesar()]);
    expect(calls.insert).toBe(1);
    expect(calendar.all()).toHaveLength(1);
  });

  it('la auditoría de la cola solo guarda la propuesta y un código', async () => {
    const { h, outbox } = await setup();
    await outbox().procesar();
    const events = (await h.audit()).filter((e) => e.event.startsWith('accion_'));
    expect(events.map((e) => e.event)).toEqual([
      'accion_encolada',
      'accion_enviada',
      'accion_hecha',
    ]);
    expect(JSON.stringify(events)).not.toContain('informe');
  });

  it('un evento sin contenido (retirado por la purga) no se crea', async () => {
    const { h, calendar, outbox, status } = await setup();
    await h.store.transaction((tx) => {
      const proposal = tx.listProposals()[0]!;
      tx.updateProposal({ ...proposal, payload: null });
    });
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'fallida', errorCode: 'sin_contenido' });
    expect(calendar.all()).toEqual([]);
  });
});

describe('una autorización que no vale no escribe nada (SEC-RET-04)', () => {
  it('con la aprobación vencida pide otra y no llama al calendario', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    await h.wait(5 * 60_000 + 1_000);
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'requiere_aprobacion', errorCode: 'vencida' });
    expect(calls).toEqual({ insert: 0, get: 0 });
    expect(calendar.all()).toEqual([]);
  });

  it.each([
    ['una suspensión del equipo', (h: Harness) => h.jump(31_000)],
    ['reiniciar el proceso', (h: Harness) => h.restart()],
    [
      'dos fallos de red en un minuto',
      async (h: Harness) => {
        await h.runtime.falloDeRed();
        await h.runtime.falloDeRed();
      },
    ],
  ])('tras %s no ejecuta la aprobación de antes: solo mira el calendario', async (_, change) => {
    const { h, calendar, calls, outbox, status } = await setup();
    await change(h);
    await outbox().procesar();
    expect(await status()).toMatchObject({
      status: 'requiere_aprobacion',
      errorCode: 'no_ocurrio',
    });
    expect(calls).toEqual({ insert: 0, get: 1 });
    expect(calendar.all()).toEqual([]);
  });

  it('una suspensión entre el reclamo y el envío cancela el envío', async () => {
    const { h, calendar, calls, status } = await setup();
    const runtime = {
      tick: () => h.runtime.tick(),
      exitoDeRed: () => h.runtime.exitoDeRed(),
      falloDeRed: () => h.runtime.falloDeRed(),
      observarReloj: async () => {
        h.clock.advance(31_000);
        await h.runtime.tick();
      },
    } as unknown as Runtime;
    const { proxy } = spied(calendar);
    await new Outbox(h.deps, runtime, proxy).procesar();
    expect(await status()).toMatchObject({
      status: 'requiere_aprobacion',
      errorCode: 'cambio_de_epoca',
    });
    expect(calls.insert).toBe(0);
    expect(calendar.all()).toEqual([]);
  });
});

describe('la autorización se vuelve a comprobar justo antes de escribir', () => {
  /**
   * Un reintento: el primer intento deja la acción `incierta` sin crear nada, y durante la consulta
   * previa del segundo ocurre `during` (el calendario responde que el evento no existe).
   */
  async function slowLookup(during: (h: Harness) => Promise<void>) {
    const ctx = await setup((c) => c.inject('timeout'));
    const { h, calendar, calls, outbox } = ctx;
    await outbox().procesar();
    expect(calendar.all()).toEqual([]);
    const insertsBefore = calls.insert;
    await h.wait(1_000);
    const slow = {
      backend: 'fake' as const,
      insert: (...args: Parameters<FakeCalendar['insert']>) => {
        calls.insert += 1;
        return calendar.insert(...args);
      },
      get: async (...args: Parameters<FakeCalendar['get']>) => {
        calls.get += 1;
        const found = await calendar.get(...args);
        await during(h);
        return found;
      },
      findByDedupe: calendar.findByDedupe.bind(calendar),
      list: calendar.list.bind(calendar),
    };
    await new Outbox(h.deps, h.runtime, slow).procesar();
    return { ...ctx, insertsBefore };
  }

  it('si la aprobación vence durante la consulta, no escribe y pide otra confirmación', async () => {
    const { h, calendar, calls, insertsBefore, outbox, status } = await slowLookup(async (h) => {
      // Con el proceso encendido (pasos de 30 s): el tiempo pasa sin que haya una suspensión.
      await h.wait(5 * 60_000);
    });
    expect(calls.get).toBe(1);
    expect(calls.insert).toBe(insertsBefore);
    expect(calendar.all()).toEqual([]);
    expect(await status()).toMatchObject({ status: 'requiere_aprobacion', errorCode: 'vencida' });

    // Misma propuesta, misma acción y mismo ID: una confirmación nueva la deja pasar.
    const before = await status();
    await h.open();
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
    expect(await status()).toMatchObject({
      id: before.id,
      proposalId: before.proposalId,
      eventId: before.eventId,
      status: 'pendiente',
    });
    await outbox().procesar();
    expect(calendar.all().map((e) => e.id)).toEqual([before.eventId]);
  });

  it('si cambia la época durante la consulta, no escribe y pide otra confirmación', async () => {
    const { calendar, calls, insertsBefore, status } = await slowLookup(async (h) => {
      await h.jump(31_000);
    });
    expect(calls.get).toBe(1);
    expect(calls.insert).toBe(insertsBefore);
    expect(calendar.all()).toEqual([]);
    expect(await status()).toMatchObject({
      status: 'requiere_aprobacion',
      errorCode: 'cambio_de_epoca',
    });
  });
});

describe('fallos inciertos (SEC-RET-01)', () => {
  it('si el evento se creó y la respuesta se perdió, el reintento lo reconoce y no duplica', async () => {
    const { h, calendar, outbox, status } = await setup((c) => c.inject('after_insert'));
    await outbox().procesar();
    expect(await status()).toMatchObject({
      status: 'incierta',
      errorCode: 'tiempo_agotado',
      attempts: 1,
      retryAt: h.clock.now() + 1_000,
    });
    expect(calendar.all()).toHaveLength(1);

    // Antes de que pase la espera no se toca nada.
    expect(await outbox().procesar()).toBe(0);
    await h.wait(1_000);
    expect(await outbox().procesar()).toBe(1);
    expect(await status()).toMatchObject({ status: 'hecha', attempts: 2 });
    expect(calendar.all()).toHaveLength(1);
  });

  it('si la solicitud se perdió, el reintento mira primero, no encuentra nada y lo crea con el mismo ID', async () => {
    const { h, calendar, calls, outbox, status } = await setup((c) => c.inject('timeout'));
    await outbox().procesar();
    expect(calendar.all()).toEqual([]);
    const id = (await status()).eventId;
    await h.wait(1_000);
    await outbox().procesar();
    expect(calls.get).toBe(1);
    expect(calendar.all().map((e) => e.id)).toEqual([id]);
    expect(await status()).toMatchObject({ status: 'hecha', attempts: 2 });
  });

  it('la espera crece de forma exponencial', async () => {
    const { h, calendar, outbox, status } = await setup((c) => c.inject('timeout', { count: 3 }));
    const waits: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      await outbox().procesar();
      const action = await status();
      waits.push(action.retryAt! - h.clock.now());
      await h.wait(action.retryAt! - h.clock.now());
    }
    expect(waits).toEqual([1_000, 2_000, 4_000]);
    expect(calendar.all()).toEqual([]);
  });

  it('sin red no se inventa nada: queda incierta y sin eventos', async () => {
    const { calendar, calls, outbox, status } = await setup((c) => c.inject('network_down'));
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'incierta', errorCode: 'sin_red' });
    expect(calendar.all()).toEqual([]);
    expect(calls.insert).toBe(1);
  });

  it('con la red caída varios intentos no pasan de tres ni salen de la época', async () => {
    const { h, calendar, calls, outbox, status } = await setup((c) => c.inject('network_down'));
    for (let i = 0; i < 6; i += 1) {
      await outbox().procesar();
      await h.wait(5_000);
    }
    expect(calls.insert).toBeLessThanOrEqual(3);
    expect(calendar.all()).toEqual([]);
    expect(['incierta', 'requiere_aprobacion']).toContain((await status()).status);
  });
});

describe('identificador ya usado (SEC-RET-07)', () => {
  const preload = (hash?: string) => async (h: Harness, calendar: FakeCalendar) => {
    const [proposal] = await h.proposals();
    const action = (await h.actions())[0]!;
    await calendar.insert(
      CALENDAR,
      toCalendarEvent(CALENDAR, proposal!.payload!, {
        eventId: action.eventId,
        proposalId: proposal!.id,
        payloadHash: hash ?? proposal!.payloadHash,
        dedupe: proposal!.dedupeKey,
        deliveryReminders: [1440, 120],
      }),
    );
    return action;
  };

  it('si el evento ya existe con el mismo contenido, queda hecha sin duplicar', async () => {
    const { h, calendar, outbox, status } = await setup();
    await preload()(h, calendar);
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'hecha' });
    expect(calendar.all()).toHaveLength(1);
  });

  it('un evento que la persona borró (cancelled) nunca se recrea', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    const action = await preload()(h, calendar);
    calendar.cancel(CALENDAR, action.eventId);
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'cancelada_por_usuario' });
    expect(await outbox().procesar()).toBe(0);
    expect(calls.insert).toBe(1);
    expect(calendar.all()).toHaveLength(1);
    expect(await calendar.list(CALENDAR)).toEqual([]);
  });

  it('si el identificador pertenece a otro contenido, falla sin tocarlo', async () => {
    const { h, calendar, outbox, status } = await setup();
    await preload('otro-hash')(h, calendar);
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'fallida', errorCode: 'id_en_uso' });
    expect(calendar.all()[0]!.properties['jv_hash']).toBe('otro-hash');
  });
});

describe('reconciliación por época (SEC-RET-01, 02 y 04)', () => {
  /** Lo que queda en la base si el proceso muere con la acción en vuelo. */
  const crashed = async (h: Harness, status: 'en_vuelo' | 'incierta' = 'en_vuelo') =>
    h.store.transaction((tx) => {
      const action = tx.listActions()[0]!;
      tx.updateAction({ ...action, status, attempts: 1, epoch: 'epoca-muerta' });
      tx.updateApproval({ ...tx.getApproval(action.approvalId)!, consumedAt: h.clock.now() });
    });

  it('SEC-RET-01: cayó tras insertar y antes de confirmar; queda hecha y sin duplicado', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    await outbox().procesar();
    // El evento está en el calendario, pero la base nunca se enteró.
    await h.store.transaction((tx) =>
      tx.updateAction({ ...tx.listActions()[0]!, status: 'en_vuelo' }),
    );
    await h.restart();
    expect(await outbox().reconciliar()).toBe(1);
    expect(await status()).toMatchObject({ status: 'hecha' });
    expect(calendar.all()).toHaveLength(1);
    expect(calls.insert).toBe(1);
  });

  it('SEC-RET-01: la respuesta se perdió y el proceso se reinició; no se duplica', async () => {
    const { h, calendar, calls, outbox, status } = await setup((c) => c.inject('after_insert'));
    await outbox().procesar();
    await h.restart();
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'hecha' });
    expect(calendar.all()).toHaveLength(1);
    expect(calls.insert).toBe(1);
  });

  it('SEC-RET-02: si el evento no existe pide una aprobación nueva y no ejecuta nada', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    await crashed(h);
    await h.restart();
    await outbox().procesar();
    expect(await status()).toMatchObject({
      status: 'requiere_aprobacion',
      errorCode: 'no_ocurrio',
    });
    expect(calls).toEqual({ insert: 0, get: 1 });
    expect(calendar.all()).toEqual([]);
    // Y sigue sin ejecutarse por más que pase el tiempo.
    await h.wait(60_000);
    expect(await outbox().procesar()).toBe(0);
    expect(calls.insert).toBe(0);
  });

  it('una acción incierta de otra época sin evento tampoco se reintenta sola', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    await crashed(h, 'incierta');
    await h.restart();
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'requiere_aprobacion' });
    expect(calls.insert).toBe(0);
    expect(calendar.all()).toEqual([]);
  });

  it('un evento cancelado por la persona se reconoce y no se recrea', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    await outbox().procesar();
    const { eventId: id } = await status();
    calendar.cancel(CALENDAR, id);
    await h.store.transaction((tx) =>
      tx.updateAction({ ...tx.listActions()[0]!, status: 'en_vuelo' }),
    );
    await h.restart();
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'cancelada_por_usuario' });
    expect(calls.insert).toBe(1);
    expect(await calendar.list(CALENDAR)).toEqual([]);
    // Ni se ofrece de nuevo al abrir la sesión.
    expect(await h.open()).toBe('Hola. ¿Qué necesitas?');
  });

  it('el identificador de otro contenido no se toca', async () => {
    const { h, calendar, outbox, status } = await setup();
    await crashed(h);
    const [proposal] = await h.proposals();
    await calendar.insert(
      CALENDAR,
      toCalendarEvent(CALENDAR, proposal!.payload!, {
        eventId: (await status()).eventId,
        proposalId: proposal!.id,
        payloadHash: 'otro',
        dedupe: proposal!.dedupeKey,
        deliveryReminders: [],
      }),
    );
    await h.restart();
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'fallida', errorCode: 'id_en_uso' });
  });

  it('sin red la verificación no concluye nada y no escribe; al volver, se resuelve', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    await crashed(h);
    await h.restart();
    calendar.inject('network_down', { operations: ['get'] });
    await outbox().procesar();
    expect(await status()).toMatchObject({
      status: 'incierta',
      errorCode: 'sin_red',
      retryAt: null,
    });
    expect(calls.insert).toBe(0);

    calendar.clearFaults();
    await outbox().procesar();
    expect(await status()).toMatchObject({ status: 'requiere_aprobacion' });
    expect(calls.insert).toBe(0);
  });

  it('una pendiente que no se pudo verificar sigue pendiente, sin ejecutarse', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    await h.restart();
    calendar.inject('network_down', { operations: ['get'] });
    await outbox().reconciliar();
    expect(await status()).toMatchObject({ status: 'pendiente' });
    expect(calls.insert).toBe(0);
  });

  it('la caída de red que cambia la época deja la acción para una nueva aprobación', async () => {
    const { h, calendar, calls, outbox, status } = await setup();
    calendar.inject('network_down', { operations: ['insert', 'get'] });
    await outbox().procesar();
    await h.wait(2_000);
    await outbox().procesar();
    calendar.clearFaults();
    await h.wait(5_000);
    await outbox().procesar();
    await outbox().procesar();
    expect(calendar.all()).toEqual([]);
    expect(calls.insert).toBeLessThanOrEqual(2);
    expect(['requiere_aprobacion', 'incierta']).toContain((await status()).status);
  });

  it('solo lee: la reconciliación no cambia lo que otra época dejó hecho', async () => {
    const { h, outbox, status } = await setup();
    await outbox().procesar();
    const before = await status();
    await h.restart();
    expect(await outbox().reconciliar()).toBe(0);
    expect(await status()).toEqual(before);
  });
});

describe('reaprobación por voz: misma propuesta, mismo identificador (SEC-RET-07)', () => {
  /** El proceso se reinicia antes de que la cola trabaje: la aprobación quedó vieja. */
  async function stale() {
    const ctx = await setup();
    await ctx.h.restart();
    await ctx.outbox().procesar();
    expect((await ctx.status()).status).toBe('requiere_aprobacion');
    return ctx;
  }

  it('al abrir la sesión se lee de nuevo lo que no llegó y no se guarda nada solo', async () => {
    const { h, calendar, calls } = await stale();
    expect(await h.open()).toBe(
      'Hola. Lo que aprobaste antes no llegó al calendario. ' +
        'Entrega «informe mensual»: vence el martes 22 de diciembre de 2026 a las 20:00, ' +
        'hora de Guayaquil, en el calendario simulado «Jarvis Pruebas». ' +
        'Para guardarla di «sí, guárdalo».',
    );
    expect(calls.insert).toBe(0);
    expect(calendar.all()).toEqual([]);
    expect((await h.approvals()).length).toBe(1);
  });

  it('«sí, guárdalo» crea una aprobación nueva sobre la misma propuesta y el mismo ID', async () => {
    const { h, calendar, outbox, status } = await stale();
    const before = await status();
    await h.open();
    const output = await h.send({ texto: 'sí, guárdalo' });
    expect(output.respuesta).toBe('Guardada.');
    expect(output.efectos).toEqual([
      { tipo: 'evento_aprobado', propuesta: before.proposalId, reaprobado: true },
    ]);

    const actions = await h.actions();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      id: before.id,
      proposalId: before.proposalId,
      eventId: before.eventId,
      status: 'pendiente',
      attempts: 0,
      errorCode: null,
    });
    expect(actions[0]!.approvalId).not.toBe(before.approvalId);
    expect(await h.proposals()).toHaveLength(1);
    expect(await h.approvals()).toHaveLength(2);

    await outbox().procesar();
    expect(calendar.all().map((e) => e.id)).toEqual([before.eventId]);
    expect(await status()).toMatchObject({ status: 'hecha' });
  });

  it('la confirmación vieja (de antes de la desconexión) no sirve: hay que leer de nuevo', async () => {
    const { h, outbox, status } = await stale();
    await h.open();
    await h.restart();
    const reply = await h.say('sí, guárdalo');
    expect(reply).toContain('Esa lectura ya venció.');
    expect((await status()).status).toBe('requiere_aprobacion');
    await outbox().procesar();
    expect((await status()).status).toBe('requiere_aprobacion');
  });

  it('descartar lo que no llegó lo cierra y no se vuelve a ofrecer', async () => {
    const { h, status } = await stale();
    await h.open();
    await h.say('descarta la captura');
    await h.say('sí, descártalo');
    expect(await status()).toMatchObject({ status: 'fallida', errorCode: 'descartada' });
    expect(await h.open()).toBe('Hola. ¿Qué necesitas?');
  });

  it('varias acciones se leen juntas y se aprueban con una sola confirmación', async () => {
    const { h, outbox } = await setup();
    await h.dialogue('agrega una prueba', 'química', 'el viernes a las 3 de la tarde', 'una hora');
    await h.say('sí, guárdalo');
    await h.restart();
    await outbox().procesar();
    expect((await h.actions()).map((a) => a.status)).toEqual([
      'requiere_aprobacion',
      'requiere_aprobacion',
    ]);
    const reading = await h.open();
    expect(reading).toMatch(/^Hola\. 2 cosas que aprobaste antes no llegaron al calendario\./);
    expect(reading).toMatch(/1\. Entrega «informe mensual»[^]*2\. Prueba «química»/);
    expect(await h.say('sí, guárdalo')).toBe('Guardadas.');
    await outbox().procesar();
    expect((await h.actions()).map((a) => a.status)).toEqual(['hecha', 'hecha']);
  });

  it('no se mezcla con lo que la persona venía capturando', async () => {
    const { h } = await stale();
    await h.say('agrega una prueba');
    await h.say('química');
    await h.say('cancela');
    const reading = await h.open();
    expect(reading).toContain('Entrega «informe mensual»');
    expect(reading).toContain('Quedan sin completar y no se guardan ahora: Prueba «química».');
  });

  it('con la propuesta ya sin contenido (purgada) no se ofrece', async () => {
    const { h } = await stale();
    await h.store.transaction((tx) =>
      tx.updateProposal({ ...tx.listProposals()[0]!, payload: null }),
    );
    expect(await h.open()).toBe('Hola. ¿Qué necesitas?');
  });
});

describe('con un calendario remoto: la autorización se comprueba al enviar y el tiempo es limitado', () => {
  /** El envío tarda (renovar credenciales, red lenta): `during` ocurre antes de que salga nada. */
  async function slowInsert(during: (h: Harness) => Promise<void>) {
    const ctx = await setup();
    const { h, calendar, calls } = ctx;
    const slow: CalendarPort = {
      backend: 'fake',
      insert: async (...args) => {
        calls.insert += 1;
        await during(h);
        return calendar.insert(...args);
      },
      get: calendar.get.bind(calendar),
      findByDedupe: calendar.findByDedupe.bind(calendar),
      list: calendar.list.bind(calendar),
    };
    await new Outbox(h.deps, h.runtime, slow).procesar();
    return ctx;
  }

  it('si la aprobación vence mientras se renuevan credenciales, no sale nada y se pide otra', async () => {
    const { h, calendar, calls, outbox, status } = await slowInsert((h) =>
      h.wait(5 * 60_000 + 30_000),
    );
    expect(calls.insert).toBe(1);
    expect(calendar.all()).toEqual([]);
    expect(await status()).toMatchObject({ status: 'requiere_aprobacion', errorCode: 'vencida' });

    // La misma propuesta y el mismo ID: otra confirmación y el evento se crea una sola vez.
    const before = await status();
    await h.open();
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
    await outbox().procesar();
    expect(calendar.all().map((e) => e.id)).toEqual([before.eventId]);
    expect(await h.proposals()).toHaveLength(1);
    expect(await status()).toMatchObject({ id: before.id, status: 'hecha' });
  });

  it('si cambia la época en ese tiempo, no sale nada', async () => {
    const { calendar, status } = await slowInsert((h) => h.jump(31_000));
    expect(calendar.all()).toEqual([]);
    expect(await status()).toMatchObject({
      status: 'requiere_aprobacion',
      errorCode: 'cambio_de_epoca',
    });
  });

  it('la señal vencida deja la acción incierta y no se empieza nada más', async () => {
    const { h, calendar, status } = await setup();
    const stop = new AbortController();
    const slow: CalendarPort = {
      backend: 'fake',
      insert: async (...args) => {
        stop.abort();
        return calendar.insert(...args);
      },
      get: calendar.get.bind(calendar),
      findByDedupe: calendar.findByDedupe.bind(calendar),
      list: calendar.list.bind(calendar),
    };
    await new Outbox(h.deps, h.runtime, slow).procesar({ signal: stop.signal });
    expect(await status()).toMatchObject({ status: 'incierta', errorCode: 'tiempo_agotado' });
    expect(calendar.all()).toEqual([]);
  });

  it('con la señal ya vencida no se consulta ni se escribe: todo queda como estaba', async () => {
    const { h, calls, outbox, status } = await setup();
    const stop = new AbortController();
    stop.abort();
    expect(await outbox().procesar({ signal: stop.signal })).toBe(0);
    expect(calls).toEqual({ insert: 0, get: 0 });
    expect((await status()).status).toBe('pendiente');
    // Sin límite, la misma acción sigue su curso.
    expect(await outbox().procesar()).toBe(1);
    expect((await status()).status).toBe('hecha');
    void h;
  });

  it.each([
    [new CalendarAuthError(), 'requiere_aprobacion', 'google_requiere_autorizacion'],
    [new CalendarRejectedError('prohibido'), 'fallida', 'rechazada_prohibido'],
    [
      new CalendarRejectedError('destino_no_disponible'),
      'fallida',
      'rechazada_destino_no_disponible',
    ],
    [new CalendarRejectedError('cuota'), 'fallida', 'rechazada_cuota'],
    [new CalendarUncertainError(), 'incierta', 'incierto'],
  ] as const)('%s → %s (%s)', async (error, expected, code) => {
    const { h, calendar, status } = await setup();
    const failing: CalendarPort = {
      backend: 'fake',
      insert: () => Promise.reject(error),
      get: calendar.get.bind(calendar),
      findByDedupe: calendar.findByDedupe.bind(calendar),
      list: calendar.list.bind(calendar),
    };
    await new Outbox(h.deps, h.runtime, failing).procesar();
    expect(await status()).toMatchObject({ status: expected, errorCode: code });
    expect(calendar.all()).toEqual([]);
    // Lo rechazado no se repite solo, ni siquiera pasado el tiempo.
    await h.wait(60_000);
    const inserts: number[] = [];
    const again: CalendarPort = {
      ...failing,
      insert: (...args) => {
        inserts.push(1);
        return failing.insert(...args);
      },
    };
    await new Outbox(h.deps, h.runtime, again).procesar();
    if (expected !== 'incierta') expect(inserts).toEqual([]);
  });

  it('un destino que este proceso no atiende no se escribe, ni se consulta, ni cambia de estado', async () => {
    const { h, calls, calendar, status } = await setup();
    const outbox = new Outbox(h.deps, h.runtime, calendar, { serves: () => false });
    expect(await outbox.procesar()).toBe(0);
    expect(calls).toEqual({ insert: 0, get: 0 });
    expect(await status()).toMatchObject({ status: 'pendiente', errorCode: null });
    // Si pasa a atenderlo, sigue con la misma acción.
    const serving = new Outbox(h.deps, h.runtime, calendar, { serves: (d) => d === CALENDAR });
    expect(await serving.procesar()).toBe(1);
    expect((await status()).status).toBe('hecha');
  });

  it('tampoco se reconcilia lo que corresponde a otro destino', async () => {
    const { h, calendar, status } = await setup();
    await h.restart();
    const outbox = new Outbox(h.deps, h.runtime, calendar, { serves: () => false });
    expect(await outbox.reconciliar()).toBe(0);
    expect((await status()).status).toBe('pendiente');
  });
});
