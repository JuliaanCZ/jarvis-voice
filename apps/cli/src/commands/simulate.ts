/**
 * Simulador de terminal: se escribe como se le hablaría a Jarvis. Datos ficticios, sin red y con
 * un ejecutor de prueba que solo registra las solicitudes.
 */
import { randomUUID } from 'node:crypto';

import { FakeAiExecutor, ManualDelays, type FakeAiEvent } from '@jarvis/ai-fake';
import type { FakeCalendar, Fault } from '@jarvis/calendar-fake';
import {
  createTurno,
  FAKE_PROFILE,
  FAKE_PROVIDER,
  REAL_PROVIDERS,
  formatCalendar,
  Outbox,
  Runtime,
  type Action,
  type CoreDependencies,
  type Efecto,
  type Entrada,
  type ProviderCatalog,
  type ProviderOption,
  type Store,
} from '@jarvis/core';

import { isEnabledIn } from './providers.js';

/** Lunes 14 de diciembre de 2026, 10:00 en Guayaquil: la hora de los guiones. */
export const SCRIPT_START = Date.parse('2026-12-14T15:00:00Z');
export const SIMULATOR_TIME_ZONE = 'America/Guayaquil';
/** El calendario simulado de la demostración (el de `config/jarvis.demo.yaml`). */
export const SIMULATOR_CALENDAR = 'Jarvis Pruebas';
const DELIVERY_REMINDERS = [1440, 120] as const;
const FAULTS: Record<string, Fault> = {
  after_insert: 'after_insert',
  timeout: 'timeout',
  red: 'network_down',
};

/** La única IA del simulador es la simulada: el nombre dice siempre que lo es. */
const PROVIDER_NAME = FAKE_PROVIDER.name;
const FAKE_OPTION: ProviderOption = { ...FAKE_PROVIDER, profiles: [FAKE_PROFILE] };
const LATE_MS = 7_000;
const STEP_MS = 30_000;
const UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000 };

export const SIMULATOR_HELP = `Escribe como si hablaras. Controles del simulador:
  /inicio           abrir Jarvis (sesión nueva)
  /silencio         no decir nada
  /estado           ver borradores, trabajos, acciones y envíos (sin contenido)
  /calendario       listar los eventos del calendario simulado
  /calendario-falla after_insert|timeout|red   el siguiente guardado falla así
  /calendario-sano  quitar los fallos del calendario simulado
  /calendario-borra <n>   la persona borra el evento n desde su calendario
  /proveedor simulada|ninguno   habilitar la IA simulada o dejar al simulador sin ninguna IA
  /pausar           dejar en cola los trabajos y los guardados en el calendario
  /reanudar         volver a ejecutar las colas
  /fallar           hacer fallar el siguiente envío
  /demora 20s       cuánto tarda la IA simulada en terminar (0s = al instante; s, m o h)
  /colgar           el siguiente envío no termina hasta /liberar (simula una interrupción)
  /liberar          la IA simulada responde a los envíos colgados (su resultado llega tarde)
  /reiniciar        reiniciar el proceso (época nueva)
  /suspender        suspender el equipo 31 s (época nueva)
  /desconectar      perder la red dos veces (época nueva)
  /avanzar 20m      dejar pasar el tiempo (s, m o h)
  /tarde <frase>    la frase llega con 7 s de retraso
  /repetir          repetir la última solicitud con el mismo ID
  /salir`;

export interface SimulatorSettings {
  store: Store;
  /** El calendario simulado y cómo guardarlo (con `--db` lo comparten los procesos). */
  calendar: { fake: FakeCalendar; save(): void };
  fingerprint: CoreDependencies['fingerprint'];
  /** Hora base; los controles de tiempo le suman un desfase. */
  baseTime(): number;
  write(line: string): void;
}

export type LineResult = 'seguir' | 'salir' | 'desconocido';

