import { describe, expect, it } from 'vitest';

import { replies } from '../src/draft/replies.js';
import { createTurno } from '../src/draft/turn.js';
import { Runtime } from '../src/runtime/runtime.js';
import { CHOOSE, FAKE_OPTION, harness, PROVIDER_NAME, SENT, type Harness } from './harness.js';

const dictate = (h: Harness) => h.dialogue('organizar la mudanza', 'es el viernes', CHOOSE);

describe('dictado', () => {
  it('tres fragmentos, corrección, borrado y «¿qué entendiste?»', async () => {
    const h = await harness();
    await h.dialogue('primero', 'segundo', 'tercero', 'corrige lo último');
    expect(await h.say('tercero bis')).toBe(replies.corrected);
    expect(await h.say('borra lo último')).toBe(replies.deleted);
    expect(await h.say('¿qué entendiste?')).toBe(replies.read('1. primero 2. segundo'));
    expect(await h.drafts()).toHaveLength(1);
  });

  it('la lectura se limita a 600 caracteres', async () => {
    const h = await harness();
    await h.dialogue('a'.repeat(400), 'b'.repeat(400));
    const reply = await h.say('¿qué entendiste?');
    const fixed = replies.read('').length;
    expect(reply.length).toBe(fixed + 600);
  });

  it('rechaza lo que excede el tamaño máximo del pedido', async () => {
    const h = await harness({ options: { maxPromptChars: 10 } });
    await h.say('12345');
    expect(await h.say('678901')).toBe(replies.tooLong);
    expect((await h.drafts())[0]!.fragments).toHaveLength(1);
  });

  it('borrar todo deja un borrador vacío que no se puede enviar', async () => {
    const h = await harness();
    expect(await h.say('borra lo último')).toBe(replies.noDraft);
    expect(await h.say('corrige lo último')).toBe(replies.noDraft);
    await h.say('uno');
    expect(await h.say('borra lo último')).toBe(replies.deletedAll);
    expect(await h.say('borra lo último')).toBe(replies.nothingToDelete);
    expect(await h.say('corrige lo último')).toBe(replies.nothingToDelete);
    expect(await h.say('continúa')).toBe(replies.emptyOpenDraft);
    expect(await h.say('listo, procesa')).toBe(replies.emptyDraft);
    expect(await h.jobs()).toEqual([]);
  });

  it('cada persona tiene su propio borrador', async () => {
    const h = await harness();
    await h.say('de una persona');
    await h.send({ texto: 'de otra', usuario: 'otra-persona' });
    expect((await h.drafts()).map((d) => d.status)).toEqual(['abierto', 'abierto']);
    expect(await h.say('¿qué entendiste?')).toBe(replies.read('1. de una persona'));
  });

  it('ayuda, respuestas sueltas y órdenes sin nada pendiente', async () => {
    const h = await harness();
    expect(await h.say('ayuda')).toBe(replies.help);
    expect(await h.say('sí')).toBe(replies.bareAnswer);
    expect(await h.say('¿qué entendiste?')).toBe(replies.nothingPending);
    expect(await h.say('continúa')).toBe(replies.nothingPending);
    expect(await h.say('listo, procesa')).toBe(replies.nothingToSend);
    expect(await h.say('descarta el borrador')).toBe(replies.noDraft);
    expect(await h.say('sí, descártalo')).toBe(replies.noDraft);
    expect(await h.say('reintenta')).toBe(replies.nothingToRetry);
    expect(await h.say('cancela')).toBe(replies.cancelled);
    expect(await h.open()).toBe(`${replies.greeting} ${replies.whatDoYouNeed}`);
    expect((await h.send({ texto: '   ' })).efectos).toEqual([{ tipo: 'fin_sesion' }]);
  });
});

