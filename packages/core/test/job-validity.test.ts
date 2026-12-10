/**
 * Pérdida de validez y confirmación nueva (PR-6, bloque 4) con reloj controlado y un ejecutor
 * espía: SEC-CONF-01/03/07/08 y SEC-RET-05/06/08 con proveedor elegido. Tras cada corte local se
 * esperan cero llamadas hasta una lectura y una confirmación nuevas, y exactamente una después.
 */
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { FakeAiExecutor } from '../../ai-fake/src/index.js';
import { READBACK_LIMIT } from '../src/draft/draft.js';
import { replies } from '../src/draft/replies.js';
import { REAL_PROVIDERS, type ProviderOption } from '../src/provider/catalog.js';
import { harness, type Harness } from './harness.js';

const CLAUDE: ProviderOption = { ...REAL_PROVIDERS[0]!, profiles: ['personal'] };
const GEMINI: ProviderOption = { ...REAL_PROVIDERS[2]!, profiles: ['trabajo', 'personal'] };
const TEXT = ['organizar la mudanza', 'es el viernes'];

async function ready(text = TEXT) {
  const h = await harness();
  h.state.enabled = [CLAUDE, GEMINI];
  await h.dialogue(...text, 'con gemini');
  return h;
}

/** Las causas de desconexión local del plan (§5.4.1) y el vencimiento de la cola. */
const cuts: Array<[string, (h: Harness) => Promise<void>]> = [
  ['reinicio del proceso', (h) => h.restart()],
  ['suspensión del equipo', (h) => h.jump(31_000)],
  [
    'dos fallos de red en 60 s',
    async (h) => {
      await h.runtime.falloDeRed();
      h.clock.advance(1_000);
      await h.runtime.falloDeRed();
    },
  ],
  ['15 min en cola', (h) => h.wait(15 * 60_000 + 1_000)],
];

