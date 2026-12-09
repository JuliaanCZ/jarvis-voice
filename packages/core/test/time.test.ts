import { describe, expect, it } from 'vitest';

import {
  chooseDate,
  chooseFranja,
  chooseMidnight,
  chooseOccurrence,
  chooseTwelve,
  formatCandidates,
  formatDate,
  formatDuration,
  formatTime,
  normalizeSpeech,
  parseDuration,
  resolveInstant,
  speech,
  wallTime,
  zoneLabel,
} from '../src/time/index.js';

describe('texto dictado', () => {
  it('quita tildes y signos y conserva las horas', () => {
    expect(normalizeSpeech('  ¡Mañana, a las 8:30 P. M.!  ')).toBe('manana a las 8:30 pm');
    expect(normalizeSpeech('a.m.')).toBe('am');
  });

  it('convierte las cifras dichas con palabras', () => {
    expect(speech('veinte de enero')).toBe('20 de enero');
    expect(speech('treinta y uno')).toBe('31');
    expect(speech('las once y cuarenta y cinco')).toBe('las 11 y 45');
    expect(speech('ocho y veinte')).toBe('8 y 20');
    expect(speech('veinte y dos')).toBe('22');
    expect(speech('una semana')).toBe('1 semana');
    expect(speech('toString constructor')).toBe('tostring constructor');
  });
});

