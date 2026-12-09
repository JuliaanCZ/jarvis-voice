/**
 * Simulador de terminal: se escribe como se le hablaría a Jarvis. Datos ficticios, sin red y con
 * un ejecutor de prueba que solo registra las solicitudes.
 */
import { randomUUID } from 'node:crypto';

import {
  createTurno,
  Runtime,
  type CoreDependencies,
  type Efecto,
  type Entrada,
  type Executor,
  type ProviderRef,
  type Store,
} from '@jarvis/core';

/** Lunes 14 de diciembre de 2026, 10:00 en Guayaquil: la hora de los guiones. */
export const SCRIPT_START = Date.parse('2026-12-14T15:00:00Z');
export const SIMULATOR_TIME_ZONE = 'America/Guayaquil';

const FICTIONAL: ProviderRef = { id: 'ficticio', profile: 'demo' };
const PROVIDER_NAME = 'Proveedor ficticio';
const LATE_MS = 7_000;
const STEP_MS = 30_000;
const UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000 };

export const SIMULATOR_HELP = `Escribe como si hablaras. Controles del simulador:
  /inicio           abrir Jarvis (sesión nueva)
  /silencio         no decir nada
  /estado           ver borradores, trabajos y envíos (sin contenido)
  /proveedor ficticio|ninguno
  /pausar           dejar los trabajos en cola
  /reanudar         volver a ejecutar la cola
  /fallar           hacer fallar el siguiente envío
  /reiniciar        reiniciar el proceso (época nueva)
  /suspender        suspender el equipo 31 s (época nueva)
  /desconectar      perder la red dos veces (época nueva)
  /avanzar 20m      dejar pasar el tiempo (s, m o h)
  /tarde <frase>    la frase llega con 7 s de retraso
  /repetir          repetir la última solicitud con el mismo ID
  /salir`;

export interface SimulatorSettings {
  store: Store;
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
  let provider: ProviderRef | null = FICTIONAL;
  let session: string = randomUUID();
  let last: Entrada | undefined;
  let paused = false;
  let failNext = false;
  let requests = 0;

  const note = (text: string) => write(`  · ${text}`);

  const executor: Executor = {
    async ejecutar(request) {
      requests += 1;
      const result = failNext ? 'fallido' : 'hecho';
      failNext = false;
      note(
        `ejecutor de prueba: solicitud ${requests} (${PROVIDER_NAME}, cuenta «${request.provider.profile}», ` +
          `intento ${request.attempt}, ${[...request.content].length} caracteres) → ${result}; ` +
          'no se hizo nada fuera del simulador',
      );
      return result;
    },
  };

  let runtime: Runtime;
  let turno: ReturnType<typeof createTurno>;
  async function boot() {
    runtime = new Runtime(deps);
    await runtime.arrancar();
    turno = createTurno(deps, runtime, {
      provider: () => provider,
      providerName: () => PROVIDER_NAME,
      timeZone: SIMULATOR_TIME_ZONE,
    });
    session = randomUUID();
  }
  await boot();

  async function dispatch() {
    if (!paused) await runtime.despachar(executor);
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
    note(`envíos al ejecutor de prueba: ${requests}`);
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
      case 'proveedor':
        if (argument !== 'ficticio' && argument !== 'ninguno') return 'desconocido';
        provider = argument === 'ficticio' ? FICTIONAL : null;
        note(
          provider
            ? `proveedor del escenario: ${PROVIDER_NAME}, cuenta «${provider.profile}»`
            : 'sin proveedor configurado',
        );
        break;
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
        failNext = true;
        note('el siguiente envío fallará');
        break;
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
Proveedor: ${PROVIDER_NAME}, cuenta «${FICTIONAL.profile}».`;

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
