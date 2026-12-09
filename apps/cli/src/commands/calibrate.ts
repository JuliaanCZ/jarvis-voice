/**
 * `jarvis calibrate start`: el modo temporal de arranque (plan §4.7). El gateway mantiene las
 * verificaciones de identidad y solo deja emparejar y medir frases: no hay núcleo, ni calendario,
 * ni cola de trabajos, así que no puede guardar un evento ni crear un trabajo. A los 15 minutos
 * termina solo. Las muestras van a `calibration.json`, un archivo local que Git ignora.
 */
import { resolve } from 'node:path';

import {
  AlexaService,
  CalibrationSession,
  Endpoint,
  evaluateAll,
  formatReport,
  RequestVerifier,
  type Phrases,
} from '@jarvis/alexa';
import {
  CalibrationFileError,
  formatResult,
  loadCalibrationData,
  loadConfigFile,
  PHRASE_INTENTS,
  saveCalibrationData,
  TRIALS,
  type JarvisConfig,
  type PhraseIntent,
  type Trial,
} from '@jarvis/config';
import { Gateway, SlidingWindowLimiter, startListener } from '@jarvis/gateway';
import { randomUUID } from 'node:crypto';

import type { Output } from './config-validate.js';
import { openStorage, RATE_LIMIT, reportOpenError, type GatewayDeps } from './gateway.js';

export const CALIBRATION_MS = 15 * 60_000;

export const CALIBRATE_HELP = `Controles de la calibración:
  /probar <intent> <distancia> [frase]   elegir qué probar; intent: ${PHRASE_INTENTS.join(' | ')}
                                          distancia: ${TRIALS.join(' | ')}
                                          1m y 3m: la frase de control (si no hay duda, se omite)
                                          cercana: una frase parecida; dictado: una frase con la de control dentro
  /estado     lo elegido y cuántas muestras hay
  /informe    qué frases ya cumplen §4.7 y qué les falta
  /ayuda      esta lista
  /salir      terminar y mostrar el informe`;

export interface CalibrateCommand {
  file: string;
  db: string;
  port?: number | undefined;
}

export interface CalibrateRuntime extends GatewayDeps {
  /** Las líneas que escribe la persona. */
  lines: AsyncIterable<string>;
  /** Duración del modo; por omisión 15 minutos. */
  durationMs?: number;
}

function calibrationPath(config: JarvisConfig, baseDir: string): string {
  return resolve(baseDir, config.alexa.calibrationFile);
}

/** Interpreta `/probar`. Devuelve el objetivo o el mensaje de error. */
export function parseTarget(
  argument: string,
  phrases: Phrases,
): { intent: PhraseIntent; trial: Trial; said: string } | string {
  const [intentText, trialText, ...rest] = argument.split(/\s+/).filter((part) => part !== '');
  const intent = PHRASE_INTENTS.find((candidate) => candidate === intentText);
  const trial = TRIALS.find((candidate) => candidate === trialText);
  if (!intent || !trial)
    return `uso: /probar <${PHRASE_INTENTS.join('|')}> <${TRIALS.join('|')}> [frase]`;
  const said = rest.join(' ');
  if (trial === '1m' || trial === '3m') {
    const options = phrases[intent];
    if (said === '') {
      const [only] = options;
      if (options.length !== 1 || only === undefined) {
        return `hay varias frases para ${intent}: escribe cuál (${options.join(' | ')})`;
      }
      return { intent, trial, said: only };
    }
    return options.some((p) => p.trim().toLowerCase() === said.trim().toLowerCase())
      ? { intent, trial, said }
      : `«${said}» no es una frase configurada para ${intent}`;
  }
  return said === '' ? `a ${trial} hay que escribir lo que vas a decir` : { intent, trial, said };
}