describe('SEC-RET-05 y 08 con proveedor: 0 envíos hasta leer y confirmar de nuevo, luego 1', () => {
  it.each(cuts)('%s', async (_name, cut) => {
    const h = await ready();
    await h.say('listo, procesa');
    const [before] = await h.jobs();
    expect(before).toMatchObject({
      status: 'en_cola',
      provider: { id: 'google', profile: 'trabajo' },
    });

    await cut(h);
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);
    expect((await h.jobs())[0]).toMatchObject({ status: 'requiere_confirmacion' });

    // Al abrir la sesión se avisa, sin leer el texto.
    const greeting = await h.open();
    expect(greeting).toContain('Gemini');
    expect(greeting).toContain('no se envió');
    expect(greeting).not.toContain('mudanza');
    expect(await h.dispatch()).toBe(0);

    // Retomarlo lee proveedor, perfil y el inicio, y pregunta; todavía no envía.
    expect(await h.say('continúa')).toBe(
      replies.confirmPending('Gemini', 'trabajo', '1. organizar la mudanza 2. es el viernes'),
    );
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);

    // Solo la confirmación posterior autoriza, sobre el mismo trabajo y la misma clave.
    const confirmed = await h.send({ texto: 'listo, procesa' });
    expect(confirmed.efectos).toMatchObject([{ tipo: 'trabajo_autorizado', reconfirmado: true }]);
    expect(await h.dispatch()).toBe(1);
    await h.say('listo, procesa');
    expect(await h.dispatch()).toBe(0);

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      jobId: before!.id,
      idempotencyKey: before!.idempotencyKey,
      provider: { id: 'google', profile: 'trabajo' },
    });
    expect(await h.jobs()).toHaveLength(1);
  });

  it.each(cuts)(
    '%s: dos cortes seguidos antes de confirmar siguen sin enviar nada',
    async (_n, cut) => {
      const h = await ready();
      await h.say('listo, procesa');
      await cut(h);
      await h.open();
      await h.say('continúa');
      await h.restart();
      expect(await h.dispatch()).toBe(0);
      // La lectura anterior era de otra época: «listo, procesa» vuelve a leer, no envía.
      await h.open();
      expect(await h.say('listo, procesa')).toContain('¿Lo envío?');
      expect(await h.dispatch()).toBe(0);
      await h.say('listo, procesa');
      expect(await h.dispatch()).toBe(1);
      expect(h.sent).toHaveLength(1);
    },
  );

  it('retomar lee solo el inicio de un texto largo', async () => {
    const tail = 'FINAL-QUE-NO-SE-LEE';
    const long = `${'palabra '.repeat(READBACK_LIMIT)}${tail}`;
    const h = await ready([long]);
    await h.say('listo, procesa');
    await h.restart();
    await h.open();
    const reading = await h.say('continúa');
    expect(reading).toContain('Gemini, cuenta «trabajo»');
    expect(reading).toContain('palabra palabra');
    expect(reading).not.toContain(tail);
    expect(reading).toContain('¿Lo envío?');
    expect(reading.length).toBeLessThan(READBACK_LIMIT + 200);
  });

  it('si el borrador cambió, se cancela el pedido viejo y el nuevo pide su propia autorización', async () => {
    const h = await ready();
    await h.say('listo, procesa');
    const [old] = await h.jobs();
    await h.restart();
    await h.say('continúa');
    expect(await h.say('y hacen falta cajas')).toBe(`${replies.pendingChanged} ${replies.noted}`);
    expect((await h.jobs()).map((j) => j.status)).toEqual(['cancelado']);
    expect(await h.dispatch()).toBe(0);

    expect(await h.say('listo, procesa')).toBe(replies.received('Gemini'));
    expect(await h.dispatch()).toBe(1);
    const jobs = await h.jobs();
    expect(jobs.map((j) => j.status)).toEqual(['cancelado', 'hecho']);
    expect(jobs[1]!.provider).toEqual(old!.provider);
    expect(jobs[1]!.idempotencyKey).not.toBe(old!.idempotencyKey);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.content).toContain('cajas');
  });

  it('cambiar de proveedor mientras espera confirmación cancela el pedido y no envía nada', async () => {
    const h = await ready();
    await h.say('listo, procesa');
    await h.restart();
    await h.say('continúa');
    await h.say('con claude');
    expect((await h.jobs()).map((j) => j.status)).toEqual(['cancelado']);
    expect(await h.dispatch()).toBe(0);
    await h.say('listo, procesa');
    await h.dispatch();
    expect(h.sent.map((r) => r.provider.id)).toEqual(['anthropic']);
  });
});