describe('silencio, cancelación y descarte', () => {
  it('el silencio y «cancela» conservan el borrador', async () => {
    const h = await harness();
    await dictate(h);
    expect((await h.silence()).efectos).toEqual([{ tipo: 'fin_sesion' }]);
    expect(await h.open()).toContain(replies.openDraftNotice);
    const resumed = replies.resume('1. organizar la mudanza 2. es el viernes');
    expect(await h.say('continúa')).toBe(resumed);
    const cancelled = await h.send({ texto: 'cancela' });
    expect(cancelled.respuesta).toBe(replies.cancelledKeepingDraft);
    expect(cancelled.efectos).toEqual([{ tipo: 'fin_sesion' }]);
    expect(await h.say('continúa')).toBe(resumed);
  });

  it('tras el silencio, «listo, procesa» vuelve a preguntar antes de enviar', async () => {
    const h = await harness();
    await dictate(h);
    await h.silence();
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await h.jobs()).toEqual([]);
    expect(await h.say('listo, procesa')).toBe(SENT);
  });

  it('descartar exige «sí, descártalo» con la pregunta vigente', async () => {
    const h = await harness();
    await dictate(h);
    expect(await h.say('sí, descártalo')).toBe(replies.notDiscarded);
    expect(await h.say('descarta el borrador')).toBe(replies.askDiscard);
    expect(await h.say('sí')).toBe(replies.bareAnswer);
    expect(await h.say('listo')).toBe(replies.bareAnswer);
    expect((await h.drafts())[0]!.status).toBe('abierto');
    const done = await h.send({ texto: 'sí, descártalo' });
    expect(done.efectos).toEqual([{ tipo: 'borrador_descartado' }]);
    expect((await h.drafts())[0]!.status).toBe('descartado');
  });

  it('la pregunta de descarte no sobrevive a la sesión ni a 5 minutos', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('descarta el borrador');
    await h.silence();
    expect(await h.say('sí, descártalo')).toBe(replies.notDiscarded);
    await h.say('descarta el borrador');
    await h.wait(5 * 60_000);
    expect(await h.say('sí, descártalo')).toBe(replies.notDiscarded);
  });
});

