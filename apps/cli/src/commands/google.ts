/**
 * `jarvis google login | status | revoke`: vincula Jarvis con una cuenta de Google. Nunca muestra
 * tokens, ni el contenido del archivo de cliente, ni el calendario principal: solo el estado y el
 * nombre del calendario «Jarvis Pruebas».
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

import {
  ClientFileError,
  EXPIRY_WARNING_MS,
  GoogleSetup,
  GoogleStateStore,
  googleFile,
  readClientFile,
  summarize,
  type GoogleStatus,
  type LoginFailure,
  type Resolution,
} from '@jarvis/calendar-google';
import { loadConfigFile, type JarvisConfig } from '@jarvis/config';
import { OPEN_STATUSES } from '@jarvis/core';
import { deriveKeys, type KeyProvider } from '@jarvis/security';

import { systemKeyProvider } from '../system-key.js';
import { clientFilePath, productionGoogleDeps, type GoogleDeps } from './calendar-binding.js';
import type { Output } from './config-validate.js';
import { openStorage, reportOpenError } from './gateway.js';

export interface GoogleTarget {
  file: string;
  db: string;
}

export interface GoogleCliDeps {
  keyProvider(): KeyProvider;
  google: GoogleDeps;
  /** Abre la dirección en el navegador del sistema. */
  openBrowser(url: string): Promise<void>;
  signal?: AbortSignal;
}

/** Sin shell: la dirección viaja como argumento, nunca se interpreta. */
export function openInBrowser(url: string): Promise<void> {
  const [command, args]: [string, string[]] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', fail);
    child.once('spawn', () => {
      child.unref();
      done();
    });
  });
}

export const productionGoogleCli: GoogleCliDeps = {
  keyProvider: systemKeyProvider,
  google: productionGoogleDeps,
  openBrowser: openInBrowser,
};

const CLIENT_HELP: Record<ClientFileError['problem'], string> = {
  no_existe:
    'No encuentro el archivo de cliente OAuth. Descárgalo de la consola de Google («Descargar JSON») ' +
    'y guárdalo ahí; guía: docs/setup/google-calendar.md.',
  no_legible: 'El archivo de cliente OAuth no se puede leer o no es JSON.',
  no_es_de_escritorio:
    'El cliente OAuth debe ser de tipo «Aplicación de escritorio» (el archivo debe tener «installed»).',
  incompleto: 'Al archivo de cliente OAuth le falta el ID de cliente.',
  servidor_ajeno: 'El archivo de cliente OAuth apunta a un servidor que no es el de Google.',
};

const LOGIN_MESSAGE: Record<LoginFailure, string> = {
  ocupado:
    'Hay otro «jarvis google login» en curso. Si ninguno lo está, borra el archivo «.google.lock» ' +
    'junto a la base y vuelve a intentarlo.',
  denegado: 'No se concedió el permiso en Google.',
  vencido: 'Se agotó el tiempo para autorizar. Vuelve a ejecutar el comando.',
  demasiados_intentos: 'Llegaron demasiadas solicitudes inválidas al puerto local; se cerró.',
  cancelado: 'Cancelado.',
  ambito_incorrecto:
    'Google concedió permisos distintos del único que pide Jarvis; no se guardó nada.',
  sin_token_de_actualizacion:
    'Google no devolvió el permiso de larga duración. Revoca el acceso de Jarvis en ' +
    'myaccount.google.com/permissions y repite el comando.',
  autorizacion_requerida: 'Google rechazó la autorización; vuelve a ejecutar el comando.',
  cliente_invalido: 'Google no reconoce el cliente OAuth del archivo (¿borrado o deshabilitado?).',
  solicitud_invalida: 'Google rechazó la solicitud de autorización.',
  sin_red: 'No hay conexión con Google.',
  tiempo_agotado: 'Google no respondió a tiempo.',
  respuesta_invalida: 'Google respondió algo que Jarvis no entiende; no se guardó nada.',
  servicio: 'Google no está disponible ahora; intenta más tarde.',
  creacion_incierta:
    'Una creación anterior del calendario quedó con resultado incierto, y con el permiso mínimo ' +
    'Jarvis no puede listar tus calendarios. Elige: «jarvis google login --asociar <ID>» (el ID ' +
    'está en Configuración del calendario en Google Calendar) o «--crear-nuevo».',
  creacion_rechazada: 'Google rechazó crear el calendario; no se creó nada.',
  calendario_inaccesible:
    'El calendario vinculado no se ve con esta cuenta (¿otra cuenta o borrado?). No se creó ni se ' +
    'asoció nada: usa «--asociar <ID>» o «--crear-nuevo» si es lo que quieres.',
  asociacion_invalida:
    'Ese calendario no es uno que Jarvis haya creado (o no es el de la creación pendiente); ' +
    'no se asoció.',
  calendario_sin_verificar:
    'Quedó autorizado, pero no se pudo comprobar el calendario ahora. Repite el comando o usa ' +
    '«jarvis google status --verificar».',
  autorizacion: 'Google pide autorizar de nuevo; repite «jarvis google login».',
};

