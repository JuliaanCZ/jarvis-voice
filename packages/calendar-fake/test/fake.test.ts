import { describe, expect, it } from 'vitest';

import {
  CalendarConflictError,
  CalendarNetworkError,
  CalendarTimeoutError,
} from '../../core/src/calendar/port.js';
import {
  CALENDAR,
  describeCalendarContract,
  sampleEvent,
} from '../../core/test/calendar-contract.js';
import { FakeCalendar } from '../src/index.js';

describeCalendarContract('calendar-fake', async () => {
  const calendar = new FakeCalendar();
  return { calendar, cancel: (calendarId, eventId) => calendar.cancel(calendarId, eventId) };
});

describe('calendar-fake: fallos inyectables', () => {
  it('after_insert crea el evento y pierde la respuesta', async () => {
    const calendar = new FakeCalendar();
    calendar.inject('after_insert');
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarTimeoutError,
    );
    expect(await calendar.get(CALENDAR, 'jv0001')).toMatchObject({ status: 'confirmed' });
    // El fallo era de una sola llamada: un reintento ya recibe el 409 del identificador repetido.
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarConflictError,
    );
  });

  it('timeout no aplica nada y no responde', async () => {
    const calendar = new FakeCalendar();
    calendar.inject('timeout');
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarTimeoutError,
    );
    expect(await calendar.get(CALENDAR, 'jv0001')).toBeNull();
    await calendar.insert(CALENDAR, sampleEvent(1));
  });

  it('network_down afecta a todas las operaciones hasta que se retira', async () => {
    const calendar = new FakeCalendar();
    calendar.inject('network_down');
    for (const attempt of [
      () => calendar.insert(CALENDAR, sampleEvent(1)),
      () => calendar.get(CALENDAR, 'jv0001'),
      () => calendar.findByDedupe(CALENDAR, 'x'),
      () => calendar.list(CALENDAR),
    ]) {
      await expect(attempt()).rejects.toBeInstanceOf(CalendarNetworkError);
    }
    calendar.clearFaults();
    expect(await calendar.list(CALENDAR)).toEqual([]);
  });

  it('un fallo con cuenta se consume y limita sus operaciones', async () => {
    const calendar = new FakeCalendar();
    calendar.inject('network_down', { count: 2, operations: ['insert'] });
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarNetworkError,
    );
    // Las demás operaciones no están afectadas.
    expect(await calendar.get(CALENDAR, 'jv0001')).toBeNull();
    await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
      CalendarNetworkError,
    );
    await calendar.insert(CALENDAR, sampleEvent(1));
  });

  it('timeout también puede afectar a una consulta', async () => {
    const calendar = new FakeCalendar();
    calendar.inject('timeout', { operations: ['get'] });
    await expect(calendar.get(CALENDAR, 'jv0001')).rejects.toBeInstanceOf(CalendarTimeoutError);
    expect(await calendar.get(CALENDAR, 'jv0001')).toBeNull();
  });
});

describe('calendar-fake: estado entre procesos', () => {
  it('se guarda y se restaura con sus eventos, cancelados y etags', async () => {
    const calendar = new FakeCalendar();
    await calendar.insert(CALENDAR, sampleEvent(1));
    await calendar.insert(CALENDAR, sampleEvent(2));
    calendar.cancel(CALENDAR, 'jv0002');

    const restored = FakeCalendar.restore(JSON.parse(JSON.stringify(calendar.snapshot())));
    expect(restored.all()).toEqual(calendar.all());
    // La numeración de etags continúa: no repite ninguno.
    const next = await restored.insert(CALENDAR, sampleEvent(3));
    const used = calendar.all().map((e) => e.etag);
    expect(used).not.toContain(next.etag);
    await expect(restored.insert(CALENDAR, sampleEvent(2))).rejects.toBeInstanceOf(
      CalendarConflictError,
    );
  });

  it('no restaura un estado que no tiene la forma exacta', () => {
    for (const bad of [
      null,
      {},
      { version: 2, counter: 0, events: [] },
      { version: 1, counter: '0', events: [] },
      { version: 1, counter: 0, events: {} },
      { version: 1, counter: 0, events: [{ id: 1 }] },
      { version: 1, counter: 0, events: [null] },
    ]) {
      expect(() => FakeCalendar.restore(bad)).toThrow('estado del calendario simulado no válido');
    }
  });

  it('cancelar un evento que no existe falla', () => {
    expect(() => new FakeCalendar().cancel(CALENDAR, 'jv9999')).toThrow('no existe ese evento');
  });

  it('los fallos armados no viajan en el estado', async () => {
    const calendar = new FakeCalendar();
    calendar.inject('network_down');
    const restored = FakeCalendar.restore(calendar.snapshot());
    expect(await restored.list(CALENDAR)).toEqual([]);
  });
});