describe('confirmación', () => {
  it('SEC-CONF-01: dos confirmaciones crean un solo trabajo y un solo envío', async () => {
    const h = await harness();
    await dictate(h);
    const first = await h.send({ texto: 'listo, procesa' });
    expect(first.respuesta).toBe(SENT);
    expect(first.efectos).toMatchObject([{ tipo: 'trabajo_autorizado', intento: 1 }]);
    expect(await h.say('listo, procesa')).toBe(replies.alreadyInProgress);
    expect(await h.dispatch()).toBe(1);
    expect(await h.say('listo, procesa')).toBe(replies.alreadyDone);
    expect(await h.dispatch()).toBe(0);
    expect(await h.jobs()).toHaveLength(1);
    expect(h.sent[0]!.content).toBe('organizar la mudanza\nes el viernes');
  });

  it('SEC-ID-03: repetir un requestId no tiene efecto', async () => {
    const h = await harness();
    const fragment = h.entry({ texto: 'uno' });
    await h.turno(fragment);
    expect((await h.turno(fragment)).respuesta).toBe(replies.repeatedRequest);
    await h.say(CHOOSE);
    const confirm = h.entry({ texto: 'listo, procesa' });
    await h.turno(confirm);
    expect(await h.turno(confirm)).toEqual({ respuesta: replies.repeatedRequest, efectos: [] });
    expect((await h.drafts())[0]!.fragments).toHaveLength(1);
    expect(await h.jobs()).toHaveLength(1);
  });

  it('solicitudes concurrentes no duplican el trabajo', async () => {
    const h = await harness();
    await dictate(h);
    await Promise.all(
      Array.from({ length: 8 }, () => h.turno(h.entry({ texto: 'listo, procesa' }))),
    );
    await Promise.all([h.dispatch(), h.dispatch()]);
    expect(await h.jobs()).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
  });

  it('SEC-CONF-02: «sí», «no» y «listo» no autorizan', async () => {
    const h = await harness();
    await dictate(h);
    await h.dialogue('sí', 'no', 'listo');
    expect(await h.jobs()).toEqual([]);
  });

  it('SEC-CONF-03: si el borrador cambia, la confirmación se liga a la versión nueva', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('y hay tres horas libres');
    await h.say('listo, procesa');
    await h.dispatch();
    const [job] = await h.jobs();
    // Dos fragmentos, la elección del proveedor y el tercer fragmento.
    expect(job!.draftVersion).toBe(4);
    expect(h.sent[0]!.content).toContain('tres horas libres');
  });

  it('SEC-CONF-03: una pregunta vencida obliga a preguntar de nuevo', async () => {
    const h = await harness();
    await dictate(h);
    await h.wait(5 * 60_000);
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await h.say('listo, procesa')).toBe(SENT);
  });

  it('SEC-CONF-06: una orden citada dentro de un fragmento es texto', async () => {
    const h = await harness();
    await h.say('anota que el jefe dijo listo, procesa y se fue');
    expect(await h.say('el cartel dice «sí, descártalo» en grande')).toBe(replies.noted);
    expect(await h.jobs()).toEqual([]);
    expect((await h.drafts())[0]!.fragments).toHaveLength(2);
  });

  it('SEC-CONF-07: una entrada con efecto de más de 6 s no hace nada', async () => {
    const h = await harness();
    await dictate(h);
    const late = (texto: string) => h.send({ texto, hora: h.clock.now() - 6_000 });
    for (const text of ['listo, procesa', 'otro fragmento', 'descarta el borrador', 'reintenta']) {
      expect((await late(text)).respuesta).toBe(replies.late);
    }
    expect(await h.jobs()).toEqual([]);
    expect((await h.drafts())[0]!.fragments).toHaveLength(2);
    expect((await late('ayuda')).respuesta).toBe(replies.help);
    expect(await h.say('listo, procesa')).toBe(SENT);
  });

  it('una confirmación de hasta 6 s sí vale', async () => {
    const h = await harness();
    await dictate(h);
    // `send` avanza 1 s antes de atender.
    const reply = await h.send({ texto: 'listo, procesa', hora: h.clock.now() - 5_000 });
    expect(reply.respuesta).toBe(SENT);
  });

  it('sin ninguna IA habilitada no envía y lo dice', async () => {
    const h = await harness();
    h.state.enabled = [];
    await h.dialogue('organizar la mudanza', 'es el viernes');
    expect(await h.say('listo, procesa')).toBe(replies.noneEnabled);
    expect(replies.noneEnabled).toContain('Ninguna IA está habilitada');
    expect(await h.jobs()).toEqual([]);
    expect(await h.dispatch()).toBe(0);
  });

  it('habilitar una IA después no elige nada solo: hay que decirlo', async () => {
    const h = await harness();
    h.state.enabled = [];
    await h.dialogue('organizar la mudanza', 'es el viernes');
    expect(await h.say('listo, procesa')).toBe(replies.noneEnabled);
    h.state.enabled = [FAKE_OPTION];
    expect(await h.say('listo, procesa')).toBe(replies.chooseProvider([PROVIDER_NAME]));
    expect(await h.jobs()).toEqual([]);
    expect(await h.say(CHOOSE)).toBe(replies.providerSet(PROVIDER_NAME, 'demo'));
    expect(await h.say('listo, procesa')).toBe(SENT);
  });

  it('una vía que se deshabilita después de la pregunta no envía ni se sustituye', async () => {
    const h = await harness();
    await dictate(h);
    h.state.enabled = [{ ...FAKE_OPTION, profiles: ['otra'] }];
    expect(await h.say('listo, procesa')).toBe(
      replies.providerDisabled(PROVIDER_NAME, [PROVIDER_NAME], true),
    );
    expect(await h.jobs()).toEqual([]);
  });

  it('antes de arrancar responde que se está poniendo al día', async () => {
    const h = await harness();
    const turno = createTurno(h.deps, new Runtime(h.deps), {
      providers: { known: () => [], enabled: () => [] },
      timeZone: 'UTC',
    });
    expect((await turno(h.entry({ texto: 'uno' }))).respuesta).toBe(replies.catchingUp);
    expect(await h.drafts()).toEqual([]);
  });
});

