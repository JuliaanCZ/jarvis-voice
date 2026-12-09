/** Batería de contrato: todo calendario (simulado o real) debe pasarla. */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  CalendarConflictError,
  CalendarTimeoutError,
  CalendarWriteRefusedError,
  eventSummary,
  toCalendarEvent,
  type CalendarEvent,
  type CalendarPort,
  type EventIdentity,
  type EventPayload,
  type NewCalendarEvent,
} from '../src/calendar/index.js';
import { samplePayload } from './store-contract.js';

export const CALENDAR = 'cal-1';

export const identity = (n: number, extra: Partial<EventIdentity> = {}): EventIdentity => ({
  eventId: `jv${String(n).padStart(4, '0')}`,
  proposalId: `r-${n}`,
  payloadHash: `hash-${n}`,
  dedupe: `dedupe-${n}`,
  deliveryReminders: [1440, 120],
  ...extra,
});

export const sampleEvent = (
  n: number,
  payload: Partial<EventPayload> = {},
  extra: Partial<EventIdentity> = {},
): NewCalendarEvent =>
  toCalendarEvent(CALENDAR, { ...samplePayload(`evento ${n}`), ...payload }, identity(n, extra));

export interface CalendarHarness {
  calendar: CalendarPort;
  /** Lo que haría la persona al borrar el evento desde su calendario. */
  cancel(calendarId: string, eventId: string): void | Promise<void>;
}

