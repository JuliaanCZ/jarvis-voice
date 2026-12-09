/**
 * Calibración de frases en el Echo (plan §4.7). Una frase de control se aprueba si, con lo que
 * Alexa entregó de verdad:
 *   - acierta 10 de 10 a 1 m y 10 de 10 a 3 m (las últimas diez pruebas de cada distancia),
 *   - no activa nada con frases parecidas (la última prueba de cada una),
 *   - no activa nada cuando aparece en medio de un dictado (las últimas tres pruebas).
 * La clasificación es la del núcleo: aquí no se interpreta ningún texto por cuenta propia.
 */
import {
  normalizePhrase,
  type CalibrationApproval,
  type CalibrationData,
  type CalibrationSample,
  type JarvisConfig,
  type PhraseIntent,
  type Trial,
} from '@jarvis/config';
import { interpret } from '@jarvis/core';

export type Phrases = JarvisConfig['alexa']['phrases'];

export const REQUIRED_HITS = 10;
export const REQUIRED_DICTATIONS = 3;
/** Las frases parecidas que el plan pide probar para «listo, procesa». */
export const PROCESS_NEAR = ['listo', 'procesa', 'lista', 'listo para procesar'] as const;
const BARE = new Set(['si', 'no', 'listo']);

/** Qué debe probarse como «parecido»: las del plan para procesar; para el resto, cada palabra y el orden inverso. */
export function nearPhrases(intent: PhraseIntent, phrase: string): string[] {
  if (intent === 'process') return [...PROCESS_NEAR];
  const words = normalizePhrase(phrase).split(' ');
  return [...new Set([...words, [...words].reverse().join(' ')])].filter((p) => p !== '');
}

/** La frase de control que el núcleo activaría con ese texto, si alguna. */
export function activationOf(text: string, phrases: Phrases): PhraseIntent | null {
  const heard = interpret(text, phrases);
  if (heard.kind === 'orden') {
    if (heard.command === 'procesar') return 'process';
    if (heard.command === 'guardar') return 'save';
    if (heard.command === 'confirmar_descarte') return 'discard';
  }
  const said = normalizePhrase(text);
  if (BARE.has(said)) return null;
  return phrases.confirmSwitch.some((p) => normalizePhrase(p) === said) ? 'confirmSwitch' : null;
}

const same = (a: string, b: string) => normalizePhrase(a) === normalizePhrase(b);
const isHit = (s: CalibrationSample) => s.activated === s.intent && same(s.heard, s.said);

export interface DistanceResult {
  hits: number;
  total: number;
}

export interface PhraseVerdict {
  intent: PhraseIntent;
  phrase: string;
  approved: boolean;
  near1m: DistanceResult;
  near3m: DistanceResult;
  /** Frases parecidas que faltan por probar y cuántas activaron algo. */
  similar: { missing: string[]; activations: number };
  dictation: { tested: number; activations: number };
  pending: string[];
}

function lastRun(samples: CalibrationSample[], intent: PhraseIntent, trial: Trial, phrase: string) {
  const run = samples
    .filter((s) => s.intent === intent && s.trial === trial && same(s.said, phrase))
    .slice(-REQUIRED_HITS);
  return { hits: run.filter(isHit).length, total: run.length };
}

export function evaluatePhrase(
  samples: CalibrationSample[],
  intent: PhraseIntent,
  phrase: string,
): PhraseVerdict {
  const near1m = lastRun(samples, intent, '1m', phrase);
  const near3m = lastRun(samples, intent, '3m', phrase);

  const similarSamples = samples.filter((s) => s.intent === intent && s.trial === 'cercana');
  const missing: string[] = [];
  let activations = 0;
  for (const required of nearPhrases(intent, phrase)) {
    const latest = similarSamples.filter((s) => same(s.said, required)).at(-1);
    if (!latest) missing.push(required);
    else if (latest.activated !== null) activations += 1;
  }

  const dictations = samples
    .filter((s) => s.intent === intent && s.trial === 'dictado')
    .slice(-REQUIRED_DICTATIONS);
  const dictation = {
    tested: dictations.length,
    activations: dictations.filter((s) => s.activated !== null).length,
  };

  const pending: string[] = [];
  for (const [label, result] of [
    ['1 m', near1m],
    ['3 m', near3m],
  ] as const) {
    if (result.total < REQUIRED_HITS) pending.push(`faltan pruebas a ${label}`);
    else if (result.hits < REQUIRED_HITS) pending.push(`falló a ${label}`);
  }
  if (missing.length > 0) pending.push(`faltan frases parecidas: ${missing.join(', ')}`);
  if (activations > 0) pending.push('una frase parecida activó algo');
  if (dictation.tested < REQUIRED_DICTATIONS) pending.push('faltan pruebas dentro de un dictado');
  if (dictation.activations > 0) pending.push('una frase dentro de un dictado activó algo');

  return {
    intent,
    phrase,
    approved: pending.length === 0,
    near1m,
    near3m,
    similar: { missing, activations },
    dictation,
    pending,
  };
}