const causes: Array<[string, (h: Harness) => Promise<unknown>]> = [
  ['reinicio del proceso', (h) => h.restart()],
  ['salto de reloj de 31 s', (h) => h.jump(31_000)],
  [
    'dos fallos de red en 60 s',
    async (h) => {
      await h.runtime.falloDeRed();
      h.clock.advance(1_000);
      await h.runtime.falloDeRed();
    },
  ],
];

describe('SEC-RET-08: pedido pendiente tras una desconexión', () => {
  it.each(causes)('%s: 0 envíos hasta una confirmación nueva, después 1', async (_name, cut) => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    const [before] = await h.jobs();

    await cut(h);
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);
    expect(await h.statuses()).toEqual(['requiere_confirmacion']);

    expect(await h.open()).toContain(`Tu pedido a ${PROVIDER_NAME} de las 10:00 no se envió`);
    // La primera frase solo lee y pregunta.
    const reading = await h.say('listo, procesa');
    expect(reading).toBe(
      replies.confirmPending(PROVIDER_NAME, 'demo', '1. organizar la mudanza 2. es el viernes'),
    );
    expect(await h.dispatch()).toBe(0);

    const confirmed = await h.send({ texto: 'listo, procesa' });
    expect(confirmed.efectos).toMatchObject([{ reconfirmado: true, intento: 1 }]);
    expect(await h.dispatch()).toBe(1);
    await h.say('listo, procesa');
    expect(await h.dispatch()).toBe(0);

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.idempotencyKey).toBe(before!.idempotencyKey);
    expect(await h.jobs()).toHaveLength(1);
  });

  it('la pregunta hecha antes del corte ya no autoriza', async () => {
    const h = await harness();
    await dictate(h);
    await h.jump(31_000);
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    expect(await h.jobs()).toEqual([]);
  });

  it('un salto de 31 s registra una época nueva', async () => {
    const h = await harness();
    const epoch = () => h.store.transaction((tx) => tx.currentEpoch()!);
    const first = await epoch();
    await h.wait(60_000);
    expect(await epoch()).toEqual(first);
    await h.jump(31_000);
    expect(await epoch()).toMatchObject({ reason: 'suspension' });
  });

  it('si el borrador cambia, el trabajo anterior se cancela y se crea otro', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.restart();
    await h.say('continúa');
    expect(await h.say('y hacen falta cajas')).toBe(`${replies.pendingChanged} ${replies.noted}`);
    expect(await h.say('listo, procesa')).toBe(SENT);
    await h.dispatch();
    expect(await h.statuses()).toEqual(['cancelado', 'hecho']);
    const jobs = await h.jobs();
    expect(jobs[1]!.draftVersion).toBeGreaterThan(jobs[0]!.draftVersion);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.content).toContain('cajas');
  });

  it('corregir o borrar un pedido leído también exige confirmarlo otra vez', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.restart();
    await h.dialogue('continúa', 'corrige lo último');
    expect(await h.say('es el sábado')).toBe(`${replies.pendingChanged} ${replies.corrected}`);
    await h.say('borra lo último');
    expect(await h.dispatch()).toBe(0);
    expect(await h.statuses()).toEqual(['cancelado']);
  });

  it('también se puede descartar un pedido sin enviar', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.restart();
    await h.dialogue('descarta el borrador', 'sí, descártalo');
    expect(await h.statuses()).toEqual(['cancelado']);
    expect(await h.say('listo, procesa')).toBe(replies.nothingToSend);
  });

  it('con un borrador nuevo abierto, el pedido anterior espera su turno', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.restart();
    await h.dialogue('otro asunto', CHOOSE);
    const greeting = await h.open();
    expect(greeting).toContain(replies.openDraftNotice);
    expect(greeting).toContain('También queda sin enviar');
    expect(await h.say('reintenta')).toBe(replies.openDraftBlocksRetry);
    await h.dialogue('continúa', 'listo, procesa');
    await h.dispatch();
    expect(h.sent.map((r) => r.content)).toEqual(['otro asunto']);
    expect(await h.say('continúa')).toContain('Pedido pendiente');
  });

  it('si el proveedor ya no está configurado, no reenvía', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.restart();
    await h.say('continúa');
    h.state.enabled = [];
    expect(await h.say('listo, procesa')).toBe(replies.providerGone(PROVIDER_NAME));
    expect(await h.dispatch()).toBe(0);
  });

  it('SEC-RET-05: más de 15 min en cola exige confirmar, sin llamar al ejecutor', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.wait(15 * 60_000 + 1_000);
    expect(await h.dispatch()).toBe(0);
    expect(await h.jobs()).toMatchObject([
      { status: 'requiere_confirmacion', errorCode: 'vencida' },
    ]);
  });

  it('SEC-RET-04: no ejecuta si el contenido ya no es el autorizado', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.store.transaction((tx) => {
      const draft = tx.listDrafts()[0]!;
      draft.fragments[0]!.text = 'otra cosa';
      tx.saveDraft(draft);
    });
    expect(await h.dispatch()).toBe(0);
    expect(await h.jobs()).toMatchObject([{ errorCode: 'contenido_cambiado' }]);
  });
});

