import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { replies } from '../src/draft/replies.js';
import { harness, type Harness } from './harness.js';

const DEMO = [
  'agrega una entrega',
  'informe mensual',
  'el próximo martes a las 8',
  'el 22',
  'de la noche',
] as const;

const READING =
  'Entrega «informe mensual»: vence el martes 22 de diciembre de 2026 a las 20:00, hora de Guayaquil, ' +
  'en el calendario simulado «Jarvis Pruebas». Para guardarla di «sí, guárdalo».';

/** Lleva la entrega de la demostración hasta justo después de la lectura. */
const read = (h: Harness) => h.dialogue(...DEMO);

describe('captura guiada: la entrega ambigua de la demostración', () => {
  it('pregunta el título, el vencimiento, el martes y la franja, y lee todo antes de guardar', async () => {
    const h = await harness();
    expect(await h.say(DEMO[0])).toBe('¿Cuál es el título?');
    expect(await h.say(DEMO[1])).toBe('¿Para cuándo vence?');
    expect(await h.say(DEMO[2])).toBe('¿Te refieres al martes 15 o al martes 22 de diciembre?');
    expect(await h.say(DEMO[3])).toBe('¿A las 8 de la mañana o de la noche?');
    expect(await h.say(DEMO[4])).toBe(READING);
    expect(await h.proposals()).toEqual([]);
  });

  it('«sí, guárdalo» aprueba exactamente lo leído', async () => {
    const h = await harness();
    await read(h);
    const output = await h.send({ texto: 'sí, guárdalo' });
    expect(output.respuesta).toBe('Guardada.');
    expect(output.efectos).toEqual([
      { tipo: 'evento_aprobado', propuesta: expect.any(String), reaprobado: false },
    ]);

    const [proposal] = await h.proposals();
    expect(proposal).toMatchObject({
      type: 'calendar.create',
      destination: 'Jarvis Pruebas',
      payload: {
        tipo: 'entrega',
        titulo: 'informe mensual',
        inicio: '2026-12-23T00:30:00.000Z',
        fin: '2026-12-23T01:00:00.000Z',
      },
    });
    const [approval] = await h.approvals();
    expect(approval).toMatchObject({
      proposalId: proposal!.id,
      payloadHash: proposal!.payloadHash,
      channel: 'voz',
      consumedAt: null,
    });
    expect(approval!.expiresAt - approval!.authorizedAt).toBe(5 * 60_000);
    expect((await h.captures())[0]).toMatchObject({ status: 'cerrada', items: [], prompt: null });
  });

  it('repetir «sí, guárdalo» no guarda nada más', async () => {
    const h = await harness();
    await read(h);
    await h.say('sí, guárdalo');
    expect(await h.say('sí, guárdalo')).toBe(replies.alreadySaved);
    expect(await h.proposals()).toHaveLength(1);
    expect(await h.approvals()).toHaveLength(1);
  });

  it('solicitudes concurrentes de «sí, guárdalo» dejan una sola propuesta', async () => {
    const h = await harness();
    await read(h);
    h.clock.advance(1_000);
    const outputs = await Promise.all(
      Array.from({ length: 6 }, () => h.turno(h.entry({ texto: 'sí, guárdalo' }))),
    );
    expect(outputs.filter((o) => o.respuesta === 'Guardada.')).toHaveLength(1);
    expect(outputs.filter((o) => o.respuesta === replies.alreadySaved)).toHaveLength(5);
    expect(await h.proposals()).toHaveLength(1);
    expect(await h.approvals()).toHaveLength(1);
  });

  it('la misma solicitud repetida no tiene efecto', async () => {
    const h = await harness();
    await read(h);
    h.clock.advance(1_000);
    const entry = h.entry({ texto: 'sí, guárdalo' });
    expect((await h.turno(entry)).respuesta).toBe('Guardada.');
    expect((await h.turno(entry)).respuesta).toBe(replies.repeatedRequest);
    expect(await h.proposals()).toHaveLength(1);
  });

  it('no llama a ningún puerto de IA ni crea trabajos', async () => {
    const h = await harness();
    await read(h);
    await h.say('sí, guárdalo');
    await h.dispatch();
    expect(h.sent).toEqual([]);
    expect(await h.jobs()).toEqual([]);
  });
});