const STATUS_LINE: Record<GoogleStatus['kind'], string> = {
  sin_acceso: 'sin acceso: ejecuta «jarvis google login»',
  revocado: 'revocado: ejecuta «jarvis google login» para volver a vincular',
  requiere_autorizacion: 'requiere autorizar de nuevo: ejecuta «jarvis google login»',
  creacion_incierta:
    'creación del calendario incierta: usa «login --asociar <ID>» o «--crear-nuevo»',
  sin_calendario: 'autorizado, pero sin calendario: ejecuta «jarvis google login»',
  calendario_inaccesible: 'el calendario vinculado no es accesible con esta cuenta',
  activo: 'activo',
};

interface Context {
  config: JarvisConfig;
  baseDir: string;
  db: string;
  keys: ReturnType<typeof deriveKeys>;
  store: GoogleStateStore;
}

async function open(
  target: GoogleTarget,
  output: Output,
  deps: GoogleCliDeps,
): Promise<Context | number> {
  try {
    const loaded = loadConfigFile(target.file);
    if (!loaded.config) {
      output.err('la configuración no es válida; revisa «jarvis config validate»');
      return 1;
    }
    const db = resolve(target.db);
    const keys = deriveKeys(await deps.keyProvider().getKey(), loaded.config.installation.id);
    return {
      config: loaded.config,
      baseDir: loaded.baseDir,
      db,
      keys,
      store: new GoogleStateStore(googleFile(db), keys.cipher, loaded.config.installation.id),
    };
  } catch (error) {
    return reportOpenError(error, output);
  }
}

const audienceOf = (config: JarvisConfig) => config.calendar.google?.audience ?? 'personal';

/** Si el archivo de cliente no sirve, lo dice sin mostrar su contenido. */
function client(context: Context, output: Output) {
  try {
    return readClientFile(clientFilePath(context.config, context.baseDir));
  } catch (error) {
    if (!(error instanceof ClientFileError)) throw error;
    output.err(CLIENT_HELP[error.problem]);
    return null;
  }
}