export async function createSimulator(settings: SimulatorSettings) {
  const { store, write } = settings;
  let offset = 0;
  const deps: CoreDependencies = {
    store,
    clock: { now: () => settings.baseTime() + offset },
    newId: (kind) => `${kind}-${randomUUID()}`,
    fingerprint: settings.fingerprint,
  };
  let aiEnabled = true;
  let session: string = randomUUID();
  let last: Entrada | undefined;
  let paused = false;

  const note = (text: string) => write(`  · ${text}`);

  /** La demora de la IA simulada corre con el tiempo simulado, no con el real. */
  const delays = new ManualDelays(() => deps.clock.now());
  const describeCall = (call: FakeAiEvent['call']) =>
    `solicitud ${call.n} (${PROVIDER_NAME}, cuenta «${call.provider.profile}», ` +
    `intento ${call.attempt}, ${call.contentChars} caracteres)`;
  const fake = new FakeAiExecutor({
    wait: delays.wait,
    observe(event) {
      if (event.phase === 'inicio') {
        if (event.delayMs > 0) {
          note(
            `ejecutor de prueba: ${describeCall(event.call)} empezó; terminará en ` +
              `${event.delayMs / 1_000} s simulados`,
          );
        }
        return;
      }
      const result = event.result === 'excepcion' ? 'fallido' : event.result;
      note(
        `ejecutor de prueba: ${describeCall(event.call)} → ${result}; ` +
          'no se hizo nada fuera del simulador',
      );
    },
  });

  const catalog: ProviderCatalog = {
    known: () => [...REAL_PROVIDERS, FAKE_PROVIDER],
    enabled: () => (aiEnabled ? [FAKE_OPTION] : []),
  };
  let runtime: Runtime;
  let outbox: Outbox;
  let turno: ReturnType<typeof createTurno>;
  async function boot() {
    runtime = new Runtime(deps, { providerEnabled: isEnabledIn(catalog) });
    await runtime.arrancar();
    outbox = new Outbox(deps, runtime, settings.calendar.fake, {
      deliveryReminders: DELIVERY_REMINDERS,
    });
    turno = createTurno(deps, runtime, {
      providers: catalog,
      timeZone: SIMULATOR_TIME_ZONE,
      calendar: { name: SIMULATOR_CALENDAR, destino: 'fake' },
      // Antes de leer una propuesta se consulta si el calendario ya la tiene (§5.4).
      duplicates: {
        exists: async (key) =>
          (await settings.calendar.fake.findByDedupe(SIMULATOR_CALENDAR, key)).length > 0,
      },
    });
    session = randomUUID();
  }
  await boot();

  /** Lo que la persona ve en su calendario: no depende de los fallos que se inyectan a Jarvis. */
  const shown = () =>
    settings.calendar.fake
      .all()
      .filter((event) => event.calendarId === SIMULATOR_CALENDAR && event.status === 'confirmed')
      .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));

  const actionStates = async () =>
    new Map((await store.transaction((tx) => tx.listActions())).map((a) => [a.id, a]));

  /** Cuenta qué cambió en la cola de acciones, sin mostrar contenido. */
  async function runOutbox() {
    const before = await actionStates();
    await outbox.procesar();
    const after = await actionStates();
    [...after.values()].forEach((action: Action, index) => {
      const previous = before.get(action.id)?.status;
      if (previous === action.status) return;
      const reason = action.errorCode ? ` (${action.errorCode})` : '';
      note(
        `acción ${index + 1} del calendario: ${previous ?? 'nueva'} → ${action.status}${reason}`,
      );
    });
    settings.calendar.save();
  }

  /**
   * Los envíos a la IA corren aparte, como en el gateway: el turno no los espera. El simulador solo
   * espera a que cada uno termine o quede esperando su demora, para que la salida sea estable.
   */
  const dispatches = new Set<Promise<void>>();
  async function idle() {
    while (dispatches.size > fake.blocked) await new Promise((resolve) => setImmediate(resolve));
  }

  async function dispatch() {
    if (paused) return;
    delays.fire();
    const run: Promise<void> = runtime
      .despachar(fake)
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => dispatches.delete(run));
    dispatches.add(run);
    await idle();
    await runOutbox();
  }

  const describeEffect = (effect: Efecto) => {
    if (effect.tipo === 'trabajo_autorizado') {
      const same = effect.reconfirmado ? ', el mismo trabajo reconfirmado' : '';
      return `efecto: trabajo autorizado (intento ${effect.intento}${same})`;
    }
    switch (effect.tipo) {
      case 'fin_sesion':
        return 'efecto: Jarvis deja de escuchar';
      case 'captura_descartada':
        return 'efecto: evento descartado';
      case 'evento_aprobado': {
        const again = effect.reaprobado ? ' (la misma propuesta, aprobada de nuevo)' : '';
        return `efecto: guardado aprobado${again}`;
      }
      default:
        return 'efecto: borrador descartado';
    }
  };

  async function deliver(entry: Entrada) {
    const output = await turno(entry);
    if (output.respuesta) write(`Jarvis: ${output.respuesta}`);
    for (const effect of output.efectos) note(describeEffect(effect));
    if (output.efectos.some((e) => e.tipo === 'fin_sesion')) session = randomUUID();
    await dispatch();
  }

  async function speak(extra: Partial<Entrada>) {
    await runtime.observarReloj();
    last = {
      tipo: 'texto',
      usuario: 'persona-demo',
      sesion: session,
      solicitud: randomUUID(),
      hora: deps.clock.now(),
      ...extra,
    };
    await deliver(last);
  }

  /** Los trabajos cuyo resultado llegó tarde y se descartó, en orden. */
  const lateResults = async () =>
    (await store.transaction((tx) => tx.listAudit()))
      .filter((event) => event.event === 'resultado_tardio')
      .map((event) => event.jobId ?? '');

  async function showState() {
    const { drafts, jobs } = await store.transaction((tx) => ({
      drafts: tx.listDrafts().reverse(),
      jobs: tx.listJobs(),
    }));
    if (drafts.length === 0) note('sin borradores');
    drafts.forEach((draft, i) => {
      const active = draft.fragments.filter((f) => f.status === 'activo').length;
      note(
        `borrador ${i + 1}: ${draft.status}, versión ${draft.version}, fragmentos vigentes: ${active}`,
      );
    });
    jobs.forEach((job, i) => {
      const reason = job.errorCode ? ` (${job.errorCode})` : '';
      note(`trabajo ${i + 1}: ${job.status}${reason}, intento ${job.attempt}`);
    });
    const actions = await store.transaction((tx) => tx.listActions());
    actions.forEach((action, i) => {
      const reason = action.errorCode ? ` (${action.errorCode})` : '';
      note(
        `acción ${i + 1} del calendario: ${action.status}${reason}, intentos ${action.attempts}`,
      );
    });
    note(`envíos al ejecutor de prueba: ${fake.calls.length}`);
    if (fake.blocked > 0) note(`ejecuciones en espera de la IA simulada: ${fake.blocked}`);
  }

  async function control(name: string, argument: string): Promise<LineResult> {
    switch (name) {
      case 'salir':
        return 'salir';
      case 'ayuda':
        write(SIMULATOR_HELP);
        break;
      case 'inicio':
        session = randomUUID();
        await speak({ tipo: 'inicio' });
        break;
      case 'silencio':
        await speak({ tipo: 'silencio' });
        break;
      case 'estado':
        await showState();
        break;
      case 'calendario':
        for (const line of formatCalendar(SIMULATOR_CALENDAR, shown())) note(line);
        break;
      case 'calendario-falla': {
        const fault = FAULTS[argument];
        if (!fault) return 'desconocido';
        settings.calendar.fake.inject(fault);
        note(
          fault === 'network_down'
            ? 'el calendario simulado no tiene red hasta /calendario-sano'
            : `el siguiente guardado en el calendario simulado fallará (${argument})`,
        );
        break;
      }
      case 'calendario-sano':
        settings.calendar.fake.clearFaults();
        note('el calendario simulado responde con normalidad');
        break;
      case 'calendario-borra': {
        const event = shown()[Number(argument) - 1];
        if (!/^\d+$/.test(argument) || !event) return 'desconocido';
        settings.calendar.fake.cancel(SIMULATOR_CALENDAR, event.id);
        settings.calendar.save();
        note(`la persona borró el evento ${argument} desde su calendario`);
        break;
      }
      case 'proveedor': {
        const on = ['ficticio', 'simulada', 'simulado'];
        if (!on.includes(argument) && argument !== 'ninguno') return 'desconocido';
        aiEnabled = on.includes(argument);
        note(
          aiEnabled
            ? `IA habilitada en el escenario: ${PROVIDER_NAME}, cuenta «${FAKE_PROFILE}»`
            : 'ninguna IA habilitada en el escenario',
        );
        break;
      }
      case 'pausar':
        paused = true;
        note('ejecutor en pausa: los trabajos quedan en cola');
        break;
      case 'reanudar':
        paused = false;
        note('ejecutor reanudado');
        await dispatch();
        break;
      case 'fallar':
        fake.next('fallido');
        note('el siguiente envío fallará');
        break;
      case 'demora': {
        const match = /^(\d{1,4})(s|m|h)$/.exec(argument);
        if (!match) return 'desconocido';
        fake.setDelay(Number(match[1]) * UNIT_MS[match[2]!]!);
        note(`la IA simulada tardará ${argument} en terminar cada envío`);
        break;
      }
      case 'colgar':
        fake.next('colgar');
        note('el siguiente envío quedará colgado hasta /liberar');
        break;
      case 'liberar': {
        const lateBefore = await lateResults();
        const released = fake.release();
        note(`la IA simulada respondió a ${released} envío(s) colgado(s)`);
        await dispatch();
        // Si el trabajo ya no esperaba esa respuesta, el motor la descartó: se dice cuál.
        const jobs = await store.transaction((tx) => tx.listJobs());
        for (const jobId of (await lateResults()).slice(lateBefore.length)) {
          const index = jobs.findIndex((job) => job.id === jobId) + 1;
          note(`resultado tardío descartado: el trabajo ${index} ya no esperaba esa respuesta`);
        }
        break;
      }
      case 'reiniciar':
        await boot();
        note('proceso reiniciado: empieza una época nueva');
        await dispatch();
        break;
      case 'suspender':
        offset += 31_000;
        await runtime.tick();
        note('equipo suspendido 31 s: empieza una época nueva');
        await dispatch();
        break;
      case 'desconectar':
        await runtime.falloDeRed();
        offset += 1_000;
        await runtime.falloDeRed();
        note('red perdida: empieza una época nueva');
        await dispatch();
        break;
      case 'avanzar': {
        const match = /^(\d{1,4})(s|m|h)$/.exec(argument);
        if (!match) return 'desconocido';
        for (let left = Number(match[1]) * UNIT_MS[match[2]!]!; left > 0; left -= STEP_MS) {
          offset += Math.min(left, STEP_MS);
          await runtime.observarReloj();
        }
        await runtime.tick();
        note(`pasó el tiempo: ${argument}`);
        await dispatch();
        break;
      }
      case 'tarde':
        if (!argument) return 'desconocido';
        await speak({ texto: argument, hora: deps.clock.now() - LATE_MS });
        break;
      case 'repetir':
        if (!last) return 'desconocido';
        await deliver(last);
        break;
      default:
        return 'desconocido';
    }
    return 'seguir';
  }

  return {
    async line(input: string): Promise<LineResult> {
      const text = input.trim();
      if (!text) return 'seguir';
      if (!text.startsWith('/')) {
        await speak({ texto: text });
        return 'seguir';
      }
      const [name = '', ...rest] = text.slice(1).split(/\s+/);
      const result = await control(name, rest.join(' '));
      if (result === 'desconocido') note('control desconocido; /ayuda muestra la lista');
      return result;
    },
    /** El anfitrión lo llama cada 5 s para detectar suspensiones y vencimientos. */
    async tick() {
      await runtime.tick();
    },
  };
}

export const SIMULATOR_HEADER = `Simulador de Jarvis: datos ficticios, sin red y sin cuentas.
IA habilitada: ${PROVIDER_NAME}, cuenta «${FAKE_PROFILE}». Para usarla di «con ${PROVIDER_NAME}».`;

/** Ejecuta un guion con reloj fijo. Devuelve `false` si tenía un control desconocido. */
export async function runScript(
  script: string,
  settings: Omit<SimulatorSettings, 'baseTime'>,
): Promise<boolean> {
  let time = SCRIPT_START;
  settings.write(SIMULATOR_HEADER);
  const simulator = await createSimulator({ ...settings, baseTime: () => time });
  for (const raw of script.split(/\r?\n/)) {
    const text = raw.trim();
    if (!text) continue;
    if (text.startsWith('#')) {
      settings.write(`\n${text}`);
      continue;
    }
    settings.write(`> ${text}`);
    time += 1_000;
    await simulator.tick();
    const result = await simulator.line(text);
    if (result === 'salir') break;
    if (result === 'desconocido') return false;
  }
  return true;
}
