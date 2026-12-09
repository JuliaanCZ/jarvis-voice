import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ask, currentPrompt, isLate, PROMPT_TTL_MS } from '../src/draft/confirm.js';
import { appendFragment, newDraft } from '../src/draft/draft.js';
import { DEFAULT_PHRASES, interpret } from '../src/draft/interpret.js';
import { idempotencyKey, nextAttempt, type Job, type JobStatus } from '../src/draft/job.js';

const command = (text: string, phrases = DEFAULT_PHRASES) => {
  const result = interpret(text, phrases);
  return result.kind === 'orden' ? result.command : 'fragmento';
};

describe('intérprete', () => {
  it.each([
    ['Listo, procesa.', 'procesar'],
    ['  LISTO   PROCESA ', 'procesar'],
    ['Sí, descártalo', 'confirmar_descarte'],
    ['descarta el borrador', 'descartar'],
    ['Borra lo último', 'borrar_ultimo'],
    ['corrige lo último', 'corregir_ultimo'],
    ['¿Qué entendiste?', 'leer'],
    ['léeme el borrador', 'leer'],
    ['continúa', 'retomar'],
    ['Cancela', 'cancelar'],
    ['para', 'cancelar'],
    ['reintenta', 'reintentar'],
    ['ayuda', 'ayuda'],
    ['sí, guárdalo', 'guardar'],
    ['Sí, guárdalo.', 'guardar'],
    ['agrega una entrega', 'agregar_entrega'],
    ['agrega 1 entrega', 'agregar_entrega'],
    ['agregar 1 entrega', 'agregar_entrega'],
    ['Agrega una prueba', 'agregar_prueba'],
    ['agrega 1 prueba', 'agregar_prueba'],
    ['agregar 1 prueba', 'agregar_prueba'],
    ['agrega un bloque de estudio', 'agregar_estudio'],
    ['agrega 1 bloque de estudio', 'agregar_estudio'],
    ['agregar 1 bloque de estudio', 'agregar_estudio'],
    ['cambia el título', 'cambiar_titulo'],
    ['cambia la fecha', 'cambiar_fecha'],
    ['cambia la hora', 'cambiar_hora'],
    ['cambia la duración', 'cambiar_duracion'],
    ['descarta la captura', 'descartar_captura'],
    ['descarta la entrega', 'descartar_captura'],
  ])('«%s» → %s', (text, expected) => {
    expect(command(text)).toBe(expected);
  });

  it.each(['sí', 'Sí.', 'no', 'listo', '¡Listo!'])('SEC-CONF-02: «%s» no autoriza', (text) => {
    expect(command(text)).toBe('respuesta_suelta');
    expect(
      command(text, { process: ['si', 'listo', 'no'], save: ['si', 'no'], discard: ['si'] }),
    ).toBe('respuesta_suelta');
  });

  it.each([
    'el informe debe estar listo procesa los datos',
    'dile que diga listo procesa',
    'la frase es «listo, procesa»',
    'listo para procesar',
    'procesa',
    'lista',
    'agrega: sí, descártalo cuando termines',
    'agrega una entrega de informes',
    'agrega 1 entrega de informes',
    'dile que diga sí, guárdalo',
    'sí, guárdalo todo',
    'guárdalo',
  ])('SEC-CONF-06: «%s» es texto', (text) => {
    expect(command(text)).toBe('fragmento');
  });

  it('una frase rodeada de texto nunca es una orden', () => {
    const word = fc.stringMatching(/^[a-z]{1,10}$/);
    fc.assert(
      fc.property(word, fc.boolean(), (extra, before) => {
        const text = before ? `${extra} listo procesa` : `listo procesa ${extra}`;
        expect(command(text)).toBe('fragmento');
      }),
    );
  });

  it('usa las frases configuradas', () => {
    const phrases = { process: ['envíalo ya'], save: ['si anótalo'], discard: ['si bórralo'] };
    expect(command('envíalo ya', phrases)).toBe('procesar');
    expect(command('sí, anótalo', phrases)).toBe('guardar');
    expect(command('sí, guárdalo', phrases)).toBe('fragmento');
    expect(command('listo procesa', phrases)).toBe('fragmento');
  });
});

describe('pregunta vigente', () => {
  const draft = appendFragment(
    newDraft({ id: 'b', owner: 'p', provider: null, now: 0 }),
    { text: 'uno', requestHash: 'r' },
    0,
  );
  const context = { sessionHash: 's1', epoch: 'e1', now: 1000 };
  const asked = ask(draft, 'algo_mas', context);

  it('vale con la misma versión, sesión y época hasta 5 min', () => {
    expect(currentPrompt(asked, 'algo_mas', context)).not.toBeNull();
    const last = { ...context, now: 1000 + PROMPT_TTL_MS };
    expect(currentPrompt(asked, 'algo_mas', last)).not.toBeNull();
  });

  it.each([
    ['otra sesión', { ...context, sessionHash: 's2' }],
    ['otra época', { ...context, epoch: 'e2' }],
    ['vencida', { ...context, now: 1001 + PROMPT_TTL_MS }],
    ['reloj hacia atrás', { ...context, now: 999 }],
  ])('SEC-CONF-03: no vale con %s', (_name, other) => {
    expect(currentPrompt(asked, 'algo_mas', other)).toBeNull();
  });

  it('SEC-CONF-03: no vale si el contenido cambió o la pregunta era otra', () => {
    expect(currentPrompt({ ...asked, version: 2 }, 'algo_mas', context)).toBeNull();
    expect(currentPrompt(asked, 'confirmar_descarte', context)).toBeNull();
    expect(currentPrompt(draft, 'algo_mas', context)).toBeNull();
  });

  it('SEC-CONF-07: más de 6 s es tarde', () => {
    expect(isLate(0, 6000)).toBe(false);
    expect(isLate(0, 6001)).toBe(true);
  });
});

describe('idempotencia e intentos', () => {
  const identity = {
    installationId: 'jv-1',
    draftId: 'b-1',
    draftVersion: 1,
    provider: { id: 'ficticio', profile: 'demo' },
    attempt: 1,
  };

  it('la clave cambia con cada componente y es estable', () => {
    const variants = [
      identity,
      { ...identity, installationId: 'jv-2' },
      { ...identity, draftId: 'b-2' },
      { ...identity, draftVersion: 2 },
      { ...identity, provider: { id: 'otro', profile: 'demo' } },
      { ...identity, provider: { id: 'ficticio', profile: 'otra' } },
      { ...identity, attempt: 2 },
    ];
    expect(new Set(variants.map(idempotencyKey)).size).toBe(variants.length);
    expect(idempotencyKey({ ...identity })).toBe(idempotencyKey(identity));
  });

  it('no confunde límites entre campos', () => {
    expect(idempotencyKey({ ...identity, installationId: 'a', draftId: 'bc' })).not.toBe(
      idempotencyKey({ ...identity, installationId: 'ab', draftId: 'c' }),
    );
  });

  it.each<[JobStatus, number | null]>([
    ['interrumpido', 2],
    ['fallido', 2],
    ['cupo_agotado', 2],
    ['caducado', 2],
    ['requiere_confirmacion', 2],
    ['en_cola', null],
    ['ejecutando', null],
    ['hecho', null],
    ['necesita_datos', null],
    ['cancelado', null],
  ])('SEC-CONF-08: reintentar desde %s → %s', (status, expected) => {
    expect(nextAttempt({ status, attempt: 1 } as Job)).toBe(expected);
  });
});