/** Códigos de salida: 0 vinculado, 1 no se pudo, 2 archivo de configuración ilegible. */
export async function googleLogin(
  target: GoogleTarget,
  resolution: Resolution | undefined,
  output: Output,
  deps: GoogleCliDeps = productionGoogleCli,
): Promise<number> {
  const context = await open(target, output, deps);
  if (typeof context === 'number') return context;
  const { config } = context;
  if (config.calendar.backend !== 'google') {
    output.err('calendar.backend debe ser «google» para vincular Google Calendar.');
    return 1;
  }
  const credentials = client(context, output);
  if (!credentials) return 1;
  const setup = new GoogleSetup({
    store: context.store,
    transport: deps.google.transport(),
    client: credentials,
    clock: { now: deps.google.now ?? Date.now },
    calendarName: config.calendar.name,
    timeZone: config.installation.timezone,
    audience: audienceOf(config),
    openBrowser: async (url) => {
      try {
        await deps.openBrowser(url);
      } catch {
        // La dirección se muestra abajo: se puede abrir a mano.
      }
    },
    announce: (url) =>
      output.out(`Abre esta dirección en tu navegador si no se abrió sola:\n${url}`),
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  output.out('Esperando tu autorización en el navegador (hasta 5 minutos)...');
  const result = await setup.login(resolution);
  if (!result.ok) {
    output.err(LOGIN_MESSAGE[result.reason]);
    return 1;
  }
  output.out(
    result.created
      ? `Listo. Creé el calendario «${result.calendar.name}» y lo vinculé.`
      : `Listo. Quedó vinculado el calendario «${result.calendar.name}».`,
  );
  return 0;
}

/** Sin red por omisión; `verify` pregunta a Google si el calendario sigue accesible. */
export async function googleStatus(
  target: GoogleTarget,
  options: { verify: boolean },
  output: Output,
  deps: GoogleCliDeps = productionGoogleCli,
): Promise<number> {
  const context = await open(target, output, deps);
  if (typeof context === 'number') return context;
  const { config } = context;
  let status: GoogleStatus;
  if (options.verify) {
    const credentials = client(context, output);
    if (!credentials) return 1;
    const setup = new GoogleSetup({
      store: context.store,
      transport: deps.google.transport(),
      client: credentials,
      clock: { now: deps.google.now ?? Date.now },
      calendarName: config.calendar.name,
      timeZone: config.installation.timezone,
      audience: audienceOf(config),
      openBrowser: async () => undefined,
      announce: () => undefined,
    });
    status = (await setup.verify()).status;
  } else {
    status = summarize(context.store.read(), audienceOf(config));
  }
  output.out(`backend configurado: ${config.calendar.backend}`);
  output.out(`google: ${STATUS_LINE[status.kind]}`);
  if (status.calendar) output.out(`calendario vinculado: «${status.calendar.name}»`);
  if (status.revocationPending) {
    output.out('revocación pendiente en Google: repite «jarvis google revoke» con conexión');
  }
  if (status.expiresAt !== null) {
    output.out(`el acceso caduca: ${new Date(status.expiresAt).toISOString()}`);
  }
  output.out(await openActionsLine(config, target, status, deps, output));
  return 0;
}

/** Cuenta lo que quedó abierto para otro destino: cambiar de calendario no lo mueve. */
async function openActionsLine(
  config: JarvisConfig,
  target: GoogleTarget,
  status: GoogleStatus,
  deps: GoogleCliDeps,
  output: Output,
): Promise<string> {
  let storage;
  try {
    storage = await openStorage(config, resolve(target.db), deps.keyProvider());
  } catch {
    return 'acciones abiertas: no se pudieron contar';
  }
  try {
    // Con el simulado el destino es su nombre; con Google, el ID del calendario vinculado.
    const current =
      config.calendar.backend === 'google' ? (status.calendar?.id ?? '') : config.calendar.name;
    const { open, other } = await storage.store.transaction((tx) => {
      const actions = tx.listActions().filter((a) => OPEN_STATUSES.includes(a.status));
      return {
        open: actions.length,
        other: actions.filter((a) => tx.getProposal(a.proposalId)?.destination !== current).length,
      };
    });
    return other === 0
      ? `acciones abiertas: ${open}`
      : `acciones abiertas: ${open} (${other} para otro calendario: no se mueven solas)`;
  } catch {
    output.err('no se pudieron leer las acciones');
    return 'acciones abiertas: no se pudieron contar';
  } finally {
    await storage.store.close();
  }
}

/** Deshabilita el acceso aquí primero; los eventos y el calendario se quedan en tu cuenta. */
export async function googleRevoke(
  target: GoogleTarget,
  output: Output,
  deps: GoogleCliDeps = productionGoogleCli,
): Promise<number> {
  const context = await open(target, output, deps);
  if (typeof context === 'number') return context;
  const { config } = context;
  const setup = new GoogleSetup({
    store: context.store,
    transport: deps.google.transport(),
    // Revocar solo necesita el token guardado, no el archivo de cliente.
    client: { clientId: '', clientSecret: null },
    clock: { now: deps.google.now ?? Date.now },
    calendarName: config.calendar.name,
    timeZone: config.installation.timezone,
    audience: audienceOf(config),
    openBrowser: async () => undefined,
    announce: () => undefined,
  });
  const result = await setup.revoke();
  if (result.local === 'sin_acceso') {
    output.out('No había ningún acceso que revocar.');
    return 0;
  }
  output.out('Acceso deshabilitado en esta computadora: Jarvis ya no escribe en tu calendario.');
  if (result.google === 'pendiente') {
    output.err(
      'Google no confirmó la revocación (sin conexión o sin respuesta). Repite «jarvis google ' +
        'revoke» con conexión, o quita a Jarvis en myaccount.google.com/permissions.',
    );
    return 1;
  }
  output.out(
    result.google === 'revocado'
      ? 'Google confirmó la revocación.'
      : 'Google ya no reconocía ese acceso: queda cerrado.',
  );
  output.out('Los eventos ya guardados y el calendario siguen en tu cuenta.');
  return 0;
}

/** Para `doctor`: solo lee el estado local, sin red y sin crear nada. `undefined` si no aplica. */
export async function googleDoctorCheck(
  target: { file: string; db: string | undefined },
  now: number,
  keyProvider: () => KeyProvider = systemKeyProvider,
): Promise<{ level: 'ok' | 'aviso'; detail: string } | undefined> {
  let loaded;
  try {
    loaded = loadConfigFile(target.file);
  } catch {
    return undefined;
  }
  const { config, baseDir } = loaded;
  if (!config || config.calendar.backend !== 'google') return undefined;
  if (!target.db) {
    return { level: 'aviso', detail: 'indica --db <ruta> para revisar el acceso a Google' };
  }
  try {
    const db = resolve(target.db);
    const { cipher } = deriveKeys(await keyProvider().getKey(), config.installation.id);
    const status = summarize(
      new GoogleStateStore(googleFile(db), cipher, config.installation.id).read(),
      audienceOf(config),
    );
    let problem = status.kind === 'activo' ? null : STATUS_LINE[status.kind];
    try {
      readClientFile(clientFilePath(config, baseDir));
    } catch (error) {
      if (!(error instanceof ClientFileError)) throw error;
      problem ??= CLIENT_HELP[error.problem];
    }
    if (problem) return { level: 'aviso', detail: problem };
    if (status.expiresAt !== null && status.expiresAt - now <= EXPIRY_WARNING_MS) {
      return {
        level: 'aviso',
        detail:
          status.expiresAt <= now
            ? 'el acceso ya caducó: ejecuta «jarvis google login»'
            : 'el acceso caduca en menos de un día (modo Testing): ejecuta «jarvis google login»',
      };
    }
    return { level: 'ok', detail: `activo, calendario «${status.calendar?.name ?? '?'}»` };
  } catch {
    return { level: 'aviso', detail: 'no se pudo leer el estado local de Google' };
  }
}
