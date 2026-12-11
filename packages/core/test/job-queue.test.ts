/**
 * Cola serial y estado por voz (PR-6, bloque 3): un trabajo activo por cola local, una ejecución por
 * intento autorizado, un resultado tardío o de un lease viejo se descarta, y «¿cómo va mi pedido?»
 * solo lee el estado del pedido de quien pregunta.
 */
import { describe, expect, it } from 'vitest';

import { FakeAiExecutor } from '../../ai-fake/src/index.js';
import { replies } from '../src/draft/replies.js';
import { harness, PROVIDER_NAME, type Harness } from './harness.js';

const STATUS = '¿Cómo va mi pedido?';
const AT = '10:00';

/** Un pedido autorizado a la IA simulada, todavía sin despachar. */
async function authorized(h: Harness, text = 'organizar la mudanza', user = 'persona-demo') {
  const say = async (texto: string) => (await h.send({ texto, usuario: user })).respuesta;
  await say(text);
  await say('con ia simulada');
  return say('listo, procesa');
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('«¿cómo va mi pedido?»', () => {
  it('sin pedidos lo dice', async () => {
    const h = await harness();
    expect(await h.say(STATUS)).toBe(replies.noOrder);
  });

  it('reconoce las variantes de la frase', async () => {
    const h = await harness();
    for (const phrase of [
      'cómo va mi pedido',
      'Cómo va el pedido',
      '¿Cómo va mi pedido de IA?',
      'estado de mi pedido',
    ]) {
      expect(await h.say(phrase)).toBe(replies.noOrder);
    }
    // Dentro de un dictado más largo no es una orden.
    expect(await h.say('anota cómo va mi pedido de pan')).toBe(replies.noted);
  });

  it('un pedido en cola, en curso y terminado', async () => {
    const h = await harness();
    await authorized(h);
    expect(await h.say(STATUS)).toBe(replies.orderQueued(PROVIDER_NAME, AT));

    const ai = new FakeAiExecutor({ script: ['colgar'] });
    const running = h.dispatchWith(ai);
    await flush();
    expect(await h.say(STATUS)).toBe(replies.orderRunning(PROVIDER_NAME, AT));
    ai.release('hecho');
    await running;
    expect(await h.say(STATUS)).toBe(replies.orderDone(PROVIDER_NAME, AT));
  });

  it('fallo, cupo agotado, interrupción, espera de confirmación y cancelación', async () => {
    const h = await harness();
    await authorized(h);
    h.state.result = 'fallido';
    await h.dispatch();
    expect(await h.say(STATUS)).toBe(replies.orderFailed(PROVIDER_NAME, AT));

    await h.say('reintenta');
    await h.say('listo, procesa');
    h.state.result = 'cupo_agotado';
    await h.dispatch();
    expect(await h.say(STATUS)).toBe(replies.orderQuota(PROVIDER_NAME, AT));

    // Una desconexión con el envío en curso lo deja interrumpido.
    await h.say('reintenta');
    await h.say('listo, procesa');
    const ai = new FakeAiExecutor({ script: ['colgar'] });
    const running = h.dispatchWith(ai);
    await flush();
    await h.jump(31_000);
    expect(await h.say(STATUS)).toBe(replies.interruptedNotice(PROVIDER_NAME, AT));
    ai.release();
    await running;

    // Un pedido en cola que cambia de época espera confirmación.
    await h.say('reintenta');
    await h.say('listo, procesa');
    await h.restart();
    expect(await h.say(STATUS)).toBe(replies.orderWaiting(PROVIDER_NAME, AT));
    await h.say('descarta el borrador');
    const [job] = (await h.jobs()).slice(-1);
    await h.store.transaction((tx) => tx.updateJob({ ...job!, status: 'cancelado' }));
    expect(await h.say(STATUS)).toBe(replies.orderCancelled(PROVIDER_NAME, AT));
  });

  it('cada persona ve solo su pedido', async () => {
    const h = await harness();
    await authorized(h, 'organizar la mudanza', 'persona-a');
    const other = (await h.send({ texto: STATUS, usuario: 'persona-b' })).respuesta;
    expect(other).toBe(replies.noOrder);
    expect((await h.send({ texto: STATUS, usuario: 'persona-a' })).respuesta).toBe(
      replies.orderQueued(PROVIDER_NAME, AT),
    );
  });

  it('solo lee: no cambia trabajos ni envía nada, y se atiende aunque llegue tarde', async () => {
    const h = await harness();
    await authorized(h);
    const before = await h.jobs();
    const late = await h.send({ texto: STATUS, hora: h.clock.now() - 7_000 });
    expect(late.respuesta).toBe(replies.orderQueued(PROVIDER_NAME, AT));
    expect(late.respuesta).not.toBe(replies.late);
    expect(late.efectos).toEqual([]);
    expect(await h.jobs()).toEqual(before);
    expect(h.sent).toEqual([]);
    expect(await h.dispatch()).toBe(1);
  });

  it('no revela el texto dictado', async () => {
    const h = await harness();
    await authorized(h, 'cuenta secreta 12345');
    expect(await h.say(STATUS)).not.toContain('12345');
  });
});

describe('cola serial', () => {
  async function two(h: Harness) {
    await authorized(h, 'primer pedido', 'persona-a');
    await authorized(h, 'segundo pedido', 'persona-b');
  }

  it('solo hay un trabajo activo en la cola local, aunque haya dos despachos a la vez', async () => {
    const h = await harness();
    await two(h);
    const ai = new FakeAiExecutor({ script: ['colgar', 'colgar'] });
    const first = h.dispatchWith(ai);
    const second = h.dispatchWith(ai);
    await flush();
    expect(ai.calls).toHaveLength(1);
    expect(ai.maxActive).toBe(1);
    expect((await h.jobs()).map((j) => j.status)).toEqual(['ejecutando', 'en_cola']);

    ai.release('hecho');
    await flush();
    // Termina el primero y el siguiente empieza; nunca dos a la vez.
    expect(ai.calls).toHaveLength(2);
    ai.release('hecho');
    await Promise.all([first, second]);
    expect(ai.maxActive).toBe(1);
    expect((await h.jobs()).map((j) => j.status)).toEqual(['hecho', 'hecho']);
    expect(ai.calls.map((c) => c.jobId)).toEqual((await h.jobs()).map((j) => j.id));
  });

  it('cada intento autorizado sale una sola vez, también con despachos repetidos', async () => {
    const h = await harness();
    await authorized(h);
    const ai = new FakeAiExecutor();
    const runs = await Promise.all([h.dispatchWith(ai), h.dispatchWith(ai), h.dispatchWith(ai)]);
    expect(runs.reduce((a, b) => a + b, 0)).toBe(1);
    expect(ai.calls).toHaveLength(1);
    expect(await h.dispatchWith(ai)).toBe(0);
    expect(ai.calls).toHaveLength(1);
  });

  it('un resultado que llega después de una interrupción se descarta y queda anotado', async () => {
    const h = await harness();
    await authorized(h);
    const ai = new FakeAiExecutor({ script: ['colgar'] });
    const running = h.dispatchWith(ai);
    await flush();
    await h.jump(31_000);
    expect((await h.statuses())[0]).toBe('interrumpido');
    ai.release('hecho');
    await running;
    expect((await h.statuses())[0]).toBe('interrumpido');
    expect((await h.audit()).filter((e) => e.event === 'resultado_tardio')).toHaveLength(1);
  });

  it('un resultado de un lease viejo no pisa al intento nuevo', async () => {
    const h = await harness();
    await authorized(h);
    // El primer envío queda colgado; el intento 2 termina bien mientras tanto.
    const ai = new FakeAiExecutor({ script: ['colgar', 'hecho'] });
    const old = h.dispatchWith(ai);
    await flush();
    await h.jump(31_000);
    await h.open();
    await h.say('reintenta');
    await h.say('listo, procesa');
    await h.dispatchWith(ai);
    expect((await h.jobs()).map((j) => [j.attempt, j.status])).toEqual([
      [1, 'interrumpido'],
      [2, 'hecho'],
    ]);
    // Llega el resultado tardío del intento 1: se ignora y se anota.
    ai.release('fallido');
    await old;
    expect((await h.jobs()).map((j) => [j.attempt, j.status])).toEqual([
      [1, 'interrumpido'],
      [2, 'hecho'],
    ]);
    expect((await h.audit()).filter((e) => e.event === 'resultado_tardio')).toHaveLength(1);
    expect(ai.calls.map((c) => c.attempt)).toEqual([1, 2]);
    expect(new Set(ai.calls.map((c) => c.idempotencyKey)).size).toBe(2);
  });

  it('una excepción del ejecutor deja el pedido como fallido sin perder la cola', async () => {
    const h = await harness();
    await two(h);
    const ai = new FakeAiExecutor({ script: ['lanzar'] });
    expect(await h.dispatchWith(ai)).toBe(2);
    expect(await h.statuses()).toEqual(['fallido', 'hecho']);
  });
});
