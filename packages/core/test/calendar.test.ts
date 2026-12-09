import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';

import { deriveKeys } from '../../security/src/cipher.js';
import {
  analyze,
  answerQuestion,
  canonical,
  cleanTitle,
  clearField,
  dedupeKey,
  describePending,
  eventSummary,
  listHash,
  newItem,
  parsePayload,
  partition,
  payloadHash,
  questionText,
  readList,
  readPayload,
  type AnalysisContext,
  type CaptureItem,
  type EventKind,
  type EventPayload,
} from '../src/calendar/index.js';

const { fingerprint } = deriveKeys(Buffer.alloc(32, 7), 'jv-demodemodemodemodemodemode');
const ZONE = 'America/Guayaquil';
/** Lunes 14 de diciembre de 2026, 10:00 en Guayaquil. */
const NOW = DateTime.fromISO('2026-12-14T10:00', { zone: ZONE }).toMillis();

const context = (overrides: Partial<AnalysisContext> = {}): AnalysisContext => ({
  now: NOW,
  zone: ZONE,
  calendar: { name: 'Jarvis Pruebas', destino: 'fake' },
  deliveries: [],
  ...overrides,
});

/** Contesta cada pregunta con la siguiente respuesta, como lo haría la persona. */
function capture(kind: EventKind, answers: string[], ctx = context()) {
  let item: CaptureItem = newItem('i-1', kind);
  const asked: string[] = [];
  for (const answer of answers) {
    const step = analyze(item, ctx);
    if (step.listo) throw new Error(`sobra la respuesta «${answer}»`);
    asked.push(
      questionText(step.pregunta, item, {
        zone: ctx.zone,
        deliveries: ctx.deliveries.map((d) => d.title),
      }),
    );
    const result = answerQuestion(item, step.pregunta, answer, ctx);
    if (!result.understood) asked.push('(no se entendió)');
    item = result.item;
  }
  return { item, asked, step: analyze(item, ctx) };
}

const payloadOf = (step: ReturnType<typeof analyze>): EventPayload => {
  if (!step.listo) throw new Error('el elemento no está listo');
  return step.payload;
};

describe('entrega ambigua (el ejemplo de la demostración)', () => {
  it('pregunta el título, el vencimiento, el martes y la franja', () => {
    const { asked, step } = capture('entrega', [
      'informe mensual',
      'el próximo martes a las 8',
      'el 22',
      'de la noche',
    ]);
    expect(asked).toEqual([
      '¿Cuál es el título?',
      '¿Para cuándo vence?',
      '¿Te refieres al martes 15 o al martes 22 de diciembre?',
      '¿A las 8 de la mañana o de la noche?',
    ]);
    const payload = payloadOf(step);
    expect(payload).toMatchObject({
      tipo: 'entrega',
      titulo: 'informe mensual',
      // Vence a las 20:00 de Guayaquil (01:00 UTC); el evento dura 30 minutos y termina ahí.
      inicio: '2026-12-23T00:30:00.000Z',
      fin: '2026-12-23T01:00:00.000Z',
      duracion: null,
      entrega: null,
    });
    expect(readPayload(payload)).toBe(
      'Entrega «informe mensual»: vence el martes 22 de diciembre de 2026 a las 20:00, hora de Guayaquil, ' +
        'en el calendario simulado «Jarvis Pruebas».',
    );
  });

  it('no deduce una hora de vencimiento ausente y conserva la expresión original', () => {
    const { item, asked } = capture('entrega', ['informe', 'el viernes']);
    expect(item.dateExpression).toBe('el viernes');
    const step = analyze(item, context());
    expect(step).toEqual({ listo: false, pregunta: { tipo: 'hora_ausente' } });
    expect(asked.at(-1)).toBe('¿Para cuándo vence?');
    expect(questionText({ tipo: 'hora_ausente' }, item, { zone: ZONE, deliveries: [] })).toBe(
      '¿A qué hora vence? Di «fin del día» para las 23:59.',
    );
  });

  it('«fin del día» se entiende como 23:59', () => {
    const { step } = capture('entrega', ['informe', 'el viernes', 'fin del día']);
    expect(readPayload(payloadOf(step))).toContain('a las 23:59');
  });

  it('la expresión se resuelve desde el día en que se dijo, aunque la respuesta tarde', () => {
    let item = newItem('i', 'entrega');
    item = answerQuestion(item, { tipo: 'titulo' }, 'informe', context()).item;
    item = answerQuestion(item, { tipo: 'cuando' }, 'mañana a las 8 de la noche', context()).item;
    // Pasa la medianoche: «mañana» sigue siendo el 15.
    const later = context({ now: DateTime.fromISO('2026-12-15T00:30', { zone: ZONE }).toMillis() });
    expect(readPayload(payloadOf(analyze(item, later)))).toContain(
      'martes 15 de diciembre de 2026',
    );
  });
});