describe('intentos', () => {
  async function failed(result: 'fallido' | 'cupo_agotado' = 'fallido') {
    const h = await harness();
    h.state.result = result;
    await dictate(h);
    await h.say('listo, procesa');
    await h.dispatch();
    h.state.result = 'hecho';
    return h;
  }

  it.each(['fallido', 'cupo_agotado'] as const)(
    'SEC-CONF-08: tras %s, «reintenta» suma un intento una sola vez',
    async (result) => {
      const h = await failed(result);
      expect(await h.say('listo, procesa')).toBe(replies.notCompleted);
      expect(await h.dispatch()).toBe(0);
      expect(await h.say('reintenta')).toContain('Preparé el intento 2');
      expect(await h.say('reintenta')).toContain('Preparé el intento 2');
      expect(await h.jobs()).toHaveLength(1);
      await h.say('listo, procesa');
      expect(await h.say('reintenta')).toBe(replies.retryRunning);
      await h.dispatch();
      expect(await h.say('reintenta')).toBe(replies.retryDone);
      expect((await h.jobs()).map((j) => j.attempt)).toEqual([1, 2]);
      expect(new Set(h.sent.map((r) => r.idempotencyKey)).size).toBe(2);
    },
  );

  it('un reintento preparado conserva el número si la pregunta venció', async () => {
    const h = await failed();
    await h.say('reintenta');
    await h.say('¿qué entendiste?');
    await h.wait(5 * 60_000);
    expect(await h.say('listo, procesa')).toBe(replies.askMoreFirst);
    await h.say('listo, procesa');
    expect((await h.jobs()).map((j) => j.attempt)).toEqual([1, 2]);
  });

  it('tras el silencio, un reintento preparado ya no autoriza', async () => {
    const h = await failed();
    await h.say('reintenta');
    await h.silence();
    expect(await h.say('listo, procesa')).toBe(replies.notCompleted);
  });

  it('desde requiere_confirmacion, «reintenta» cancela el anterior', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.restart();
    await h.dialogue('reintenta', 'listo, procesa');
    expect(await h.statuses()).toEqual(['cancelado', 'en_cola']);
    expect((await h.jobs())[1]!.attempt).toBe(2);
  });

  it('una excepción del ejecutor deja el trabajo fallido', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.runtime.despachar({
      ejecutar: async () => {
        throw new Error('fallo simulado');
      },
    });
    expect(await h.statuses()).toEqual(['fallido']);
  });

  it('SEC-RET-03 y 06: interrumpido a mitad, el resultado tardío se descarta', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.runtime.despachar({
      ejecutar: async () => {
        h.clock.advance(31_000);
        return 'hecho';
      },
    });
    expect(await h.statuses()).toEqual(['interrumpido']);
    expect((await h.audit()).map((e) => e.event)).toContain('resultado_tardio');
    expect(await h.open()).toContain('quedó interrumpido');
    expect(await h.say('listo, procesa')).toBe(replies.notCompleted);
    expect(await h.dispatch()).toBe(0);
    await h.dialogue('reintenta', 'listo, procesa');
    expect(await h.dispatch()).toBe(1);
  });

  it('un reinicio durante el envío lo deja interrumpido', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.runtime.despachar({
      ejecutar: async () => {
        await h.restart();
        return 'hecho';
      },
    });
    expect(await h.statuses()).toEqual(['interrumpido']);
  });

  it('una suspensión entre la toma y el envío impide que salga', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    const real = h.store.transaction.bind(h.store);
    let jumped = false;
    h.store.transaction = async (work) => {
      const result = await real(work);
      const claimed = typeof result === 'object' && result !== null && 'leaseToken' in result;
      if (claimed && !jumped) {
        jumped = true;
        h.clock.advance(31_000);
      }
      return result;
    };
    expect(await h.dispatch()).toBe(0);
    expect(h.sent).toEqual([]);
  });

  it('sin contenido guardado no hay reintento', async () => {
    const h = await failed();
    await h.wait(25 * 3_600_000);
    expect(await h.say('reintenta')).toBe(replies.contentGone);
  });

  it('un pedido cancelado o que espera datos no se reintenta', async () => {
    const h = await failed();
    const set = (status: 'cancelado' | 'necesita_datos') =>
      h.store.transaction((tx) => tx.updateJob({ ...tx.listJobs()[0]!, status }));
    await set('cancelado');
    expect(await h.say('reintenta')).toBe(replies.retryCancelled);
    expect(await h.say('listo, procesa')).toBe(replies.nothingToSend);
    await set('necesita_datos');
    expect(await h.say('reintenta')).toBe(replies.retryNeedsData);
  });

  it('tras reiniciar, un pedido terminado se sigue informando como enviado', async () => {
    const h = await harness();
    await dictate(h);
    await h.say('listo, procesa');
    await h.dispatch();
    await h.restart();
    expect(await h.say('listo, procesa')).toBe(replies.alreadyDone);
    expect(await h.dispatch()).toBe(0);
  });
});