describe('formato de lectura', () => {
  it('lee fechas completas y candidatas', () => {
    expect(formatDate('2026-12-22')).toBe('martes 22 de diciembre de 2026');
    expect(formatDate('2027-01-01')).toBe('viernes 1 de enero de 2027');
    expect(formatCandidates('2026-12-15', '2026-12-22')).toBe(
      'martes 15 o al martes 22 de diciembre',
    );
    expect(formatCandidates('2026-12-29', '2027-01-05')).toBe(
      'martes 29 de diciembre o al martes 5 de enero',
    );
  });

  it('lee horas, zonas y duraciones', () => {
    expect(formatTime(20, 0)).toBe('20:00');
    expect(formatTime(0, 5)).toBe('00:05');
    expect(zoneLabel('America/Guayaquil')).toBe('Guayaquil');
    expect(zoneLabel('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
    expect(zoneLabel('UTC')).toBe('UTC');
    expect(formatDuration(90)).toBe('1 hora 30 minutos');
    expect(formatDuration(45)).toBe('45 minutos');
    expect(formatDuration(120)).toBe('2 horas');
    expect(formatDuration(61)).toBe('1 hora 1 minuto');
  });

  it('la hora de pared de un instante en la zona', () => {
    const ms = Date.parse('2026-12-23T01:00:00Z');
    expect(wallTime(ms, 'America/Guayaquil')).toEqual({ fecha: '2026-12-22', h: 20, m: 0 });
  });
});

describe('duraciones', () => {
  it.each([
    ['una hora', 60],
    ['hora', 60],
    ['dos horas', 120],
    ['hora y media', 90],
    ['una hora y media', 90],
    ['dos horas y media', 150],
    ['media hora', 30],
    ['45 minutos', 45],
    ['cuarenta y cinco minutos', 45],
    ['1 hora 30 minutos', 90],
    ['dos horas y 15 minutos', 135],
    ['1:30', 90],
    ['dura 2 horas', 120],
    ['3 h', 180],
    ['hora y cuarto', 75],
  ])('«%s» son %i minutos', (said, minutes) => {
    expect(parseDuration(said)).toBe(minutes);
  });

  it.each(['', 'mucho', '0 minutos', '2 minutos', '13 horas', '1000 minutos', 'siempre'])(
    '«%s» no es una duración válida',
    (said) => {
      expect(parseDuration(said)).toBeNull();
    },
  );
});

describe('respuestas a las aclaraciones', () => {
  it('elige entre dos fechas', () => {
    const options = ['2026-12-15', '2026-12-22'];
    expect(chooseDate('el 22', options)).toBe('2026-12-22');
    expect(chooseDate('martes 15', options)).toBe('2026-12-15');
    expect(chooseDate('la primera', options)).toBe('2026-12-15');
    expect(chooseDate('el segundo', options)).toBe('2026-12-22');
    expect(chooseDate('el otro', options)).toBe('2026-12-22');
    expect(chooseDate('el 20', options)).toBeNull();
    expect(chooseDate('cualquiera', options)).toBeNull();
  });

  it('elige la franja de una hora de 1 a 11', () => {
    expect(chooseFranja('de la noche', 8, 0)).toEqual({ h: 20, m: 0 });
    expect(chooseFranja('de la mañana'.normalize('NFD').replace(/\p{Mark}/gu, ''), 8, 30)).toEqual({
      h: 8,
      m: 30,
    });
    expect(chooseFranja('pm', 8, 0)).toEqual({ h: 20, m: 0 });
    expect(chooseFranja('a m', 8, 0)).toEqual({ h: 8, m: 0 });
    expect(chooseFranja('quien sabe', 8, 0)).toBeNull();
    expect(chooseFranja('de la noche', 13, 0)).toBeNull();
  });

  it('elige entre mediodía y medianoche, y entre 00:00 y 23:59', () => {
    expect(chooseTwelve('mediodia', 0)).toEqual({ h: 12, m: 0 });
    expect(chooseTwelve('de la noche', 30)).toEqual({ h: 0, m: 30 });
    expect(chooseTwelve('ninguna', 0)).toBeNull();
    expect(chooseMidnight('al terminar el dia')).toEqual({ h: 23, m: 59 });
    expect(chooseMidnight('23:59')).toEqual({ h: 23, m: 59 });
    expect(chooseMidnight('00:00')).toEqual({ h: 0, m: 0 });
    expect(chooseMidnight('al empezar')).toEqual({ h: 0, m: 0 });
    expect(chooseMidnight('no se')).toBeNull();
  });

  it('elige la ocurrencia de una hora repetida', () => {
    expect(chooseOccurrence('la primera')).toBe('primera');
    expect(chooseOccurrence('la segunda vez')).toBe('segunda');
    expect(chooseOccurrence('quien sabe')).toBeNull();
  });
});

describe('instantes y cambios de horario', () => {
  const NY = 'America/New_York';

  it('una hora normal tiene un solo instante', () => {
    expect(resolveInstant('2026-12-22', 20, 0, 'America/Guayaquil')).toEqual({
      tipo: 'ok',
      ms: Date.parse('2026-12-23T01:00:00Z'),
    });
  });

  it('la hora que salta no existe', () => {
    expect(resolveInstant('2027-03-14', 2, 30, NY)).toEqual({ tipo: 'inexistente' });
    expect(resolveInstant('2027-03-14', 2, 0, NY)).toEqual({ tipo: 'inexistente' });
    expect(resolveInstant('2027-03-14', 1, 59, NY).tipo).toBe('ok');
    expect(resolveInstant('2027-03-14', 3, 0, NY).tipo).toBe('ok');
  });

  it('la hora que se repite tiene dos instantes y se puede elegir', () => {
    const first = Date.parse('2026-11-01T05:30:00Z');
    const second = Date.parse('2026-11-01T06:30:00Z');
    expect(resolveInstant('2026-11-01', 1, 30, NY)).toEqual({
      tipo: 'repetida',
      primera: first,
      segunda: second,
    });
    expect(resolveInstant('2026-11-01', 1, 30, NY, 'primera')).toEqual({ tipo: 'ok', ms: first });
    expect(resolveInstant('2026-11-01', 1, 30, NY, 'segunda')).toEqual({ tipo: 'ok', ms: second });
    expect(resolveInstant('2026-11-01', 0, 59, NY).tipo).toBe('ok');
    expect(resolveInstant('2026-11-01', 2, 0, NY).tipo).toBe('ok');
  });
});