describe('preguntas y respuestas que no se entienden', () => {
  it('repite la pregunta cuando la respuesta no sirve', () => {
    const { asked, step } = capture('entrega', [
      'informe',
      'el próximo martes a las 8',
      'cualquiera',
      'el 15',
      'quién sabe',
      'de la mañana',
    ]);
    expect(asked.filter((q) => q === '(no se entendió)')).toHaveLength(2);
    expect(readPayload(payloadOf(step))).toContain('martes 15 de diciembre de 2026 a las 08:00');
  });

  it('un título vacío o demasiado largo no se acepta', () => {
    expect(cleanTitle('   ')).toBeNull();
    expect(cleanTitle('a'.repeat(121))).toBeNull();
    expect(cleanTitle(' informe \u0007 mensual ')).toBe('informe mensual');
    const result = answerQuestion(newItem('i', 'entrega'), { tipo: 'titulo' }, '   ', context());
    expect(result.understood).toBe(false);
  });

  it('una fecha que no se entiende cita lo que se dijo', () => {
    const { item } = capture('entrega', ['informe', 'cuando se pueda']);
    const step = analyze(item, context());
    expect(step).toEqual({ listo: false, pregunta: { tipo: 'fecha_ilegible' } });
    expect(questionText({ tipo: 'fecha_ilegible' }, item, { zone: ZONE, deliveries: [] })).toBe(
      'No entendí la fecha «cuando se pueda». ¿Para qué día?',
    );
  });

  it('una fecha pasada se pregunta de nuevo y conserva la hora ya dicha', () => {
    const { item, asked } = capture('entrega', [
      'informe',
      '1 de enero de 2026 a las 8 de la noche',
      'el 22 de diciembre',
    ]);
    expect(asked[2]).toBe('Esa fecha, jueves 1 de enero de 2026, ya pasó. ¿Para qué otra fecha?');
    expect(readPayload(payloadOf(analyze(item, context())))).toContain(
      'martes 22 de diciembre de 2026 a las 20:00',
    );
  });

  it('un momento que ya pasó hoy empieza de nuevo', () => {
    const { item, asked } = capture('entrega', [
      'informe',
      'hoy a las 8 de la mañana',
      'mañana a las 9 de la mañana',
    ]);
    expect(asked[2]).toBe('lunes 14 de diciembre de 2026 a las 08:00 ya pasó. ¿Para cuándo es?');
    expect(readPayload(payloadOf(analyze(item, context())))).toContain(
      'martes 15 de diciembre de 2026 a las 09:00',
    );
  });

  it('una hora de 1 a 11 sin franja, doce y medianoche piden aclaración', () => {
    const twelve = capture('entrega', ['x', 'mañana a las 12', 'medianoche']);
    expect(twelve.asked[2]).toBe('¿Al mediodía o a la medianoche?');
    expect(readPayload(payloadOf(twelve.step))).toContain('a las 00:00');

    const midnight = capture('entrega', ['x', 'el viernes a medianoche', 'al terminar el día']);
    expect(midnight.asked[2]).toBe(
      '¿Medianoche al empezar el día, a las 00:00, o al terminar, a las 23:59?',
    );
    expect(readPayload(payloadOf(midnight.step))).toContain('a las 23:59');

    const bare = capture('entrega', ['x', 'el viernes', '5', 'de la tarde']);
    expect(bare.asked.slice(2)).toEqual([
      '¿A qué hora vence? Di «fin del día» para las 23:59.',
      '¿A las 5 de la mañana o de la noche?',
    ]);
    expect(readPayload(payloadOf(bare.step))).toContain('a las 17:00');
  });
});