describe('«sí, guárdalo» sin lectura vigente (SEC-CONF-04)', () => {
  it('sin nada que guardar', async () => {
    const h = await harness();
    expect(await h.say('sí, guárdalo')).toBe(replies.nothingToSave);
    expect(await h.proposals()).toEqual([]);
  });

  it('mientras Jarvis todavía pregunta no guarda y repite la pregunta', async () => {
    const h = await harness();
    await h.dialogue('agrega una entrega', 'informe');
    expect(await h.say('sí, guárdalo')).toBe(`${replies.nothingToSave} ¿Para cuándo vence?`);
    expect(await h.proposals()).toEqual([]);
  });

  it('con la lectura vencida pide leerla de nuevo y no guarda', async () => {
    const h = await harness();
    await read(h);
    await h.wait(5 * 60_000 + 1_000);
    expect(await h.say('sí, guárdalo')).toBe(`${replies.readingExpired} ${READING}`);
    expect(await h.proposals()).toEqual([]);
    // Con la lectura nueva sí vale.
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
    expect(await h.proposals()).toHaveLength(1);
  });

  it('una lectura de cuatro minutos todavía vale', async () => {
    const h = await harness();
    await read(h);
    await h.wait(4 * 60_000);
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
  });

  it('en otra sesión hay que leerla de nuevo', async () => {
    const h = await harness();
    await read(h);
    await h.silence();
    await h.open();
    expect(await h.say('sí, guárdalo')).toBe(`${replies.readFirst} ${READING}`);
    expect(await h.proposals()).toEqual([]);
  });

  it('tras un cambio de época (suspensión) hay que leerla de nuevo', async () => {
    const h = await harness();
    await read(h);
    await h.jump(31_000);
    expect(await h.say('sí, guárdalo')).toBe(`${replies.readingExpired} ${READING}`);
    expect(await h.proposals()).toEqual([]);
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
  });

  it('una respuesta tardía (más de 6 s) no hace nada', async () => {
    const h = await harness();
    await read(h);
    h.clock.advance(1_000);
    const late = await h.turno(h.entry({ texto: 'sí, guárdalo', hora: h.clock.now() - 7_000 }));
    expect(late.respuesta).toBe(replies.late);
    expect(await h.proposals()).toEqual([]);
  });

  it('«sí» y «listo» solos no guardan', async () => {
    const h = await harness();
    await read(h);
    expect(await h.say('sí')).toBe(replies.bareAnswer);
    expect(await h.say('listo')).toBe(replies.bareAnswer);
    expect(await h.proposals()).toEqual([]);
  });

  it('una frase de control dentro de un dictado no guarda', async () => {
    const h = await harness();
    await h.dialogue('agrega una entrega', 'sí, guárdalo todo');
    expect(await h.proposals()).toEqual([]);
    expect(await h.say('el viernes a las 5 de la tarde')).toContain('Para guardarla di');
  });
});

describe('un elemento modificado después de leerse invalida la confirmación (SEC-CONF-05)', () => {
  it('«cambia la hora» invalida la lectura y exige otra', async () => {
    const h = await harness();
    await read(h);
    expect(await h.say('cambia la hora')).toBe(
      '¿A qué hora vence? Di «fin del día» para las 23:59.',
    );
    expect(await h.say('sí, guárdalo')).toBe(
      `${replies.nothingToSave} ¿A qué hora vence? Di «fin del día» para las 23:59.`,
    );
    expect(await h.say('a las 9 de la noche')).toContain('a las 21:00');
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
    const [proposal] = await h.proposals();
    expect(proposal!.payload!.fin).toBe('2026-12-23T02:00:00.000Z');
  });

  it.each([
    ['cambia el título', 'informe semanal', 'Entrega «informe semanal»'],
    ['cambia la fecha', 'el 23 de diciembre', 'miércoles 23 de diciembre de 2026 a las 20:00'],
  ])('«%s» vuelve a preguntar y a leer', async (command, answer, expected) => {
    const h = await harness();
    await read(h);
    await h.say(command);
    expect(await h.say(answer)).toContain(expected);
    expect(await h.proposals()).toEqual([]);
  });

  it('una entrega no tiene duración que cambiar', async () => {
    const h = await harness();
    await read(h);
    expect(await h.say('cambia la duración')).toBe(replies.noDurationToChange);
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
  });

  it('si el contenido cambia por otra vía, la lectura anterior ya no vale', async () => {
    const h = await harness();
    await read(h);
    // Alguien (otro proceso) edita la captura entre la lectura y la confirmación.
    await h.store.transaction((tx) => {
      const capture = tx.listCaptures()[0]!;
      tx.saveCapture({
        ...capture,
        items: capture.items.map((item) => ({ ...item, title: 'otro título' })),
      });
    });
    expect(await h.say('sí, guárdalo')).toBe(
      `${replies.readingChanged} ${READING.replace('informe mensual', 'otro título')}`,
    );
    expect(await h.proposals()).toEqual([]);
  });

  it('con texto libre durante la lectura no se edita nada y se explica qué hacer', async () => {
    const h = await harness();
    await read(h);
    expect(await h.say('mejor para el lunes')).toBe(replies.captureWaiting);
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
  });
});

