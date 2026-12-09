// Ejecuta el gitleaks del proyecto, verificando su SHA-256 antes de cada ejecución.
import { spawn } from 'node:child_process';

import {
  currentPlatform,
  isEntryPoint,
  resolveTool,
  ROOT,
  verifyExecutable,
} from './fetch-tool.mjs';

export const UNAVAILABLE = 'gitleaks no disponible: ejecuta pnpm tools:fetch';

/**
 * Nunca descarga nada ni usa un gitleaks del PATH.
 *
 * @param {string[]} args
 * @param {{ root?: string, platform?: string, spawnImpl?: Function, error?: Function }} [options]
 * @returns {Promise<number>} código de salida; 2 si el binario no es de fiar
 */
export async function runGitleaks(args, options = {}) {
  const { root = ROOT, platform = currentPlatform() } = options;
  const { spawnImpl = spawn, error = console.error } = options;

  let tool;
  try {
    tool = resolveTool(root, 'gitleaks', platform);
  } catch {
    tool = undefined;
  }
  if (!tool || !verifyExecutable(tool)) {
    error(UNAVAILABLE);
    return 2;
  }

  return new Promise((done) => {
    const child = spawnImpl(tool.path, args, { stdio: 'inherit' });
    child.on('error', () => {
      error(UNAVAILABLE);
      done(2);
    });
    child.on('exit', (code) => done(code ?? 1));
  });
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = await runGitleaks(process.argv.slice(2));
}