describe('pruebas y bloques de estudio', () => {
  it('una prueba pide título, fecha, hora y duración', () => {
    const { asked, step } = capture('prueba', [
      'química',
      'el viernes a las 3 de la tarde',
      'hora y media',
    ]);
    expect(asked).toEqual(['¿Cuál es el título?', '¿Cuándo es la prueba?', '¿Cuánto dura?']);
    const payload = payloadOf(step);
    expect(payload.inicio).toBe('2026-12-18T20:00:00.000Z');
    expect(payload.fin).toBe('2026-12-18T21:30:00.000Z');
    expect(readPayload(payload)).toBe(
      'Prueba «química»: el viernes 18 de diciembre de 2026 a las 15:00, dura 1 hora 30 minutos, ' +
        'hora de Guayaquil, en el calendario simulado «Jarvis Pruebas».',
    );
  });

  it('una duración fuera de rango no se acepta', () => {
    const { asked } = capture('prueba', [
      'química',
      'el viernes a las 3 de la tarde',
      'mucho tiempo',
    ]);
    expect(asked.at(-1)).toBe('(no se entendió)');
  });

  it('un bloque de estudio sin entregas no pregunta por vincular', () => {
    const { step } = capture('estudio', ['repasar', 'mañana a las 4 de la tarde', 'una hora']);
    expect(step.listo).toBe(true);
    expect(readPayload(payloadOf(step))).toContain('Bloque de estudio «repasar»');
  });

  it('un bloque de estudio ofrece vincularse a una entrega', () => {
    const deliveries = [
      { proposalId: 'r-1', title: 'informe mensual' },
      { proposalId: 'r-2', title: 'ensayo final' },
    ];
    const ctx = context({ deliveries });
    const linked = capture(
      'estudio',
      ['repasar', 'mañana a las 4 de la tarde', 'una hora', 'el informe'],
      ctx,
    );
    expect(linked.asked[3]).toBe(
      '¿Lo relaciono con alguna de tus entregas? Tienes: «informe mensual», «ensayo final». Di el título o «ninguna».',
    );
    const payload = payloadOf(linked.step);
    expect(payload.entrega).toEqual({ propuesta: 'r-1', titulo: 'informe mensual' });
    expect(readPayload(payload)).toContain(
      ', dura 1 hora, para la entrega «informe mensual», hora de Guayaquil',
    );

    const none = capture(
      'estudio',
      ['repasar', 'mañana a las 4 de la tarde', 'una hora', 'ninguna'],
      ctx,
    );
    expect(payloadOf(none.step).entrega).toBeNull();

    const unclear = capture(
      'estudio',
      ['repasar', 'mañana a las 4 de la tarde', 'una hora', 'la de química'],
      ctx,
    );
    expect(unclear.asked.at(-1)).toBe('(no se entendió)');
    expect(unclear.step.listo).toBe(false);
  });
});