describe('respuestas que no se entienden y fechas imposibles', () => {
  it('repite la pregunta cuando no entiende', async () => {
    const h = await harness();
    await h.dialogue('agrega una entrega', 'informe', 'el próximo martes a las 8');
    expect(await h.say('cualquiera')).toBe(
      `${replies.notUnderstood} ¿Te refieres al martes 15 o al martes 22 de diciembre?`,
    );
    expect(await h.say('el 15')).toBe('¿A las 8 de la mañana o de la noche?');
  });

  it('una fecha pasada se pregunta de nuevo y un vencimiento sin hora no se deduce', async () => {
    const h = await harness();
    await h.dialogue('agrega una entrega', 'informe');
    expect(await h.say('1 de enero de 2026')).toBe(
      'Esa fecha, jueves 1 de enero de 2026, ya pasó. ¿Para qué otra fecha?',
    );
    expect(await h.say('el viernes')).toBe('¿A qué hora vence? Di «fin del día» para las 23:59.');
    expect(await h.say('fin del día')).toContain('viernes 18 de diciembre de 2026 a las 23:59');
  });

  it('no deduce nada de una fecha que no entiende', async () => {
    const h = await harness();
    await h.dialogue('agrega una entrega', 'informe');
    expect(await h.say('cuando pueda')).toBe('No entendí la fecha «cuando pueda». ¿Para qué día?');
    expect(await h.proposals()).toEqual([]);
  });
});

describe('elementos completos e incompletos', () => {
  it('los incompletos no bloquean a los completos', async () => {
    const h = await harness();
    await read(h);
    // Mientras tanto, otro evento queda a medias.
    expect(await h.say('agrega una prueba')).toBe('¿Cuál es el título?');
    expect(await h.say('química')).toBe('¿Cuándo es la prueba?');
    await h.say('cancela');
    await h.open();
    expect(await h.say('¿qué entendiste?')).toBe(
      READING.replace(
        'Para guardarla',
        'Quedan sin completar y no se guardan ahora: Prueba «química». Para guardarla',
      ),
    );
    // Se guarda lo completo y se sigue con lo que falta.
    expect(await h.say('sí, guárdalo')).toBe('Guardada. ¿Cuándo es la prueba?');
    expect(await h.proposals()).toHaveLength(1);
    expect(await h.say('el viernes a las 3 de la tarde')).toBe('¿Cuánto dura?');
    expect(await h.say('una hora')).toContain(
      'Prueba «química»: el viernes 18 de diciembre de 2026',
    );
    expect(await h.say('sí, guárdalo')).toBe('Guardada.');
    expect((await h.proposals()).map((p) => p.payload!.tipo)).toEqual(['entrega', 'prueba']);
  });

  it('varios elementos completos se leen juntos y se guardan con una sola confirmación', async () => {
    const h = await harness();
    await read(h);
    await h.dialogue('agrega una prueba', 'química', 'el viernes a las 3 de la tarde');
    const reading = await h.say('una hora');
    expect(reading).toMatch(/^Tengo 2 elementos listos\. 1\. Entrega «informe mensual»/);
    expect(reading).toMatch(/2\. Prueba «química»[^]*Para guardarlos di «sí, guárdalo»\.$/);
    const output = await h.send({ texto: 'sí, guárdalo' });
    expect(output.respuesta).toBe('Guardadas.');
    expect(output.efectos).toHaveLength(2);
    expect(await h.proposals()).toHaveLength(2);
  });

  it('un bloque de estudio puede vincularse a una entrega ya propuesta', async () => {
    const h = await harness();
    await read(h);
    await h.say('sí, guárdalo');
    await h.dialogue('agrega un bloque de estudio', 'repasar', 'mañana a las 4 de la tarde');
    expect(await h.say('una hora')).toBe(
      '¿Lo relaciono con alguna de tus entregas? Tienes: «informe mensual». Di el título o «ninguna».',
    );
    expect(await h.say('el informe mensual')).toContain(
      ', dura 1 hora, para la entrega «informe mensual», hora de Guayaquil',
    );
    await h.say('sí, guárdalo');
    const proposals = await h.proposals();
    expect(proposals[1]!.payload!.entrega).toEqual({
      propuesta: proposals[0]!.id,
      titulo: 'informe mensual',
    });
  });
});

