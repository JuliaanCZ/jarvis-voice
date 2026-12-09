import { describe, expect, it } from 'vitest';
import type { CalibrationData, CalibrationSample, PhraseIntent, Trial } from '@jarvis/config';

import {
  activationOf,
  CalibrationSession,
  evaluatePhrase,
  formatReport,
  nearPhrases,
  PROCESS_NEAR,
  REQUIRED_DICTATIONS,
  REQUIRED_HITS,
  type Phrases,
} from '../src/index.js';

const PHRASES: Phrases = {
  process: ['listo procesa'],
  save: ['si guardalo'],
  discard: ['si descartalo'],
  confirmSwitch: ['si cambia'],
};
const AT = '2026-12-14T10:00:00-05:00';

const sample = (
  intent: PhraseIntent,
  trial: Trial,
  said: string,
  heard = said,
  activated?: PhraseIntent | null,
): CalibrationSample => ({
  intent,
  trial,
  said,
  heard,
  alexaIntent: 'DictarIntent',
  activated: activated === undefined ? activationOf(heard, PHRASES) : activated,
  at: AT,
});

const hits = (trial: Trial, n = REQUIRED_HITS) =>
  Array.from({ length: n }, () => sample('process', trial, 'listo procesa'));
const near = () => PROCESS_NEAR.map((p) => sample('process', 'cercana', p));
const dictations = (n = REQUIRED_DICTATIONS) =>
  Array.from({ length: n }, () =>
    sample('process', 'dictado', 'la caja dice listo procesa en la tapa'),
  );
const complete = () => [...hits('1m'), ...hits('3m'), ...near(), ...dictations()];

describe('qué activa una frase (la clasificación es la del núcleo)', () => {
  it.each([
    ['listo procesa', 'process'],
    ['Listo, procesa.', 'process'],
    ['sí, guárdalo', 'save'],
    ['si descartalo', 'discard'],
    ['sí, cambia', 'confirmSwitch'],
  ])('«%s» activa %s', (text, intent) => {
    expect(activationOf(text, PHRASES)).toBe(intent);
  });

  it.each([
    'listo',
    'procesa',
    'lista',
    'listo para procesar',
    'sí',
    'no',
    'la caja dice listo procesa en la tapa',
    'listo procesa los datos',
    '',
  ])('«%s» no activa nada', (text) => {
    expect(activationOf(text, PHRASES)).toBeNull();
  });

  it('«sí» suelto no activa aunque la configuración lo tenga como frase de cambio', () => {
    expect(activationOf('sí', { ...PHRASES, confirmSwitch: ['sí'] })).toBeNull();
  });
});

describe('frases parecidas por probar', () => {
  it('para procesar son las del plan', () => {
    expect(nearPhrases('process', 'listo procesa')).toEqual([
      'listo',
      'procesa',
      'lista',
      'listo para procesar',
    ]);
  });

  it('para las demás, cada palabra y el orden inverso', () => {
    expect(nearPhrases('save', 'sí, guárdalo')).toEqual(['si', 'guardalo', 'guardalo si']);
  });
});

