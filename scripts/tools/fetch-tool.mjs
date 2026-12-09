// Descarga una herramienta fijada en tools.lock.json a .tools/ y verifica su SHA-256.
// Solo módulos de Node: se ejecuta antes de instalar dependencias.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export class ToolError extends Error {}

/**
 * Compara rutas reales: a través de un enlace, comparar el texto haría que el script
 * no hiciera nada y saliera con 0.
 */
export const isEntryPoint = (moduleUrl) =>
  process.argv[1] !== undefined &&
  realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(moduleUrl));

export const currentPlatform = () => `${process.platform}-${process.arch}`;

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

const isInside = (parent, child) => resolve(child).startsWith(resolve(parent) + sep);

/** Entrada del lockfile para una herramienta y plataforma, con sus rutas locales. */
export function resolveTool(root, name, platform) {
  const lock = JSON.parse(readFileSync(join(root, 'tools.lock.json'), 'utf8'));
  if (!Object.hasOwn(lock, name)) throw new ToolError(`herramienta desconocida: ${name}`);
  const tool = lock[name];
  const entry = tool.platforms[platform];
  if (!entry) throw new ToolError(`plataforma no soportada: ${platform}`);

  const toolsDir = join(root, '.tools');
  const directory = join(toolsDir, name, tool.version);
  const path = join(directory, entry.executable);
  if (!isInside(toolsDir, directory) || !isInside(directory, path)) {
    throw new ToolError(`ruta fuera de .tools/ en tools.lock.json: ${name}`);
  }
  return { ...entry, name, version: tool.version, toolsDir, directory, path };
}

/** Archivo regular, dentro de .tools/, sin enlaces y con la suma del lockfile. */
export function verifyExecutable(tool) {
  try {
    if (!lstatSync(tool.path).isFile()) return false;
    if (!isInside(realpathSync(tool.toolsDir), realpathSync(tool.path))) return false;
    return sha256(readFileSync(tool.path)) === tool.executableSha256;
  } catch {
    return false;
  }
}

const isGitHubHost = (url) =>
  url.protocol === 'https:' &&
  (url.hostname === 'github.com' || url.hostname.endsWith('.githubusercontent.com'));

/** Sigue las redirecciones una a una: nunca se pide nada fuera de GitHub. */
export async function download(address, fetchImpl = fetch) {
  if (!address.startsWith('https://github.com/')) {
    throw new ToolError('URL no permitida: debe empezar por https://github.com/');
  }
  let url = new URL(address);
  for (let hop = 0; hop < 5; hop += 1) {
    const response = await fetchImpl(url.href, { redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      url = new URL(response.headers.get('location') ?? '', url);
      if (!isGitHubHost(url)) throw new ToolError('redirección fuera de GitHub');
      continue;
    }
    if (!response.ok) throw new ToolError(`descarga fallida: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }
  throw new ToolError('demasiadas redirecciones');
}

// En Windows se usa el bsdtar del sistema, que abre .zip; el tar de Git Bash no.
export const tarCommand = () =>
  process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';

export function extract(archive, destination) {
  const result = spawnSync(tarCommand(), ['-xf', archive, '-C', destination], { stdio: 'ignore' });
  if (result.status !== 0) throw new ToolError('no se pudo extraer el paquete');
}

/**
 * @param {string} name
 * @param {{ root?: string, platform?: string, fetchImpl?: Function, extractImpl?: Function }} [options]
 * @returns {Promise<string>} ruta del ejecutable verificado
 */
export async function installTool(name, options = {}) {
  const { root = ROOT, platform = currentPlatform() } = options;
  const { fetchImpl = fetch, extractImpl = extract } = options;
  const tool = resolveTool(root, name, platform);
  if (verifyExecutable(tool)) return tool.path;

  rmSync(tool.directory, { recursive: true, force: true });
  mkdirSync(tool.toolsDir, { recursive: true });
  const work = mkdtempSync(join(tool.toolsDir, 'tmp-'));
  try {
    const archive = join(work, 'paquete');
    writeFileSync(archive, await download(tool.url, fetchImpl));
    const data = readFileSync(archive);
    if (sha256(data) !== tool.archiveSha256) {
      throw new ToolError(`suma SHA-256 incorrecta para ${name} ${tool.version}`);
    }

    const staged = join(work, 'staged');
    const candidate = join(staged, tool.executable);
    mkdirSync(dirname(candidate), { recursive: true });
    if (tool.format === 'binary') {
      writeFileSync(candidate, data);
    } else if (tool.format === 'archive') {
      const unpacked = join(work, 'unpacked');
      mkdirSync(unpacked);
      extractImpl(archive, unpacked);
      const source = join(unpacked, tool.executable);
      // Solo se conserva el ejecutable; un enlace dentro del paquete no se copia.
      if (existsSync(source) && lstatSync(source).isFile()) copyFileSync(source, candidate);
    } else {
      throw new ToolError(`formato desconocido: ${tool.format}`);
    }

    if (!existsSync(candidate) || sha256(readFileSync(candidate)) !== tool.executableSha256) {
      throw new ToolError(`suma SHA-256 del ejecutable incorrecta para ${name} ${tool.version}`);
    }
    chmodSync(candidate, 0o755);
    mkdirSync(dirname(tool.directory), { recursive: true });
    renameSync(staged, tool.directory);
    return tool.path;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Imprime la ruta del ejecutable en la última línea. Devuelve el código de salida. */
export async function main(argv, options = {}) {
  const { log = console.log, error = console.error } = options;
  const [name] = argv;
  if (!name || argv.length !== 1) {
    error('uso: node scripts/tools/fetch-tool.mjs <herramienta>');
    return 1;
  }
  try {
    log(await installTool(name, options));
    return 0;
  } catch (cause) {
    error(cause instanceof ToolError ? cause.message : `no se pudo instalar ${name}: ${cause}`);
    return 1;
  }
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