describe('duplicados semánticos', () => {
  it('se detectan antes de leer y no proponen nada', async () => {
    const h = await harness();
    await read(h);
    await h.say('sí, guárdalo');
    await h.dialogue(
      'agrega una entrega',
      'INFORME  mensual',
      'el 22 de diciembre a las 8 de la noche',
    );
    // La última respuesta ya era la del duplicado: no hubo lectura.
    const captures = await h.captures();
    expect(captures[0]).toMatchObject({ status: 'cerrada', items: [] });
    expect(await h.proposals()).toHaveLength(1);
    // Lo único que se guardó es lo de hace un momento: repetir la confirmación no hace nada más.
    expect(await h.say('sí, guárdalo')).toBe(replies.alreadySaved);
  });

  it('responde que ya la tiene en lugar de leer', async () => {
    const h = await harness();
    await read(h);
    await h.say('sí, guárdalo');
    await h.dialogue('agrega una entrega', 'informe mensual', 'el 22 de diciembre');
    expect(await h.say('a las 20:00')).toBe(replies.duplicate('entrega'));
  });

  it('también cuenta lo que ya existe en el calendario, y consulta una sola vez por clave', async () => {
    const asked: string[] = [];
    const h = await harness({
      options: {
        duplicates: {
          exists: async (key) => {
            asked.push(key);
            return true;
          },
        },
      },
    });
    await h.dialogue('agrega una entrega', 'informe', 'el 22 de diciembre');
    expect(await h.say('a las 20:00')).toBe(replies.duplicate('entrega'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(await h.proposals()).toEqual([]);
  });

  it('si el calendario no responde, sigue con lo que Jarvis sabe', async () => {
    const h = await harness({
      options: {
        duplicates: {
          exists: async () => {
            throw new Error('sin red');
          },
        },
      },
    });
    await h.dialogue('agrega una entrega', 'informe', 'el 22 de diciembre');
    expect(await h.say('a las 20:00')).toMatch(
      /^Entrega «informe»: vence el martes 22 de diciembre/,
    );
  });

  it('si el calendario dice que no existe, lee la propuesta', async () => {
    const h = await harness({ options: { duplicates: { exists: async () => false } } });
    await h.dialogue('agrega una entrega', 'informe', 'el 22 de diciembre');
    expect(await h.say('a las 20:00')).toMatch(/Para guardarla di «sí, guárdalo»\.$/);
  });
});

describe('órdenes durante la captura', () => {
  it('las órdenes del borrador no actúan mientras Jarvis pregunta', async () => {
    const h = await harness();
    await h.say('agrega una entrega');
    for (const command of ['listo, procesa', 'borra lo último', 'corrige lo último', 'reintenta']) {
      expect(await h.say(command)).toBe(replies.captureBusy);
    }
    expect(await h.jobs()).toEqual([]);
  });

  it('«cancela» conserva el evento a medias y «continúa» lo retoma', async () => {
    const h = await harness();
    await h.dialogue('agrega una entrega', 'informe');
    const output = await h.send({ texto: 'cancela' });
    expect(output.respuesta).toBe(replies.cancelledKeepingCapture);
    expect(output.efectos).toEqual([{ tipo: 'fin_sesion' }]);
    expect(await h.open()).toBe(`${replies.greeting} ${replies.openCaptureNotice}`);
    expect(await h.say('continúa')).toBe(`${replies.resumeCapture} ¿Para cuándo vence?`);
    expect(await h.say('el 22 de diciembre a las 20:00')).toMatch(/Para guardarla/);
  });

  it('descartar pide su propia confirmación y no guarda nada', async () => {
    const h = await harness();
    await h.dialogue('agrega una entrega', 'informe');
    expect(await h.say('descarta la entrega')).toBe(replies.askDiscardCapture);
    expect(await h.say('sí')).toBe(replies.bareAnswer);
    const output = await h.send({ texto: 'sí, descártalo' });
    expect(output.respuesta).toBe(replies.discardedCapture);
    expect(output.efectos).toEqual([{ tipo: 'captura_descartada' }]);
    expect((await h.captures())[0]).toMatchObject({ status: 'descartada', items: [] });
    expect(await h.say('sí, descártalo')).toBe(replies.noDraft);
    expect(await h.say('descarta la entrega')).toBe(replies.noCapture);
  });

  it('el borrador libre sigue funcionando cuando no hay una captura viva', async () => {
    const h = await harness();
    await h.say('organizar una mudanza');
    await h.dialogue('agrega una entrega', 'informe');
    await h.say('cancela');
    await h.open();
    // Sin pregunta viva, lo dictado va al borrador.
    expect(await h.say('es el viernes')).toBe(replies.noted);
    // Gana lo más reciente: el borrador. El evento a medias vuelve al terminar con el borrador.
    expect(await h.say('¿qué entendiste?')).toContain('1. organizar una mudanza 2. es el viernes');
    await h.say('descarta el borrador');
    await h.say('sí, descártalo');
    expect(await h.say('continúa')).toBe(`${replies.resumeCapture} ¿Para cuándo vence?`);
  });

  it('«ayuda» menciona las frases del calendario', async () => {
    const h = await harness();
    expect(await h.say('ayuda')).toContain('agrega una entrega');
  });

  it('el título puede decir cualquier cosa y no se interpreta como orden dentro de otro texto', async () => {
    const h = await harness();
    await h.dialogue('agrega una entrega', 'la caja dice sí, guárdalo en la tapa');
    expect((await h.captures())[0]!.items[0]!.title).toBe('la caja dice sí, guárdalo en la tapa');
    expect(await h.proposals()).toEqual([]);
  });
});

describe('registros sin texto dictado (SEC-LOG-01)', () => {
  it('la auditoría solo guarda metadatos', async () => {
    const h = await harness();
    const canary = 'CANARIO-zanahoria-7731';
    await h.dialogue('agrega una entrega', canary, `el 22 de diciembre a las ${canary}`);
    await h.say('el 22 de diciembre a las 8 de la noche');
    await h.say('sí, guárdalo');
    const audit = JSON.stringify(await h.audit());
    expect(audit).not.toContain(canary);
    expect(audit).not.toContain('informe');
    expect((await h.audit()).map((e) => e.event)).toEqual(
      expect.arrayContaining(['captura_abierta', 'propuesta_aprobada']),
    );
  });
});

describe('propiedad: ninguna secuencia de turnos duplica un evento', () => {
  const pool = [
    'agrega una entrega',
    'agrega una prueba',
    'informe mensual',
    'química',
    'el 22 de diciembre a las 8 de la noche',
    'el próximo martes a las 8',
    'el 22',
    'de la noche',
    'el viernes a las 3 de la tarde',
    'una hora',
    'sí, guárdalo',
    'sí, guárdalo',
    'cambia la hora',
    'cambia el título',
    'cancela',
    'continúa',
    '¿qué entendiste?',
    'sí',
    'descarta la captura',
    'sí, descártalo',
  ];

  it('cada clave de duplicado tiene como máximo una propuesta y cada propuesta una aprobación', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom(...pool), { maxLength: 30 }), async (turns) => {
        const h = await harness();
        for (const text of turns) {
          await h.say(text);
          if (text === 'cancela') await h.open();
        }
        const proposals = await h.proposals();
        const keys = proposals.map((p) => p.dedupeKey);
        expect(new Set(keys).size).toBe(keys.length);
        expect((await h.approvals()).length).toBe(proposals.length);
        expect(
          (await h.captures()).filter((c) => c.status === 'abierta').length,
        ).toBeLessThanOrEqual(1);
      }),
      { numRuns: 60 },
    );
  });
});