describe('cambio de horario', () => {
  const NEW_YORK = 'America/New_York';
  const ny = context({
    zone: NEW_YORK,
    now: DateTime.fromISO('2026-10-20T10:00', { zone: NEW_YORK }).toMillis(),
  });

  it('una hora que se repite pide la ocurrencia y la lectura la nombra', () => {
    const { asked, step } = capture(
      'entrega',
      ['informe', 'el 1 de noviembre a la 1:30 de la mañana', 'la segunda'],
      ny,
    );
    expect(asked[2]).toBe(
      'Las 01:30 del domingo 1 de noviembre de 2026 ocurren dos veces en New York por el cambio de horario. ¿La primera vez o la segunda?',
    );
    expect(readPayload(payloadOf(step))).toContain(
      'a las 01:30 (la segunda vez que ocurre esa hora)',
    );
  });

  it('una hora que no existe pide otra hora', () => {
    const march = context({
      zone: NEW_YORK,
      now: DateTime.fromISO('2027-03-10T10:00', { zone: NEW_YORK }).toMillis(),
    });
    const { asked, step } = capture(
      'entrega',
      ['informe', '14 de marzo a las 2:30 de la mañana', 'a las 3 de la mañana'],
      march,
    );
    expect(asked[2]).toBe(
      'Las 02:30 del domingo 14 de marzo de 2027 no existen en New York por el cambio de horario. ¿A qué otra hora?',
    );
    expect(readPayload(payloadOf(step))).toContain('a las 03:00, hora de New York');
  });
});

describe('carga canónica, huellas y duplicados', () => {
  const base = (): EventPayload =>
    payloadOf(
      capture('entrega', ['informe mensual', 'el 22 de diciembre a las 8 de la noche']).step,
    );

  it('la misma propuesta produce la misma carga y el mismo hash', () => {
    expect(canonical(base())).toBe(canonical(base()));
    expect(payloadHash(fingerprint, base())).toBe(payloadHash(fingerprint, base()));
    expect(payloadHash(fingerprint, base())).toMatch(/^[0-9a-f]{64}$/);
  });

  it('cualquier cambio de la carga cambia el hash', () => {
    const hash = payloadHash(fingerprint, base());
    const changes: Array<Partial<EventPayload>> = [
      { titulo: 'informe semanal' },
      { inicio: '2026-12-23T00:31:00.000Z' },
      { fin: '2026-12-23T01:01:00.000Z' },
      { zona: 'America/Bogota' },
      { calendario: 'Otro' },
      { destino: 'google' },
      { duracion: 30 },
      { entrega: { propuesta: 'r-1', titulo: 'x' } },
    ];
    for (const change of changes) {
      expect(payloadHash(fingerprint, { ...base(), ...change })).not.toBe(hash);
    }
  });

  it('el duplicado ignora mayúsculas, tildes y espacios, pero no la hora ni el tipo', () => {
    const a = base();
    const key = dedupeKey(fingerprint, a);
    expect(dedupeKey(fingerprint, { ...a, titulo: '  INFORME   Mensual ' })).toBe(key);
    expect(dedupeKey(fingerprint, { ...a, titulo: 'Informé mensual' })).toBe(key);
    expect(dedupeKey(fingerprint, { ...a, inicio: '2026-12-23T00:31:00.000Z' })).not.toBe(key);
    expect(dedupeKey(fingerprint, { ...a, tipo: 'prueba' })).not.toBe(key);
    // El fin no entra: es la misma entrega aunque cambie la duración del evento.
    expect(dedupeKey(fingerprint, { ...a, fin: '2026-12-23T02:00:00.000Z' })).toBe(key);
  });

  it('la huella de la lista depende del contenido y del orden', () => {
    expect(listHash(fingerprint, ['a', 'b'])).toBe(listHash(fingerprint, ['a', 'b']));
    expect(listHash(fingerprint, ['a', 'b'])).not.toBe(listHash(fingerprint, ['b', 'a']));
    expect(listHash(fingerprint, ['a'])).not.toBe(listHash(fingerprint, ['a', 'b']));
  });

  it('la carga guardada se reconstruye y se rechaza si no tiene la forma exacta', () => {
    const payload = base();
    expect(parsePayload(JSON.stringify(payload))).toEqual(payload);
    for (const broken of [
      'null',
      '{}',
      JSON.stringify({ ...payload, v: 2 }),
      JSON.stringify({ ...payload, tipo: 'cita' }),
      JSON.stringify({ ...payload, destino: 'otro' }),
      JSON.stringify({ ...payload, entrega: { propuesta: 1 } }),
      JSON.stringify({ ...payload, duracion: '30' }),
    ]) {
      expect(() => parsePayload(broken)).toThrow('carga de propuesta no válida');
    }
  });

  it('el título del evento lleva su etiqueta', () => {
    expect(eventSummary(base())).toBe('[Entrega] informe mensual');
  });
});