/** Códigos de salida: 0 bien, 1 configuración o archivos no utilizables, 2 archivo ilegible. */
export async function calibrateStart(
  command: CalibrateCommand,
  output: Output,
  runtime: CalibrateRuntime,
): Promise<number> {
  let loaded;
  try {
    loaded = loadConfigFile(command.file);
  } catch (error) {
    return reportOpenError(error, output);
  }
  const { config, baseDir, result } = loaded;
  if (!config) {
    output.err(formatResult(result));
    return 1;
  }
  if (config.installation.mode === 'demo') {
    output.err('installation.mode: demo no admite calibrar: usa un archivo con mode: local');
    return 1;
  }
  const file = calibrationPath(config, baseDir);
  let data;
  try {
    data = loadCalibrationData(file);
  } catch (error) {
    if (error instanceof CalibrationFileError) {
      output.err(`${file}: ${error.message}`);
      return 1;
    }
    throw error;
  }
  let storage;
  try {
    storage = await openStorage(config, resolve(command.db), runtime.keyProvider());
  } catch (error) {
    return reportOpenError(error, output);
  }

  const now = runtime.now ?? Date.now;
  let count = data.samples.length;
  const session = new CalibrationSession({
    phrases: config.alexa.phrases,
    data,
    now,
    persist: (next) => saveCalibrationData(file, next),
    onRecord: ({ sample, good }) => {
      count += 1;
      const heard = sample.heard === '' ? '(nada)' : `«${sample.heard}»`;
      output.out(
        `  muestra ${count} [${sample.intent} ${sample.trial}]: Alexa entregó ${heard} ` +
          `(${sample.alexaIntent}) → ${good ? 'bien' : 'MAL'}`,
      );
    },
  });
  const duration = runtime.durationMs ?? CALIBRATION_MS;
  const expiresAt = now() + duration;
  const clock = { now };
  const service = new AlexaService({
    store: storage.store,
    fingerprint: storage.fingerprint,
    clock,
    newId: (kind) => `${kind}-${randomUUID()}`,
    // En este modo el núcleo no existe: nada puede crear un trabajo ni guardar un evento.
    turno: () =>
      Promise.reject(new Error('el núcleo no está disponible en el modo de calibración')),
    calibration: { session, expiresAt },
  });
  const verifiers = runtime.verifiers();
  const gateway = new Gateway({
    endpoint: new Endpoint({
      verifier: new RequestVerifier({
        signature: verifiers.signature,
        ...(verifiers.timestamp ? { timestamp: verifiers.timestamp } : {}),
        skillId: config.alexa.skillId,
        now,
      }),
      service,
    }),
    limiter: new SlidingWindowLimiter(RATE_LIMIT.max, RATE_LIMIT.windowMs, now),
    log: (status, reason) => output.out(`gateway: ${status} ${reason}`),
  });
  const listener = await startListener(gateway, {
    port: command.port ?? config.remote.gatewayPort,
  });

  output.out(
    `Modo de calibración en 127.0.0.1:${listener.port} durante ${Math.round(duration / 60_000)} minutos. ` +
      'Solo empareja y mide frases: no guarda eventos ni crea trabajos.',
  );
  output.out(CALIBRATE_HELP);

  const finish = async () => {
    await listener.close();
    await storage.store.close();
    output.out('Modo de calibración terminado. Informe:');
    for (const line of formatReport(session.report())) output.out(line);
    const verdicts = session.report();
    const pending = verdicts.filter((v) => !v.approved).length;
    output.out(
      pending === 0
        ? `Todas las frases están aprobadas. Comprueba con «jarvis config validate --strict --file ${command.file}» y arranca «jarvis gateway».`
        : `Quedan ${pending} frases sin aprobar: el gateway operativo no arrancará hasta que se aprueben.`,
    );
  };

  const deadline = new Promise<'tiempo'>((done) => {
    const timer = setTimeout(() => done('tiempo'), duration);
    timer.unref();
  });
  const typed = (async () => {
    for await (const line of runtime.lines) {
      const text = line.trim();
      if (text === '') continue;
      const [name = '', ...parts] = text.split(/\s+/);
      const argument = parts.join(' ');
      switch (name) {
        case '/salir':
          return 'salir' as const;
        case '/ayuda':
          output.out(CALIBRATE_HELP);
          break;
        case '/probar': {
          const target = parseTarget(argument, config.alexa.phrases);
          if (typeof target === 'string') {
            output.out(target);
            break;
          }
          session.setTarget(target);
          output.out(
            `Probando ${target.intent} a ${target.trial}: di «${target.said}». ` +
              `Abre «${config.alexa.invocationName}» y cada frase que digas queda medida.`,
          );
          break;
        }
        case '/estado': {
          const target = session.target;
          output.out(
            target
              ? `Probando ${target.intent} a ${target.trial}: «${target.said}». Muestras: ${session.data.samples.length}.`
              : `Sin objetivo elegido. Muestras: ${session.data.samples.length}.`,
          );
          break;
        }
        case '/informe':
          for (const line of formatReport(
            evaluateAll(session.data.samples, config.alexa.phrases),
          )) {
            output.out(line);
          }
          break;
        default:
          output.out('control desconocido; escribe /ayuda');
      }
    }
    return 'salir' as const;
  })();

  await Promise.race([deadline, typed]);
  await finish();
  return 0;
}

/** Muestra el informe de `calibration.json` sin abrir nada. */
export function calibrateReport(file: string, output: Output): number {
  let loaded;
  try {
    loaded = loadConfigFile(file);
  } catch (error) {
    return reportOpenError(error, output);
  }
  const { config, baseDir, result } = loaded;
  if (!config) {
    output.err(formatResult(result));
    return 1;
  }
  try {
    const data = loadCalibrationData(calibrationPath(config, baseDir));
    const verdicts = evaluateAll(data.samples, config.alexa.phrases);
    for (const line of formatReport(verdicts)) output.out(line);
    const approved = verdicts.filter((v) => v.approved).length;
    output.out(
      `${approved} de ${verdicts.length} frases cumplen §4.7 (${data.samples.length} muestras).`,
    );
    return 0;
  } catch (error) {
    if (error instanceof CalibrationFileError) {
      output.err(error.message);
      return 1;
    }
    throw error;
  }
}