export function describeCalendarContract(name: string, open: () => Promise<CalendarHarness>): void {
  describe(`contrato de calendario: ${name}`, () => {
    let calendar: CalendarPort;
    let cancel: CalendarHarness['cancel'];
    beforeEach(async () => {
      ({ calendar, cancel } = await open());
    });

    it('una entrega termina a la hora límite y no bloquea el tiempo (plan §5.1)', async () => {
      const event = await calendar.insert(CALENDAR, sampleEvent(1));
      expect(event).toMatchObject({
        id: 'jv0001',
        calendarId: CALENDAR,
        status: 'confirmed',
        summary: '[Entrega] evento 1',
        start: '2026-12-23T00:30:00.000Z',
        end: '2026-12-23T01:00:00.000Z',
        transparency: 'transparent',
        reminders: [1440, 120],
        properties: {
          jv_kind: 'entrega',
          jv_proposal: 'r-1',
          jv_hash: 'hash-1',
          jv_dedupe: 'dedupe-1',
        },
      });
      expect(event.etag).toEqual(expect.any(String));
    });

    it('una prueba y un bloque de estudio son opacos y llevan su entrega', async () => {
      const study = await calendar.insert(
        CALENDAR,
        sampleEvent(2, {
          tipo: 'estudio',
          titulo: 'repasar',
          duracion: 60,
          entrega: { propuesta: 'r-1', titulo: 'informe' },
        }),
      );
      expect(study).toMatchObject({
        summary: '[Estudio] repasar',
        transparency: 'opaque',
        reminders: [],
        properties: { jv_kind: 'estudio', jv_entrega: 'r-1' },
      });
      const test = await calendar.insert(CALENDAR, sampleEvent(3, { tipo: 'prueba' }));
      expect(test.summary).toBe('[Prueba] evento 3');
      expect(test.transparency).toBe('opaque');
      expect(new Set([study.colorId, test.colorId]).size).toBe(2);
    });

    it('un identificador repetido da 409 y no cambia el evento', async () => {
      const first = await calendar.insert(CALENDAR, sampleEvent(1));
      await expect(
        calendar.insert(CALENDAR, { ...sampleEvent(1), summary: 'otro' }),
      ).rejects.toBeInstanceOf(CalendarConflictError);
      expect(await calendar.get(CALENDAR, 'jv0001')).toEqual(first);
    });

    it('el mismo identificador en otro calendario es otro evento', async () => {
      await calendar.insert(CALENDAR, sampleEvent(1));
      await calendar.insert('cal-2', { ...sampleEvent(1), calendarId: 'cal-2' });
      expect(await calendar.list('cal-2')).toHaveLength(1);
      expect(await calendar.list(CALENDAR)).toHaveLength(1);
    });

    it('busca por identificador y devuelve null si no existe', async () => {
      await calendar.insert(CALENDAR, sampleEvent(1));
      expect((await calendar.get(CALENDAR, 'jv0001'))?.summary).toBe(
        eventSummary(samplePayload('evento 1')),
      );
      expect(await calendar.get(CALENDAR, 'jv9999')).toBeNull();
      expect(await calendar.get('cal-2', 'jv0001')).toBeNull();
    });

    it('busca por jv_dedupe solo entre los no cancelados', async () => {
      await calendar.insert(CALENDAR, sampleEvent(1, {}, { dedupe: 'igual' }));
      await calendar.insert(CALENDAR, sampleEvent(2, {}, { dedupe: 'otra' }));
      expect((await calendar.findByDedupe(CALENDAR, 'igual')).map((e) => e.id)).toEqual(['jv0001']);
      expect(await calendar.findByDedupe(CALENDAR, 'ninguna')).toEqual([]);
      expect(await calendar.findByDedupe('cal-2', 'igual')).toEqual([]);

      await cancel(CALENDAR, 'jv0001');
      expect(await calendar.findByDedupe(CALENDAR, 'igual')).toEqual([]);
    });

    it('un evento cancelado se ve como cancelado y su identificador no se reutiliza', async () => {
      const created = await calendar.insert(CALENDAR, sampleEvent(1));
      await cancel(CALENDAR, 'jv0001');
      const gone = await calendar.get(CALENDAR, 'jv0001');
      expect(gone).toMatchObject({ id: 'jv0001', status: 'cancelled' });
      expect(gone!.etag).not.toBe(created.etag);
      await expect(calendar.insert(CALENDAR, sampleEvent(1))).rejects.toBeInstanceOf(
        CalendarConflictError,
      );
      expect(await calendar.list(CALENDAR)).toEqual([]);
    });

    it('lista los eventos no cancelados por hora de inicio', async () => {
      const at = (iso: string): Partial<EventPayload> => ({ inicio: iso, fin: iso });
      await calendar.insert(CALENDAR, sampleEvent(3, at('2026-12-30T10:00:00.000Z')));
      await calendar.insert(CALENDAR, sampleEvent(1, at('2026-12-20T10:00:00.000Z')));
      await calendar.insert(CALENDAR, sampleEvent(2, at('2026-12-25T10:00:00.000Z')));
      await cancel(CALENDAR, 'jv0002');
      expect((await calendar.list(CALENDAR)).map((e) => e.id)).toEqual(['jv0001', 'jv0003']);
    });

    it('la comprobación previa se llama una vez, justo antes de escribir', async () => {
      const calls: string[] = [];
      await calendar.insert(CALENDAR, sampleEvent(1), {
        beforeSend: async () => {
          calls.push('antes');
          return null;
        },
      });
      expect(calls).toEqual(['antes']);
      expect(await calendar.get(CALENDAR, 'jv0001')).not.toBeNull();
    });

    it('si la comprobación previa niega el permiso, no se escribe nada', async () => {
      const refused = calendar.insert(CALENDAR, sampleEvent(1), {
        beforeSend: async () => 'cambio_de_epoca',
      });
      await expect(refused).rejects.toBeInstanceOf(CalendarWriteRefusedError);
      await expect(refused).rejects.toMatchObject({
        code: 'no_enviado',
        reason: 'cambio_de_epoca',
      });
      expect(await calendar.get(CALENDAR, 'jv0001')).toBeNull();
      // Nada quedó a medias: el mismo identificador se puede usar después.
      await calendar.insert(CALENDAR, sampleEvent(1));
    });

    it('una señal ya cancelada deja el resultado incierto y no escribe', async () => {
      const stopped = AbortSignal.abort();
      await expect(
        calendar.insert(CALENDAR, sampleEvent(1), { signal: stopped }),
      ).rejects.toBeInstanceOf(CalendarTimeoutError);
      await expect(calendar.get(CALENDAR, 'jv0001', { signal: stopped })).rejects.toBeInstanceOf(
        CalendarTimeoutError,
      );
      expect(await calendar.get(CALENDAR, 'jv0001')).toBeNull();
    });

    it('entrega copias: cambiarlas no cambia lo guardado', async () => {
      const created: CalendarEvent = await calendar.insert(CALENDAR, sampleEvent(1));
      created.summary = 'cambiado';
      created.properties['jv_hash'] = 'otro';
      const again = await calendar.get(CALENDAR, 'jv0001');
      expect(again?.summary).toBe('[Entrega] evento 1');
      expect(again?.properties['jv_hash']).toBe('hash-1');
    });
  });
}