describe('lectura de la lista', () => {
  const entrega = () =>
    payloadOf(
      capture('entrega', ['informe mensual', 'el 22 de diciembre a las 8 de la noche']).step,
    );
  const prueba = () =>
    payloadOf(capture('prueba', ['química', 'el viernes a las 3 de la tarde', 'una hora']).step);
  const estudio = () =>
    payloadOf(capture('estudio', ['repasar', 'mañana a las 4 de la tarde', 'una hora']).step);

  it('un elemento y cómo se pide guardarlo', () => {
    expect(readList([entrega()], [])).toMatch(/Para guardarla di «sí, guárdalo»\.$/);
    expect(readList([prueba()], [])).toMatch(/Para guardarla di «sí, guárdalo»\.$/);
    expect(readList([estudio()], [])).toMatch(/Para guardarlo di «sí, guárdalo»\.$/);
  });

  it('varios elementos se numeran', () => {
    const text = readList([entrega(), prueba()], []);
    expect(text).toMatch(/^Tengo 2 elementos listos\. 1\. Entrega «informe mensual»/);
    expect(text).toContain(' 2. Prueba «química»');
    expect(text).toMatch(/Para guardarlos di «sí, guárdalo»\.$/);
  });

  it('los incompletos se nombran aparte y no se guardan', () => {
    const half = capture('estudio', ['repasar']).item;
    const text = readList(
      [entrega()],
      [describePending(half), describePending(newItem('x', 'prueba'))],
    );
    expect(text).toContain(
      'Quedan sin completar y no se guardan ahora: Bloque de estudio «repasar», Prueba sin título.',
    );
  });
});

describe('elementos completos e incompletos', () => {
  it('los incompletos no bloquean a los completos', () => {
    const ready = capture('entrega', ['informe', 'el 22 de diciembre a las 8 de la noche']).item;
    const half = capture('prueba', ['química']).item;
    const { ready: complete, pending } = partition([ready, half], context());
    expect(complete.map((r) => r.item)).toEqual([ready]);
    expect(pending.map((p) => [p.item, p.pregunta])).toEqual([[half, { tipo: 'cuando' }]]);
  });

  it('una propuesta ya guardada que se vuelve a aprobar se lee tal cual, sin preguntas', () => {
    const payload = payloadOf(
      capture('entrega', ['informe', 'el 22 de diciembre a las 8 de la noche']).step,
    );
    const item: CaptureItem = { ...newItem('i', 'entrega'), fixed: { proposalId: 'r-1', payload } };
    expect(analyze(item, context({ now: NOW + 365 * 86_400_000 }))).toEqual({
      listo: true,
      payload,
    });
  });

  it('cambiar una parte vuelve a hacer su pregunta y borra la comprobación de duplicado', () => {
    const { item } = capture('prueba', ['química', 'el viernes a las 3 de la tarde', 'una hora']);
    const marked = { ...item, checked: 'abc' };
    const cases: Array<[Parameters<typeof clearField>[1], string]> = [
      ['titulo', 'titulo'],
      ['fecha', 'fecha_ausente'],
      ['hora', 'hora_ausente'],
      ['duracion', 'duracion'],
    ];
    for (const [field, tipo] of cases) {
      const cleared = clearField(marked, field);
      expect(cleared.checked).toBeUndefined();
      const step = analyze(cleared, context());
      expect(step.listo === false && step.pregunta.tipo).toBe(tipo);
    }
  });
});