describe('privacidad y retención', () => {
  const canary = 'CANARIO-berenjena-4402';

  it('SEC-LOG-01: la auditoría no contiene texto dictado ni identificadores externos', async () => {
    const h = await harness();
    h.state.result = 'fallido';
    await h.dialogue(canary, `${canary} otra vez`, '¿qué entendiste?', CHOOSE, 'listo, procesa');
    await h.dispatch();
    await h.dialogue('reintenta', 'listo, procesa');
    await h.restart();
    await h.dialogue('continúa', canary, 'descarta el borrador', 'sí, descártalo');
    const log = JSON.stringify(await h.audit());
    expect(log).not.toContain('CANARIO');
    expect(log).not.toContain('persona-demo');
    expect((await h.audit()).length).toBeGreaterThan(5);
  });

  it('un borrador abierto desaparece tras 72 h sin actividad', async () => {
    const h = await harness();
    await h.say(canary);
    await h.wait(71 * 3_600_000);
    expect(await h.say('¿qué entendiste?')).toBe(replies.read(`1. ${canary}`));
    await h.wait(73 * 3_600_000);
    expect(await h.say('¿qué entendiste?')).toBe(replies.nothingPending);
    expect(JSON.stringify(await h.drafts())).not.toContain('CANARIO');
  });
});
