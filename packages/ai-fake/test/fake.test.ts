import type { ExecutionRequest } from '@jarvis/core';
import { describe, expect, it } from 'vitest';

import { FakeAiExecutor, ManualDelays, type FakeAiEvent } from '../src/index.js';

const request = (n = 1, content = 'organizar la mudanza'): ExecutionRequest => ({
  jobId: `t-${n}`,
  idempotencyKey: `clave-${n}`,
  provider: { id: 'fake', profile: 'demo' },
  attempt: 1,
  content,
});

/** Deja correr las promesas pendientes sin avanzar ningún reloj. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('la IA simulada', () => {
  it('termina en «hecho» por omisión y guarda solo lo que llegó, sin el texto', async () => {
    const ai = new FakeAiExecutor();
    expect(await ai.ejecutar(request(1, 'ñandú'))).toBe('hecho');
    expect(ai.calls).toEqual([
      {
        n: 1,
        jobId: 't-1',
        idempotencyKey: 'clave-1',
        provider: { id: 'fake', profile: 'demo' },
        attempt: 1,
        contentChars: 5,
      },
    ]);
    expect(JSON.stringify(ai.calls)).not.toContain('ñandú');
    expect(ai.active).toBe(0);
    expect(ai.maxActive).toBe(1);
  });

  it('sigue el guion en orden: fallo, cupo agotado, excepción y luego «hecho»', async () => {
    const ai = new FakeAiExecutor({ script: ['fallido'] });
    ai.next('cupo_agotado', 'lanzar');
    expect(await ai.ejecutar(request(1))).toBe('fallido');
    expect(await ai.ejecutar(request(2))).toBe('cupo_agotado');
    await expect(ai.ejecutar(request(3))).rejects.toThrow('fallo simulado');
    expect(await ai.ejecutar(request(4))).toBe('hecho');
    expect(ai.calls.map((c) => c.n)).toEqual([1, 2, 3, 4]);
    expect(ai.active).toBe(0);
  });

  it('simula la demora con el reloj que se le dé', async () => {
    const delays = new ManualDelays(() => now);
    let now = 1_000;
    const ai = new FakeAiExecutor({ delayMs: 20_000, wait: delays.wait });
    let result: string | undefined;
    const run = ai.ejecutar(request()).then((r) => (result = r));
    await flush();
    expect(ai.active).toBe(1);
    expect(ai.blocked).toBe(1);
    expect(delays.pending).toBe(1);
    expect(delays.nextIn()).toBe(20_000);

    now += 19_999;
    expect(delays.fire()).toBe(0);
    await flush();
    expect(result).toBeUndefined();
    expect(delays.nextIn()).toBe(1);

    now += 1;
    expect(delays.fire()).toBe(1);
    await run;
    expect(result).toBe('hecho');
    expect(ai.blocked).toBe(0);
    expect(delays.nextIn()).toBeNull();
  });

  it('usa el temporizador real si no se le da otro reloj, y la demora se puede cambiar', async () => {
    const ai = new FakeAiExecutor({ delayMs: 1 });
    expect(await ai.ejecutar(request())).toBe('hecho');
    ai.setDelay(0);
    expect(await ai.ejecutar(request(2))).toBe('hecho');
  });

  it('una ejecución colgada no termina hasta liberarla, y entonces entrega su resultado', async () => {
    const ai = new FakeAiExecutor({ script: ['colgar'] });
    let result: string | undefined;
    const run = ai.ejecutar(request()).then((r) => (result = r));
    await flush();
    expect(ai.blocked).toBe(1);
    expect(result).toBeUndefined();
    expect(ai.release('fallido')).toBe(1);
    await run;
    expect(result).toBe('fallido');
    expect(ai.release()).toBe(0);
    expect(ai.blocked).toBe(0);
  });

  it('avisa del inicio y del fin sin incluir el texto', async () => {
    const events: FakeAiEvent[] = [];
    const ai = new FakeAiExecutor({
      delayMs: 0,
      script: ['hecho', 'lanzar'],
      observe: (event) => events.push(event),
    });
    await ai.ejecutar(request(1));
    await expect(ai.ejecutar(request(2))).rejects.toThrow();
    expect(events.map((e) => [e.phase, e.call.n, 'result' in e ? e.result : null])).toEqual([
      ['inicio', 1, null],
      ['fin', 1, 'hecho'],
      ['inicio', 2, null],
      ['fin', 2, 'excepcion'],
    ]);
    expect(JSON.stringify(events)).not.toContain('mudanza');
  });

  it('cuenta las ejecuciones simultáneas para comprobar la cola serial', async () => {
    const ai = new FakeAiExecutor({ script: ['colgar', 'colgar'] });
    const first = ai.ejecutar(request(1));
    const second = ai.ejecutar(request(2));
    await flush();
    expect(ai.active).toBe(2);
    expect(ai.maxActive).toBe(2);
    ai.release();
    await Promise.all([first, second]);
    expect(ai.active).toBe(0);
  });
});