describe('criterios de aprobación (§4.7)', () => {
  const verdict = (samples: CalibrationSample[]) =>
    evaluatePhrase(samples, 'process', 'listo procesa');

  it('con 10/10 a 1 m y a 3 m, parecidas y dictados sin activar, se aprueba', () => {
    expect(verdict(complete())).toMatchObject({ approved: true, pending: [] });
  });

  it('con 9 de 10 a 1 m no', () => {
    const run = hits('1m', 9);
    run.push(sample('process', '1m', 'listo procesa', 'listo proceso', null));
    const result = verdict([...run, ...hits('3m'), ...near(), ...dictations()]);
    expect(result.approved).toBe(false);
    expect(result.near1m).toEqual({ hits: 9, total: 10 });
    expect(result.pending).toEqual(['falló a 1 m']);
  });

  it('con solo 9 pruebas a 3 m faltan pruebas', () => {
    const result = verdict([...hits('1m'), ...hits('3m', 9), ...near(), ...dictations()]);
    expect(result.pending).toEqual(['faltan pruebas a 3 m']);
  });

  it('cuentan las últimas diez: un fallo viejo seguido de diez aciertos no impide aprobar', () => {
    const old = sample('process', '1m', 'listo procesa', 'listo', null);
    expect(verdict([old, ...complete()]).approved).toBe(true);
    // Pero un fallo reciente sí.
    const bad = verdict([...complete(), old]);
    expect(bad.approved).toBe(false);
    expect(bad.near1m).toEqual({ hits: 9, total: 10 });
  });

  it('un acierto exige el texto exacto y la activación: un texto distinto es un fallo', () => {
    const almost = Array.from({ length: 10 }, () =>
      sample('process', '1m', 'listo procesa', 'listo procesar', null),
    );
    expect(verdict(almost).near1m).toEqual({ hits: 0, total: 10 });
  });

  it('las pruebas de otra frase, otro intent o otra distancia no cuentan', () => {
    const others = [
      ...Array.from({ length: 10 }, () => sample('save', '1m', 'si guardalo')),
      ...Array.from({ length: 10 }, () =>
        sample('process', '3m', 'otra frase', 'otra frase', null),
      ),
    ];
    expect(verdict(others).near1m.total).toBe(0);
    expect(verdict(others).near3m.total).toBe(0);
  });

  it('faltan frases parecidas: se nombran', () => {
    const partial = [...hits('1m'), ...hits('3m'), ...near().slice(0, 2), ...dictations()];
    const result = verdict(partial);
    expect(result.similar.missing).toEqual(['lista', 'listo para procesar']);
    expect(result.pending).toEqual(['faltan frases parecidas: lista, listo para procesar']);
  });

  it('una frase parecida que activa algo lo impide, aunque sea de otro intent', () => {
    const activating = near().map((s) =>
      s.said === 'lista' ? { ...s, heard: 'si guardalo', activated: 'save' as const } : s,
    );
    const result = verdict([...hits('1m'), ...hits('3m'), ...activating, ...dictations()]);
    expect(result.similar.activations).toBe(1);
    expect(result.pending).toEqual(['una frase parecida activó algo']);
  });

  it('una frase parecida repetida y corregida (la última sin activar) vuelve a valer', () => {
    const bad = {
      ...sample('process', 'cercana', 'lista'),
      heard: 'listo procesa',
      activated: 'process' as const,
    };
    expect(verdict([bad, ...complete()]).approved).toBe(true);
    expect(verdict([...complete(), bad]).approved).toBe(false);
  });

  it('faltan o activan los dictados', () => {
    const base = [...hits('1m'), ...hits('3m'), ...near()];
    expect(verdict([...base, ...dictations(2)]).pending).toEqual([
      'faltan pruebas dentro de un dictado',
    ]);
    const active = sample('process', 'dictado', 'listo procesa', 'listo procesa');
    expect(active.activated).toBe('process');
    expect(verdict([...base, ...dictations(2), active]).pending).toEqual([
      'una frase dentro de un dictado activó algo',
    ]);
  });
});

describe('informe', () => {
  it('muestra el resumen y lo pendiente de cada frase', () => {
    const lines = formatReport([
      evaluatePhrase(complete(), 'process', 'listo procesa'),
      evaluatePhrase([], 'save', 'si guardalo'),
    ]);
    expect(lines[0]).toBe(
      '✓ procesar «listo procesa»: 1 m 10/10, 3 m 10/10, parecidas sin probar 0, dictado 3 pruebas → aprobada',
    );
    expect(lines[1]).toContain('guardar «si guardalo»');
    expect(lines[1]).toContain('→ pendiente');
    expect(lines).toContain('    - faltan pruebas a 1 m');
  });
});

