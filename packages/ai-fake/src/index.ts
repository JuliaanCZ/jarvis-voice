/**
 * IA simulada para la demostración y las pruebas (PR-6). No habla con ninguna red ni cuenta: solo
 * simula lo que importa a la cola de trabajos —la demora, el final, el fallo y la interrupción— y
 * actúa como espía del ejecutor. No guarda el contenido dictado, solo cuántos caracteres tenía.
 */
import type { ExecutionRequest, ExecutionResult, Executor, ProviderRef } from '@jarvis/core';

/**
 * Qué hace la siguiente ejecución:
 * - un resultado: termina con él tras la demora;
 * - `colgar`: no termina hasta `release()`; sirve para simular una desconexión a mitad de un envío;
 * - `lanzar`: falla con una excepción (el motor lo cuenta como `fallido`).
 */
export type FakeOutcome = ExecutionResult | 'colgar' | 'lanzar';

/** Lo que se sabe de una ejecución: nunca el texto. */
export interface FakeAiCall {
  /** 1, 2, 3… en orden de llegada al ejecutor. */
  n: number;
  jobId: string;
  idempotencyKey: string;
  provider: ProviderRef;
  attempt: number;
  contentChars: number;
}

export type FakeAiEvent =
  | { phase: 'inicio'; call: FakeAiCall; delayMs: number }
  | { phase: 'fin'; call: FakeAiCall; result: ExecutionResult | 'excepcion' };

export interface FakeAiOptions {
  /** Cuánto tarda cada ejecución. Por omisión, nada. */
  delayMs?: number;
  /** Cómo se espera: por omisión `setTimeout`; el simulador pone un reloj manual. */
  wait?(ms: number): Promise<void>;
  /** Los siguientes resultados, en orden; agotados, todas terminan en `hecho`. */
  script?: readonly FakeOutcome[];
  observe?(event: FakeAiEvent): void;
}

export class FakeAiExecutor implements Executor {
  readonly calls: FakeAiCall[] = [];
  #script: FakeOutcome[];
  #active = 0;
  #maxActive = 0;
  #hung: Array<(result: ExecutionResult) => void> = [];
  #waiting = 0;

  constructor(private readonly options: FakeAiOptions = {}) {
    this.#script = [...(options.script ?? [])];
  }

  /** Cuántas ejecuciones hay ahora mismo en curso (nunca debería pasar de una). */
  get active(): number {
    return this.#active;
  }

  get maxActive(): number {
    return this.#maxActive;
  }

  /** Cuántas esperan su demora o están colgadas: no avanzarán solas. */
  get blocked(): number {
    return this.#waiting + this.#hung.length;
  }

  /** Añade resultados para las próximas ejecuciones. */
  next(...outcomes: FakeOutcome[]): void {
    this.#script.push(...outcomes);
  }

  /** Cambia la demora de las ejecuciones que empiecen desde ahora. */
  setDelay(delayMs: number): void {
    this.options.delayMs = delayMs;
  }

  /** Termina las ejecuciones colgadas. Devuelve cuántas había. */
  release(result: ExecutionResult = 'hecho'): number {
    const hung = this.#hung;
    this.#hung = [];
    for (const resolve of hung) resolve(result);
    return hung.length;
  }

  async ejecutar(request: ExecutionRequest): Promise<ExecutionResult> {
    const call: FakeAiCall = {
      n: this.calls.length + 1,
      jobId: request.jobId,
      idempotencyKey: request.idempotencyKey,
      provider: request.provider,
      attempt: request.attempt,
      contentChars: [...request.content].length,
    };
    this.calls.push(call);
    this.#active += 1;
    this.#maxActive = Math.max(this.#maxActive, this.#active);
    const delayMs = this.options.delayMs ?? 0;
    this.options.observe?.({ phase: 'inicio', call, delayMs });
    try {
      const outcome = this.#script.shift() ?? 'hecho';
      if (delayMs > 0) {
        this.#waiting += 1;
        try {
          await (this.options.wait ?? sleep)(delayMs);
        } finally {
          this.#waiting -= 1;
        }
      }
      if (outcome === 'lanzar') throw new Error('fallo simulado de la IA');
      const result =
        outcome === 'colgar'
          ? await new Promise<ExecutionResult>((resolve) => this.#hung.push(resolve))
          : outcome;
      this.options.observe?.({ phase: 'fin', call, result });
      return result;
    } catch (error) {
      this.options.observe?.({ phase: 'fin', call, result: 'excepcion' });
      throw error;
    } finally {
      this.#active -= 1;
    }
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    // Sin `unref` una demora larga retendría el proceso al detenerlo.
    setTimeout(resolve, ms).unref();
  });

/**
 * Un reloj de esperas que avanza a mano: el simulador lo usa para que la demora de la IA simulada
 * dependa del tiempo simulado y no del real, y los guiones sean reproducibles.
 */
export class ManualDelays {
  #timers: Array<{ dueAt: number; resolve: () => void }> = [];

  constructor(private readonly now: () => number) {}

  get pending(): number {
    return this.#timers.length;
  }

  wait = (ms: number): Promise<void> =>
    new Promise((resolve) => this.#timers.push({ dueAt: this.now() + ms, resolve }));

  /** Termina las esperas ya vencidas. Devuelve cuántas. */
  fire(): number {
    const now = this.now();
    const due = this.#timers.filter((timer) => timer.dueAt <= now);
    this.#timers = this.#timers.filter((timer) => timer.dueAt > now);
    for (const timer of due) timer.resolve();
    return due.length;
  }

  /** Cuánto falta para la próxima espera, o `null` si no hay ninguna. */
  nextIn(): number | null {
    if (this.#timers.length === 0) return null;
    return Math.max(0, Math.min(...this.#timers.map((timer) => timer.dueAt)) - this.now());
  }
}
