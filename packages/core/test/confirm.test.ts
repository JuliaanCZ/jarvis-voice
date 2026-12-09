import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';

import { deriveKeys } from '../../security/src/cipher.js';
import {
  analyze,
  answerQuestion,
  checkReading,
  newItem,
  promptFor,
  READING_TTL_MS,
  readingHash,
  type AnalysisContext,
  type Capture,
  type CaptureItem,
  type ConfirmContext,
  type EventPayload,
} from '../src/calendar/index.js';

const { fingerprint } = deriveKeys(Buffer.alloc(32, 9), 'jv-demodemodemodemodemodemode');
const ZONE = 'America/Guayaquil';
const NOW = DateTime.fromISO('2026-12-14T10:00', { zone: ZONE }).toMillis();
const analysis: AnalysisContext = {
  now: NOW,
  zone: ZONE,
  calendar: { name: 'Jarvis Pruebas', destino: 'fake' },
  deliveries: [],
};

function complete(title: string, when: string): { item: CaptureItem; payload: EventPayload } {
  let item = newItem(`i-${title}`, 'entrega');
  for (const text of [title, when]) {
    const step = analyze(item, analysis);
    if (!step.listo) item = answerQuestion(item, step.pregunta, text, analysis).item;
  }
  const step = analyze(item, analysis);
  if (!step.listo) throw new Error('no quedó listo');
  return { item, payload: step.payload };
}

const first = complete('informe', 'el 22 de diciembre a las 8 de la noche');
const second = complete('ensayo', 'el 23 de diciembre a las 9 de la noche');

const read: ConfirmContext = { now: NOW, sessionHash: 's-1', epoch: 'e-1' };

function reading(ready: EventPayload[], at: ConfirmContext = read, version = 3): Capture {
  const capture: Capture = {
    id: 'c-1',
    owner: 'p-1',
    status: 'abierta',
    version,
    items: [],
    prompt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
  return {
    ...capture,
    prompt: promptFor(capture, 'confirmar_guardado', at, readingHash(fingerprint, ready)),
  };
}

const check = (capture: Capture, ready: EventPayload[], at: Partial<ConfirmContext> = {}) =>
  checkReading(capture, ready, { ...read, ...at }, fingerprint);

describe('«sí, guárdalo» solo vale para la lectura exacta (SEC-CONF-04 y 05)', () => {
  it('acepta la misma lista, en la misma sesión y época, dentro de cinco minutos', () => {
    const capture = reading([first.payload, second.payload]);
    expect(check(capture, [first.payload, second.payload])).toEqual({ ok: true });
    expect(check(capture, [first.payload, second.payload], { now: NOW + READING_TTL_MS })).toEqual({
      ok: true,
    });
  });

  it('rechaza si no hubo lectura', () => {
    const capture = { ...reading([first.payload]), prompt: null };
    expect(check(capture, [first.payload])).toEqual({ ok: false, reason: 'sin_lectura' });
    for (const kind of ['pregunta', 'confirmar_descarte'] as const) {
      const other = { ...reading([first.payload]) };
      other.prompt = { ...other.prompt!, kind };
      expect(check(other, [first.payload])).toEqual({ ok: false, reason: 'sin_lectura' });
    }
  });

  it('rechaza una lectura vencida, de otra sesión o de otra época', () => {
    const capture = reading([first.payload]);
    expect(check(capture, [first.payload], { now: NOW + READING_TTL_MS + 1 })).toEqual({
      ok: false,
      reason: 'vencida',
    });
    expect(check(capture, [first.payload], { now: NOW - 1 })).toEqual({
      ok: false,
      reason: 'vencida',
    });
    expect(check(capture, [first.payload], { sessionHash: 's-2' })).toEqual({
      ok: false,
      reason: 'otra_sesion',
    });
    expect(check(capture, [first.payload], { epoch: 'e-2' })).toEqual({
      ok: false,
      reason: 'otra_epoca',
    });
  });

  it('rechaza si el contenido cambió, aunque sea un solo elemento o su orden', () => {
    const capture = reading([first.payload, second.payload]);
    const edited = { ...first.payload, titulo: 'informe final' };
    expect(check(capture, [edited, second.payload])).toEqual({
      ok: false,
      reason: 'contenido_cambiado',
    });
    expect(check(capture, [first.payload])).toEqual({ ok: false, reason: 'contenido_cambiado' });
    expect(check(capture, [second.payload, first.payload])).toEqual({
      ok: false,
      reason: 'contenido_cambiado',
    });
    expect(check(capture, [])).toEqual({ ok: false, reason: 'contenido_cambiado' });
  });

  it('rechaza si la versión de la captura subió después de leer', () => {
    const capture = { ...reading([first.payload]), version: 4 };
    expect(check(capture, [first.payload])).toEqual({ ok: false, reason: 'contenido_cambiado' });
  });
});
