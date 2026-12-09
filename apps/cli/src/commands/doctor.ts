import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ConfigReadError, validateConfigFile } from '@jarvis/config';

/** Solo lectura y sin red. Los comandos externos llegan inyectados. */
export interface DoctorEnvironment {
  root: string;
  nodeVersion: string;
  /** `${process.platform}-${process.arch}` */
  platform: string;
  /** Salida de `<comando> --version`, o undefined si no está disponible. */
  version(command: 'pnpm' | 'git'): string | undefined;
  /** Estado de la clave maestra, ya consultado. */
  masterKey?: MasterKeyStatus;
  /** Estado local de Google Calendar, ya consultado; solo con `calendar.backend: google`. */
  google?: { level: Level; detail: string };
}

export type Level = 'ok' | 'aviso' | 'error';

export interface MasterKeyStatus {
  level: 'ok' | 'aviso';
  detail: string;
}

export interface Check {
  level: Level;
  name: string;
  detail: string;
}

const check = (level: Level, name: string, detail: string): Check => ({ level, name, detail });
const major = (version: string) => Number(/(\d+)\./.exec(version)?.[1] ?? NaN);

function checkNode(env: DoctorEnvironment): Check {
  const level = major(env.nodeVersion) === 24 ? 'ok' : 'error';
  return check(level, 'node', `${env.nodeVersion} (se requiere la versión 24)`);
}

function checkPnpm(env: DoctorEnvironment): Check {
  const version = env.version('pnpm')?.trim();
  if (!version) return check('aviso', 'pnpm', 'no encontrado');
  return check(major(version) >= 10 ? 'ok' : 'aviso', 'pnpm', `${version} (se requiere 10 o más)`);
}

function checkGit(env: DoctorEnvironment): Check {
  const version = env.version('git')?.trim();
  return version ? check('ok', 'git', version) : check('error', 'git', 'no encontrado');
}

interface ToolsLock {
  gitleaks?: {
    version: string;
    platforms: Record<string, { executable: string; executableSha256: string } | undefined>;
  };
}

/** Solo mira el binario del proyecto; un gitleaks del PATH se ignora. */
function checkGitleaks(env: DoctorEnvironment): Check {
  const report = (level: Level, detail: string) => check(level, 'gitleaks', detail);
  let tool: ToolsLock['gitleaks'];
  try {
    tool = (JSON.parse(readFileSync(join(env.root, 'tools.lock.json'), 'utf8')) as ToolsLock)
      .gitleaks;
  } catch {
    return report('aviso', 'no se pudo leer tools.lock.json');
  }
  const entry = tool?.platforms[env.platform];
  if (!tool || !entry) return report('aviso', `plataforma no soportada: ${env.platform}`);

  const executable = join(env.root, '.tools', 'gitleaks', tool.version, entry.executable);
  if (!existsSync(executable)) return report('aviso', 'no descargado: ejecuta pnpm tools:fetch');

  const matches =
    lstatSync(executable).isFile() &&
    createHash('sha256').update(readFileSync(executable)).digest('hex') === entry.executableSha256;
  return matches
    ? report('ok', `${tool.version} en .tools/, suma correcta`)
    : report('error', 'la suma del ejecutable no coincide con tools.lock.json');
}

function checkHooks(env: DoctorEnvironment): Check {
  const installed = ['pre-commit', 'pre-push'].every((hook) => {
    try {
      return readFileSync(join(env.root, '.git', 'hooks', hook), 'utf8').includes('lefthook');
    } catch {
      return false;
    }
  });
  return installed
    ? check('ok', 'hooks', 'pre-commit y pre-push instalados')
    : check('aviso', 'hooks', 'faltan los hooks de lefthook: ejecuta pnpm install');
}

function checkConfig(env: DoctorEnvironment, file: string | undefined): Check {
  const report = (level: Level, detail: string) => check(level, 'configuración', detail);
  const local = join(env.root, 'jarvis.config.yaml');
  const target = file ?? (existsSync(local) ? local : undefined);
  if (!target) return report('aviso', 'no hay jarvis.config.yaml que validar');

  const label = file ?? 'jarvis.config.yaml';
  try {
    const result = validateConfigFile(target);
    return result.ok
      ? report('ok', `${label} válida (${result.warnings.length} avisos)`)
      : report('error', `${label} inválida (${result.errors.length} errores)`);
  } catch (error) {
    if (!(error instanceof ConfigReadError)) throw error;
    return report('error', `no se pudo leer ${label}`);
  }
}

export function runDoctor(env: DoctorEnvironment, file?: string) {
  const checks = [
    checkNode(env),
    checkPnpm(env),
    checkGit(env),
    checkGitleaks(env),
    checkHooks(env),
    checkConfig(env, file),
  ];
  if (env.masterKey) checks.push(check(env.masterKey.level, 'clave', env.masterKey.detail));
  if (env.google) checks.push(check(env.google.level, 'google', env.google.detail));
  return {
    lines: checks.map((c) => `${c.level} ${c.name}: ${c.detail}`),
    exitCode: checks.some((c) => c.level === 'error') ? 1 : 0,
  };
}