describe('un envío que pudo haber salido', () => {
  it('queda interrumpido y exige «reintenta» y una confirmación nueva', async () => {
    const h = await ready();
    await h.say('listo, procesa');
    const ai = new FakeAiExecutor({ script: ['colgar'] });
    const running = h.dispatchWith(ai);
    await new Promise((resolve) => setImmediate(resolve));
    expect(ai.calls).toHaveLength(1);

    await h.restart();
    expect((await h.statuses())[0]).toBe('interrumpido');
    expect(await h.open()).toContain('quedó interrumpido');
    // Confirmar no reenvía un intento que pudo haber salido.
    expect(await h.say('listo, procesa')).toBe(replies.notCompleted);
    expect(await h.dispatchWith(ai)).toBe(0);

    expect(await h.say('reintenta')).toContain('cuenta «trabajo»');
    expect(await h.dispatchWith(ai)).toBe(0);
    expect(await h.say('listo, procesa')).toBe(replies.received('Gemini'));
    expect(await h.dispatchWith(ai)).toBe(1);
    expect(ai.calls.map((c) => [c.attempt, c.provider.profile])).toEqual([
      [1, 'trabajo'],
      [2, 'trabajo'],
    ]);
    expect(new Set(ai.calls.map((c) => c.idempotencyKey)).size).toBe(2);

    // La respuesta del primer envío llega por fin y se descarta (SEC-RET-06).
    ai.release('fallido');
    await running;
    expect((await h.jobs()).map((j) => [j.attempt, j.status])).toEqual([
      [1, 'interrumpido'],
      [2, 'hecho'],
    ]);
  });

  it('SEC-RET-06: con el lease vencido el resultado se descarta aunque no haya reinicio', async () => {
    const h = await ready();
    await h.say('listo, procesa');
    const ai = new FakeAiExecutor({ script: ['colgar'] });
    const running = h.dispatchWith(ai);
    await new Promise((resolve) => setImmediate(resolve));
    expect((await h.statuses())[0]).toBe('ejecutando');
    // El tiempo máximo del trabajo (10 min) se cumple con el proceso encendido.
    await h.wait(10 * 60_000 + 1_000);
    expect((await h.statuses())[0]).toBe('interrumpido');
    ai.release('hecho');
    await running;
    expect((await h.statuses())[0]).toBe('interrumpido');
    expect((await h.audit()).filter((e) => e.event === 'resultado_tardio')).toHaveLength(1);
  });

  it('un resultado de una ejecución anterior no cierra el trabajo de una época nueva', async () => {
    const h = await ready();
    await h.say('listo, procesa');
    const ai = new FakeAiExecutor({ script: ['colgar'] });
    const running = h.dispatchWith(ai);
    await new Promise((resolve) => setImmediate(resolve));
    await h.jump(31_000);
    await h.open();
    await h.dialogue('reintenta', 'listo, procesa');
    // El intento nuevo está en cola; llega el resultado viejo, se descarta y no lo toca. El mismo
    // despacho sigue después con el intento nuevo, que sale una sola vez.
    ai.release('fallido');
    await running;
    expect((await h.jobs()).map((j) => [j.attempt, j.status])).toEqual([
      [1, 'interrumpido'],
      [2, 'hecho'],
    ]);
    expect(ai.calls.map((c) => c.attempt)).toEqual([1, 2]);
    expect(await h.dispatchWith(ai)).toBe(0);
    expect((await h.audit()).filter((e) => e.event === 'resultado_tardio')).toHaveLength(1);
  });
});

describe('SEC-CONF-01 con proveedor: un solo trabajo y un solo envío', () => {
  it('dos «listo, procesa» seguidos', async () => {
    const h = await ready();
    expect(await h.say('listo, procesa')).toBe(replies.received('Gemini'));
    expect(await h.say('listo, procesa')).toBe(replies.alreadyInProgress);
    await h.dispatch();
    await h.say('listo, procesa');
    await h.dispatch();
    expect(await h.jobs()).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
  });

  it('dos solicitudes concurrentes con distinto requestId', async () => {
    const h = await ready();
    const [a, b] = await Promise.all([
      h.turno(h.entry({ texto: 'listo, procesa' })),
      h.turno(h.entry({ texto: 'listo, procesa' })),
    ]);
    expect([a.respuesta, b.respuesta].sort()).toEqual(
      [replies.alreadyInProgress, replies.received('Gemini')].sort(),
    );
    expect(await h.jobs()).toHaveLength(1);
    expect(await Promise.all([h.dispatch(), h.dispatch()])).toEqual(expect.arrayContaining([1]));
    expect(h.sent).toHaveLength(1);
  });

  it('el mismo requestId repetido, también a la vez, no tiene efecto', async () => {
    const h = await ready();
    const entry = h.entry({ texto: 'listo, procesa', solicitud: randomUUID() });
    const first = await h.turno(entry);
    expect(first.respuesta).toBe(replies.received('Gemini'));
    const again = await h.turno(entry);
    expect(again.respuesta).toBe(replies.repeatedRequest);
    expect(again.efectos).toEqual([]);

    const h2 = await ready();
    const same = h2.entry({ texto: 'listo, procesa', solicitud: randomUUID() });
    const outcomes = await Promise.all([h2.turno(same), h2.turno(same), h2.turno(same)]);
    expect(outcomes.filter((o) => o.respuesta === replies.received('Gemini'))).toHaveLength(1);
    expect(await h2.jobs()).toHaveLength(1);
    await h2.dispatch();
    expect(h2.sent).toHaveLength(1);
  });
});