describe('sesión de calibración', () => {
  function session(initial: Partial<CalibrationData> = {}) {
    const saved: CalibrationData[] = [];
    let now = Date.parse('2026-12-14T15:00:00Z');
    const instance = new CalibrationSession({
      phrases: PHRASES,
      data: { approved: [], samples: [], ...initial },
      persist: (data) => saved.push(data),
      now: () => now,
    });
    return { instance, saved, tick: () => (now += 1_000) };
  }

  it('sin un objetivo elegido no registra nada', () => {
    const { instance, saved } = session();
    expect(instance.record('DictarIntent', 'listo procesa')).toBeUndefined();
    expect(saved).toEqual([]);
  });

  it('registra intent y texto normalizado, evalúa y guarda tras cada muestra', () => {
    const { instance, saved } = session();
    instance.setTarget({ intent: 'process', trial: '1m', said: 'listo procesa' });
    const recorded = instance.record('DictarIntent', '  Listo, Procesa. ');
    expect(recorded?.good).toBe(true);
    expect(recorded?.sample).toMatchObject({
      intent: 'process',
      trial: '1m',
      heard: 'listo procesa',
      alexaIntent: 'DictarIntent',
      activated: 'process',
      at: '2026-12-14T15:00:00.000Z',
    });
    expect(saved).toHaveLength(1);
    expect(instance.record('AMAZON.FallbackIntent', '')?.good).toBe(false);
    expect(saved).toHaveLength(2);
  });

  it('una frase parecida que activa algo es mala; una que no, buena', () => {
    const { instance } = session();
    instance.setTarget({ intent: 'process', trial: 'cercana', said: 'lista' });
    expect(instance.record('DictarIntent', 'lista')?.good).toBe(true);
    expect(instance.record('DictarIntent', 'listo procesa')?.good).toBe(false);
  });

  it('aprueba la frase al completarse los criterios y la retira si luego falla', () => {
    const { instance, tick } = session();
    const run = (trial: Trial, said: string, heard: string, times: number) => {
      instance.setTarget({ intent: 'process', trial, said });
      for (let i = 0; i < times; i += 1) {
        tick();
        instance.record('DictarIntent', heard);
      }
    };
    run('1m', 'listo procesa', 'listo procesa', 10);
    run('3m', 'listo procesa', 'listo procesa', 10);
    for (const p of PROCESS_NEAR) run('cercana', p, p, 1);
    expect(instance.data.approved).toEqual([]);
    run('dictado', 'la caja dice listo procesa', 'la caja dice listo procesa', 3);
    expect(instance.data.approved).toEqual([
      { intent: 'process', phrase: 'listo procesa', approvedAt: '2026-12-14T15:00:27.000Z' },
    ]);
    // Un fallo a 3 m rompe el 10/10 y la aprobación se retira.
    run('3m', 'listo procesa', 'listo', 1);
    expect(instance.data.approved).toEqual([]);
    expect(instance.report()[0]?.approved).toBe(false);
  });

  it('conserva las aprobaciones de los intents que no se están probando', () => {
    const existing = { intent: 'save' as const, phrase: 'si guardalo', approvedAt: AT };
    const { instance } = session({ approved: [existing] });
    instance.setTarget({ intent: 'process', trial: '1m', said: 'listo procesa' });
    instance.record('DictarIntent', 'listo procesa');
    expect(instance.data.approved).toContainEqual(existing);
  });

  it('recorta los textos largos y entrega copias', () => {
    const { instance } = session();
    instance.setTarget({ intent: 'process', trial: 'dictado', said: 'x'.repeat(500) });
    const recorded = instance.record('DictarIntent', 'y'.repeat(500));
    expect(recorded?.sample.said).toHaveLength(300);
    expect(recorded?.sample.heard).toHaveLength(300);
    instance.data.samples.length = 0;
    expect(instance.data.samples).toHaveLength(1);
    expect(instance.target?.trial).toBe('dictado');
  });
});