export const INTENT_LABEL: Record<PhraseIntent, string> = {
  process: 'procesar',
  save: 'guardar',
  discard: 'descartar',
  confirmSwitch: 'confirmar cambio',
};

export function evaluateAll(samples: CalibrationSample[], phrases: Phrases): PhraseVerdict[] {
  return (['process', 'save', 'discard', 'confirmSwitch'] as const).flatMap((intent) =>
    phrases[intent].map((phrase) => evaluatePhrase(samples, intent, phrase)),
  );
}

export function formatReport(verdicts: PhraseVerdict[]): string[] {
  return verdicts.flatMap((v) => [
    `${v.approved ? '✓' : '·'} ${INTENT_LABEL[v.intent]} «${v.phrase}»: ` +
      `1 m ${v.near1m.hits}/${v.near1m.total}, 3 m ${v.near3m.hits}/${v.near3m.total}, ` +
      `parecidas sin probar ${v.similar.missing.length}, dictado ${v.dictation.tested} pruebas` +
      (v.approved ? ' → aprobada' : ' → pendiente'),
    ...v.pending.map((p) => `    - ${p}`),
  ]);
}

export interface Target {
  intent: PhraseIntent;
  trial: Trial;
  /** Lo que la persona va a decir. */
  said: string;
}

export interface Recorded {
  sample: CalibrationSample;
  /** `true` si salió como se esperaba (acierto a 1 m o 3 m; sin activación en parecidas y dictados). */
  good: boolean;
}

export interface CalibrationSessionOptions {
  phrases: Phrases;
  data: CalibrationData;
  /** Escribe `calibration.json` después de cada muestra. */
  persist(data: CalibrationData): void;
  now(): number;
  /** Para mostrarle a la persona cada muestra en la terminal. */
  onRecord?(recorded: Recorded): void;
}

/** Las pruebas de una sesión de calibración: ninguna toca el núcleo, solo el archivo local. */
export class CalibrationSession {
  #target: Target | undefined;
  #data: CalibrationData;

  constructor(private readonly options: CalibrationSessionOptions) {
    this.#data = { approved: [...options.data.approved], samples: [...options.data.samples] };
  }

  get target(): Target | undefined {
    return this.#target;
  }

  get data(): CalibrationData {
    return { approved: [...this.#data.approved], samples: [...this.#data.samples] };
  }

  setTarget(target: Target | undefined): void {
    this.#target = target;
  }

  report(): PhraseVerdict[] {
    return evaluateAll(this.#data.samples, this.options.phrases);
  }

  /** Registra lo que llegó. Sin un objetivo elegido no registra nada. */
  record(alexaIntent: string, received: string): Recorded | undefined {
    const target = this.#target;
    if (!target) return undefined;
    const heard = normalizePhrase(received).slice(0, 300);
    const activated = activationOf(heard, this.options.phrases);
    const sample: CalibrationSample = {
      intent: target.intent,
      trial: target.trial,
      said: target.said.slice(0, 300),
      heard,
      alexaIntent: alexaIntent.slice(0, 100),
      activated,
      at: new Date(this.options.now()).toISOString(),
    };
    this.#data.samples.push(sample);
    this.#reapprove();
    this.options.persist(this.data);
    const good =
      target.trial === '1m' || target.trial === '3m' ? isHit(sample) : sample.activated === null;
    const recorded = { sample, good };
    this.options.onRecord?.(recorded);
    return recorded;
  }

  /** Las frases con pruebas siguen a su evaluación; las demás conservan su aprobación. */
  #reapprove(): void {
    const at = new Date(this.options.now()).toISOString();
    const touched = new Set(this.#data.samples.map((s) => s.intent));
    const kept = this.#data.approved.filter((entry) => {
      const known = this.options.phrases[entry.intent].some((p) => same(p, entry.phrase));
      return !(known && touched.has(entry.intent));
    });
    const approved: CalibrationApproval[] = [...kept];
    for (const verdict of this.report()) {
      if (!touched.has(verdict.intent) || !verdict.approved) continue;
      const previous = this.#data.approved.find(
        (e) => e.intent === verdict.intent && same(e.phrase, verdict.phrase),
      );
      approved.push(previous ?? { intent: verdict.intent, phrase: verdict.phrase, approvedAt: at });
    }
    this.#data.approved = approved;
  }
}