describe('SEC-CONF-03 con proveedor: si cambió después de la lectura, se vuelve a leer', () => {
  it('un fragmento nuevo, una corrección o un borrado obligan a preguntar otra vez', async () => {
    for (const change of ['y son tres cajas', 'borra lo último']) {
      const h = await ready();
      await h.say(change);
      expect(await h.jobs()).toEqual([]);
      expect(await h.say('listo, procesa')).toBe(replies.received('Gemini'));
      expect((await h.jobs())[0]!.draftVersion).toBe((await h.drafts())[0]!.version);
      expect(h.sent).toEqual([]);
    }
  });

  it('un cambio de proveedor tras la lectura invalida la lectura anterior', async () => {
    const h = await ready();
    await h.say('con claude');
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(replies.received('Claude'));
    await h.dispatch();
    expect(h.sent.map((r) => r.provider.id)).toEqual(['anthropic']);
  });

  it('una pregunta de hace más de 5 min ya no vale', async () => {
    const h = await ready();
    await h.wait(5 * 60_000 + 1_000);
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await h.jobs()).toEqual([]);
  });
});

describe('SEC-CONF-07 con proveedor: una entrada de más de 6 s no tiene efecto', () => {
  const late = (h: Harness, texto: string) => h.send({ texto, hora: h.clock.now() - 7_000 });

  it('«listo, procesa» tardío no autoriza', async () => {
    const h = await ready();
    const out = await late(h, 'listo, procesa');
    expect(out.respuesta).toBe(replies.late);
    expect(out.efectos).toEqual([]);
    expect(await h.jobs()).toEqual([]);
    expect(await h.dispatch()).toBe(0);
  });

  it('una elección de proveedor tardía no cambia nada', async () => {
    const h = await ready();
    const before = (await h.drafts())[0]!;
    expect((await late(h, 'con claude')).respuesta).toBe(replies.late);
    expect((await h.drafts())[0]).toEqual(before);
  });

  it('una confirmación tardía de un pedido pendiente no lo envía', async () => {
    const h = await ready();
    await h.say('listo, procesa');
    await h.restart();
    await h.say('continúa');
    expect((await late(h, 'listo, procesa')).respuesta).toBe(replies.late);
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);
  });
});

describe('SEC-CONF-08 con proveedor: «reintenta» solo desde un fallo y una sola vez', () => {
  it('suma un intento, conserva proveedor y perfil y no se acumula', async () => {
    const h = await ready();
    h.state.result = 'fallido';
    await h.say('listo, procesa');
    await h.dispatch();
    h.state.result = 'hecho';

    const first = await h.say('reintenta');
    expect(first).toBe(
      replies.retryReady('Gemini', 'trabajo', 2, '1. organizar la mudanza 2. es el viernes'),
    );
    await h.say('reintenta');
    expect(await h.dispatch()).toBe(0);
    await h.say('listo, procesa');
    expect(await h.dispatch()).toBe(1);
    expect(h.sent.map((r) => [r.attempt, r.provider.profile])).toEqual([
      [1, 'trabajo'],
      [2, 'trabajo'],
    ]);
    // Ya terminó: no se reintenta.
    expect(await h.say('reintenta')).toBe(replies.retryDone);
    expect(await h.dispatch()).toBe(0);
  });

  it('no reintenta un pedido en cola ni uno en curso', async () => {
    const h = await ready();
    await h.say('listo, procesa');
    expect(await h.say('reintenta')).toBe(replies.retryRunning);
    const ai = new FakeAiExecutor({ script: ['colgar'] });
    const running = h.dispatchWith(ai);
    await new Promise((resolve) => setImmediate(resolve));
    expect(await h.say('reintenta')).toBe(replies.retryRunning);
    ai.release();
    await running;
    expect(ai.calls).toHaveLength(1);
  });
});
