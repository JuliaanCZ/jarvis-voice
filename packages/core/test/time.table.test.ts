/**
 * Tabla de casos del resolutor con reloj fijo. Cada fila dice cuándo se dijo la expresión (hora
 * local de la zona), la expresión y lo que debe resolverse:
 *   fecha:  AAAA-MM-DD · A|B (dos candidatas) · pasada:AAAA-MM-DD · - (no dijo) · ? (no se entiende)
 *   hora:   HH:MM · franja H:MM (¿mañana o noche?) · doce:MM · medianoche · - · ?
 * El lunes 14 de diciembre de 2026 es la referencia de la demostración.
 */
import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';

import {
  resolveExpression,
  resolveInstant,
  resolveTimeAnswer,
  type Resolution,
  type TimeOutcome,
} from '../src/time/index.js';

const GUAYAQUIL = 'America/Guayaquil';
const NEW_YORK = 'America/New_York';

const MONDAY = '2026-12-14T10:00';

const showTime = (hora: TimeOutcome): string => {
  const at = (h: number, m: number) =>
    `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  switch (hora.tipo) {
    case 'hora':
      return at(hora.h, hora.m);
    case 'franja':
      return `franja ${hora.h}:${String(hora.m).padStart(2, '0')}`;
    case 'doce':
      return `doce:${String(hora.m).padStart(2, '0')}`;
    case 'medianoche':
      return 'medianoche';
    case 'ausente':
      return '-';
    case 'ilegible':
      return '?';
  }
};

const show = ({ fecha, hora }: Resolution): string => {
  const date =
    fecha.tipo === 'fecha'
      ? fecha.fecha
      : fecha.tipo === 'candidatas'
        ? fecha.fechas.join('|')
        : fecha.tipo === 'pasada'
          ? `pasada:${fecha.fecha}`
          : fecha.tipo === 'ausente'
            ? '-'
            : '?';
  return `${date} ${showTime(hora)}`;
};

type Row = readonly [said: string, expression: string, expected: string];

const resolve = ([said, expression]: Row, zone = GUAYAQUIL) =>
  show(
    resolveExpression(expression, {
      now: DateTime.fromISO(said, { zone }).toMillis(),
      zone,
    }),
  );

const at = (expression: string, expected: string): Row => [MONDAY, expression, expected];

const SECTIONS: Record<string, Row[]> = {
  'hoy, mañana y pasado mañana': [
    at('hoy', '2026-12-14 -'),
    at('mañana', '2026-12-15 -'),
    at('pasado mañana', '2026-12-16 -'),
    at('para mañana', '2026-12-15 -'),
    at('hoy a las 8 de la noche', '2026-12-14 20:00'),
    at('mañana a las 8', '2026-12-15 franja 8:00'),
    at('mañana a las 8 de la mañana', '2026-12-15 08:00'),
    at('pasado mañana a las 20:00', '2026-12-16 20:00'),
    at('mañana al mediodía', '2026-12-15 12:00'),
    at('mañana a medianoche', '2026-12-15 medianoche'),
    ['2026-12-31T23:00', 'mañana', '2027-01-01 -'],
    ['2026-12-20T23:59', 'mañana', '2026-12-21 -'],
  ],

  'un día de la semana: la próxima ocurrencia estrictamente futura': [
    at('el martes', '2026-12-15 -'),
    at('martes', '2026-12-15 -'),
    at('el lunes', '2026-12-21 -'),
    at('el miércoles', '2026-12-16 -'),
    at('el jueves', '2026-12-17 -'),
    at('el viernes', '2026-12-18 -'),
    at('el sábado', '2026-12-19 -'),
    at('el domingo', '2026-12-20 -'),
    ['2026-12-15T10:00', 'el martes', '2026-12-22 -'],
    ['2026-12-20T10:00', 'el lunes', '2026-12-21 -'],
    ['2026-12-31T10:00', 'el viernes', '2027-01-01 -'],
    at('el martes a las 8', '2026-12-15 franja 8:00'),
    at('el viernes a las 5 de la tarde', '2026-12-18 17:00'),
    at('el jueves a las 9 de la mañana', '2026-12-17 09:00'),
    at('vence el martes a las 8 de la noche', '2026-12-15 20:00'),
  ],

  '«el próximo martes» dicho en cada día de la semana: siempre dos candidatas': [
    ['2026-12-14T10:00', 'el próximo martes', '2026-12-15|2026-12-22 -'], // lunes
    ['2026-12-15T10:00', 'el próximo martes', '2026-12-22|2026-12-29 -'], // martes
    ['2026-12-16T10:00', 'el próximo martes', '2026-12-22|2026-12-29 -'], // miércoles
    ['2026-12-17T10:00', 'el próximo martes', '2026-12-22|2026-12-29 -'], // jueves
    ['2026-12-18T10:00', 'el próximo martes', '2026-12-22|2026-12-29 -'], // viernes
    ['2026-12-19T10:00', 'el próximo martes', '2026-12-22|2026-12-29 -'], // sábado
    ['2026-12-20T10:00', 'el próximo martes', '2026-12-22|2026-12-29 -'], // domingo
    ['2026-12-21T10:00', 'el próximo martes', '2026-12-22|2026-12-29 -'], // lunes siguiente
    at('el próximo martes a las 8', '2026-12-15|2026-12-22 franja 8:00'),
    at('este martes', '2026-12-15|2026-12-22 -'),
    at('el siguiente martes', '2026-12-15|2026-12-22 -'),
    at('próximo martes', '2026-12-15|2026-12-22 -'),
    at('martes próximo', '2026-12-15|2026-12-22 -'),
    at('el martes que viene', '2026-12-15|2026-12-22 -'),
    at('el martes de la semana próxima', '2026-12-15|2026-12-22 -'),
    at('el próximo lunes', '2026-12-21|2026-12-28 -'),
    at('el próximo viernes', '2026-12-18|2026-12-25 -'),
    at('el próximo domingo', '2026-12-20|2026-12-27 -'),
    ['2026-12-29T10:00', 'el próximo martes', '2027-01-05|2027-01-12 -'],
    ['2026-12-30T10:00', 'el próximo viernes', '2027-01-01|2027-01-08 -'],
  ],

  'un día del mes, con o sin mes y año': [
    at('el 20', '2026-12-20 -'),
    at('el 14', '2026-12-14 -'),
    at('el 13', '2027-01-13 -'),
    at('el 1', '2027-01-01 -'),
    at('el primero', '2027-01-01 -'),
    at('el 31', '2026-12-31 -'),
    at('el 30', '2026-12-30 -'),
    at('el 15', '2026-12-15 -'),
    at('el veinte', '2026-12-20 -'),
    at('el treinta y uno', '2026-12-31 -'),
    at('el 0', '? -'),
    at('el 32', '? -'),
    at('el 20 a las 8 de la noche', '2026-12-20 20:00'),
    ['2027-01-31T10:00', 'el 31', '2027-01-31 -'],
    ['2027-02-01T10:00', 'el 31', '2027-03-31 -'],
    ['2027-01-31T10:00', 'el 30', '2027-03-30 -'],
    at('20 de enero', '2027-01-20 -'),
    at('el 20 de enero', '2027-01-20 -'),
    at('14 de diciembre', '2026-12-14 -'),
    at('13 de diciembre', '2027-12-13 -'),
    at('20 de enero de 2027', '2027-01-20 -'),
    at('20 de enero del 2027', '2027-01-20 -'),
    at('1 de enero', '2027-01-01 -'),
    at('primero de enero', '2027-01-01 -'),
    at('31 de diciembre', '2026-12-31 -'),
    at('29 de febrero', '2028-02-29 -'),
    at('31 de febrero', '? -'),
    at('30 de abril', '2027-04-30 -'),
    at('diciembre 25', '2026-12-25 -'),
    at('el 25 de diciembre', '2026-12-25 -'),
    at('25 de diciembre de 2026', '2026-12-25 -'),
    at('el 25 de diciembre a las 6 de la tarde', '2026-12-25 18:00'),
    at('9 de setiembre', '2027-09-09 -'),
    at('2026-12-25', '2026-12-25 -'),
  ],

  'fechas que ya pasaron: siempre se pregunta': [
    at('13 de diciembre de 2026', 'pasada:2026-12-13 -'),
    at('1 de enero de 2026', 'pasada:2026-01-01 -'),
    at('5 de marzo de 2020', 'pasada:2020-03-05 -'),
    at('2026-12-13', 'pasada:2026-12-13 -'),
    at('14 de diciembre de 2026', '2026-12-14 -'),
    at('31 de diciembre de 2025 a las 8 de la noche', 'pasada:2025-12-31 20:00'),
  ],

  'un día de la semana con su número': [
    at('el martes 22 de diciembre', '2026-12-22 -'),
    at('martes 22', '2026-12-22 -'),
    at('el martes 23', '? -'),
    at('el lunes 21 de diciembre de 2026', '2026-12-21 -'),
    at('el viernes 1 de enero', '2027-01-01 -'),
  ],

  'aritmética de calendario': [
    at('en dos semanas', '2026-12-28 -'),
    at('dentro de 3 días', '2026-12-17 -'),
    at('en una semana', '2026-12-21 -'),
    at('en 2 meses', '2027-02-14 -'),
    at('dentro de un mes', '2027-01-14 -'),
    at('en un año', '2027-12-14 -'),
    at('en 10 días', '2026-12-24 -'),
    at('dentro de tres semanas', '2027-01-04 -'),
    at('en dos semanas a las 3 de la tarde', '2026-12-28 15:00'),
    at('en 0 días', '? -'),
    at('en 20 días', '2027-01-03 -'),
    ['2027-01-31T10:00', 'dentro de un mes', '2027-02-28 -'],
    ['2026-12-31T10:00', 'en una semana', '2027-01-07 -'],
    ['2026-12-31T10:00', 'dentro de dos meses', '2027-02-28 -'],
  ],

  'fin de mes y fin del día': [
    at('fin de mes', '2026-12-31 -'),
    at('a fin de mes', '2026-12-31 -'),
    at('el fin de mes', '2026-12-31 -'),
    at('final del mes', '2026-12-31 -'),
    at('fin de mes a las 6 de la tarde', '2026-12-31 18:00'),
    ['2027-02-10T10:00', 'fin de mes', '2027-02-28 -'],
    ['2026-12-31T10:00', 'fin de mes', '2026-12-31 -'],
    at('mañana fin del día', '2026-12-15 23:59'),
    at('el 20 fin del día', '2026-12-20 23:59'),
  ],

  'horas de 1 a 11 sin franja: siempre se pregunta': Array.from({ length: 11 }, (_, i): Row =>
    at(`mañana a las ${i + 1}`, `2026-12-15 franja ${i + 1}:00`),
  ),

  'doce, mediodía y medianoche': [
    at('mañana a las 12', '2026-12-15 doce:00'),
    at('mañana a las 12 del mediodía', '2026-12-15 12:00'),
    at('mañana a las 12 de la noche', '2026-12-15 00:00'),
    at('mañana a las 12 de la mañana', '2026-12-15 12:00'),
    at('mañana a las 12 de la tarde', '2026-12-15 12:00'),
    at('mañana a las 12 de la madrugada', '2026-12-15 00:00'),
    at('mañana a las 12 am', '2026-12-15 00:00'),
    at('mañana a las 12 pm', '2026-12-15 12:00'),
    at('mañana a las 12:30', '2026-12-15 doce:30'),
    at('mañana mediodía', '2026-12-15 12:00'),
    at('el viernes a medianoche', '2026-12-18 medianoche'),
    at('medianoche', '- medianoche'),
  ],

  'franjas y notación de 12 y 24 horas': [
    at('mañana a las 8 pm', '2026-12-15 20:00'),
    at('mañana a las 8 am', '2026-12-15 08:00'),
    at('mañana a las 8 p.m.', '2026-12-15 20:00'),
    at('mañana a las 8 a. m.', '2026-12-15 08:00'),
    at('mañana 8 de la noche', '2026-12-15 20:00'),
    at('mañana a las 8:30 de la noche', '2026-12-15 20:30'),
    at('mañana a las 8 y media de la noche', '2026-12-15 20:30'),
    at('mañana a las 8 y cuarto de la mañana', '2026-12-15 08:15'),
    at('mañana a las 8 menos cuarto de la mañana', '2026-12-15 07:45'),
    at('mañana a las 8 y media', '2026-12-15 franja 8:30'),
    at('mañana a las 8 menos cuarto', '2026-12-15 franja 7:45'),
    at('mañana a las 8 y 15', '2026-12-15 franja 8:15'),
    at('mañana a las 20:00', '2026-12-15 20:00'),
    at('mañana a las 20 horas', '2026-12-15 20:00'),
    at('mañana a las 13:30', '2026-12-15 13:30'),
    at('mañana a las 0:30', '2026-12-15 00:30'),
    at('mañana a las 00:00', '2026-12-15 00:00'),
    at('mañana a las 23:59', '2026-12-15 23:59'),
    at('mañana a las 08:00', '2026-12-15 08:00'),
    at('mañana a las 8:00', '2026-12-15 franja 8:00'),
    at('mañana a las 8 horas', '2026-12-15 franja 8:00'),
    at('mañana a las 24:00', '2026-12-15 ?'),
    at('mañana a las 8:75', '2026-12-15 ?'),
    at('mañana a las 25', '2026-12-15 ?'),
    at('mañana a las ocho de la noche', '2026-12-15 20:00'),
    at('mañana a las ocho', '2026-12-15 franja 8:00'),
    at('mañana a las ocho y media de la mañana', '2026-12-15 08:30'),
    at('mañana a la una de la tarde', '2026-12-15 13:00'),
    at('mañana a la una', '2026-12-15 franja 1:00'),
    at('mañana a las doce', '2026-12-15 doce:00'),
    at('mañana a las veinte horas', '2026-12-15 20:00'),
    at('mañana a las once y cuarenta y cinco de la noche', '2026-12-15 23:45'),
    at('mañana a las 2 de la noche', '2026-12-15 02:00'),
    at('mañana a las 3 de la madrugada', '2026-12-15 03:00'),
    at('mañana a las 5 de la tarde', '2026-12-15 17:00'),
    at('mañana a las 6 de la noche', '2026-12-15 18:00'),
    at('mañana a las 11 de la noche', '2026-12-15 23:00'),
    at('mañana a las 1 de la tarde', '2026-12-15 13:00'),
    at('mañana a las 7 de la tarde', '2026-12-15 19:00'),
  ],

  'lo que no se dijo o no se entiende': [
    at('', '- -'),
    at('a las 8 de la noche', '- 20:00'),
    at('cuando sea', '? -'),
    at('asdf', '? -'),
    at('algún día', '? -'),
    at('el martes del próximo mes', '? -'),
  ],
};

describe('tabla de fechas (reloj fijo, America/Guayaquil)', () => {
  for (const [name, rows] of Object.entries(SECTIONS)) {
    describe(name, () => {
      it.each(rows)('%s · «%s» → %s', (...row) => {
        expect(resolve(row)).toBe(row[2]);
      });
    });
  }

  it('la tabla tiene al menos 120 casos', () => {
    const total = Object.values(SECTIONS).reduce((sum, rows) => sum + rows.length, 0);
    expect(total).toBeGreaterThanOrEqual(120);
  });

  it('una misma expresión dicha otro día se resuelve con el reloj de ese día', () => {
    const said = (iso: string) => DateTime.fromISO(iso, { zone: GUAYAQUIL }).toMillis();
    const ref = (iso: string) => ({ now: said(iso), zone: GUAYAQUIL });
    expect(show(resolveExpression('mañana', ref('2026-12-14T10:00')))).toBe('2026-12-15 -');
    expect(show(resolveExpression('mañana', ref('2026-12-15T00:00')))).toBe('2026-12-16 -');
  });
});

describe('respuestas sueltas a «¿a qué hora?»', () => {
  it.each([
    ['8', 'franja 8:00'],
    ['20', '20:00'],
    ['las 8', 'franja 8:00'],
    ['8 de la noche', '20:00'],
    ['12', 'doce:00'],
    ['de la noche', '-'],
    ['mediodía', '12:00'],
    ['medianoche', 'medianoche'],
    ['cinco', 'franja 5:00'],
    ['fin del día', '23:59'],
    ['8:30', 'franja 8:30'],
    ['25', '?'],
    ['no sé', '-'],
    ['1', 'franja 1:00'],
  ])('«%s» → %s', (answer, expected) => {
    expect(showTime(resolveTimeAnswer(answer))).toBe(expected);
  });
});

describe('cambios de horario en America/New_York', () => {
  const row = (said: string, expression: string, expected: string): Row => [
    said,
    expression,
    expected,
  ];

  it.each([
    row('2027-03-13T20:00', 'mañana', '2027-03-14 -'),
    row('2027-03-10T10:00', 'en una semana', '2027-03-17 -'),
    row('2027-03-13T10:00', 'el próximo domingo', '2027-03-14|2027-03-21 -'),
    row('2026-10-31T20:00', 'mañana a las 1 de la mañana', '2026-11-01 01:00'),
    row('2026-10-25T10:00', 'el domingo 1 de noviembre', '2026-11-01 -'),
  ])('%s · «%s» → %s', (said, expression, expected) => {
    expect(resolve([said, expression, expected], NEW_YORK)).toBe(expected);
  });

  const instant = (date: string, h: number, m: number, occurrence?: 'primera' | 'segunda') =>
    resolveInstant(date, h, m, NEW_YORK, occurrence);

  it.each([
    ['2027-03-14', 1, 59, 'ok'],
    ['2027-03-14', 2, 0, 'inexistente'],
    ['2027-03-14', 2, 30, 'inexistente'],
    ['2027-03-14', 2, 59, 'inexistente'],
    ['2027-03-14', 3, 0, 'ok'],
    ['2027-03-13', 2, 30, 'ok'],
    ['2027-03-15', 2, 30, 'ok'],
    ['2026-11-01', 0, 59, 'ok'],
    ['2026-11-01', 1, 0, 'repetida'],
    ['2026-11-01', 1, 30, 'repetida'],
    ['2026-11-01', 1, 59, 'repetida'],
    ['2026-11-01', 2, 0, 'ok'],
    ['2026-10-31', 1, 30, 'ok'],
    ['2026-11-02', 1, 30, 'ok'],
  ] as const)('%s %i:%i → %s', (date, h, m, expected) => {
    expect(instant(date, h, m).tipo).toBe(expected);
  });

  it('en la hora repetida, la primera ocurre una hora antes que la segunda', () => {
    const first = instant('2026-11-01', 1, 30, 'primera');
    const second = instant('2026-11-01', 1, 30, 'segunda');
    expect(first.tipo === 'ok' && second.tipo === 'ok' && second.ms - first.ms).toBe(3_600_000);
  });

  it('una hora normal de invierno y de verano usa el desfase de su fecha', () => {
    expect(instant('2026-12-22', 20, 0)).toEqual({
      tipo: 'ok',
      ms: Date.parse('2026-12-23T01:00:00Z'),
    });
    expect(instant('2027-07-01', 20, 0)).toEqual({
      tipo: 'ok',
      ms: Date.parse('2027-07-02T00:00:00Z'),
    });
  });
});
