import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { main, tarCommand } from '../scripts/tools/fetch-tool.mjs';
import { runGitleaks, UNAVAILABLE } from '../scripts/tools/gitleaks.mjs';

const PLATFORM = 'linux-x64';
const URL_OK = 'https://github.com/example/tool/releases/download/v1/tool.tar.gz';
const CONTENT = 'ejecutable de prueba';
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

let root: string;
let archive: Buffer;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jarvis tools '));
  const source = join(root, 'fuente');
  mkdirSync(source);
  writeFileSync(join(source, 'gitleaks'), CONTENT);
  writeFileSync(join(source, 'LEEME'), 'no se instala');
  const packed = join(root, 'tool.tar.gz');
  const tar = spawnSync(tarCommand(), ['-czf', packed, '-C', source, 'gitleaks', 'LEEME']);
  expect(tar.status).toBe(0);
  archive = readFileSync(packed);
  writeLock();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeLock(entry: Record<string, string> = {}) {
  const lock = {
    gitleaks: {
      version: '1.0.0',
      platforms: {
        [PLATFORM]: {
          url: URL_OK,
          format: 'archive',
          archiveSha256: hash(archive),
          executable: 'gitleaks',
          executableSha256: hash(CONTENT),
          ...entry,
        },
      },
    },
  };
  writeFileSync(join(root, 'tools.lock.json'), JSON.stringify(lock));
}

const ok = (body: Buffer | string) => new Response(new Uint8Array(Buffer.from(body)));
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

async function install(options: Record<string, unknown> = {}) {
  const log: string[] = [];
  const errors: string[] = [];
  const fetchImpl = vi.fn(async () => ok(archive));
  const code = await main(['gitleaks'], {
    root,
    platform: PLATFORM,
    fetchImpl,
    log: (line: string) => log.push(line),
    error: (line: string) => errors.push(line),
    ...options,
  });
  return { code, log, errors, fetchImpl };
}

/** Todos los archivos que quedan dentro de .tools/. */
function installed(): string[] {
  const tools = join(root, '.tools');
  if (!existsSync(tools)) return [];
  return readdirSync(tools, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => entry.name);
}
const entries = () => {
  const tools = join(root, '.tools');
  return existsSync(tools) ? readdirSync(tools) : [];
};
const executable = () => join(root, '.tools', 'gitleaks', '1.0.0', 'gitleaks');

function fakeSpawn() {
  return vi.fn(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('exit', 0));
    return child;
  });
}

async function gitleaks() {
  const spawnImpl = fakeSpawn();
  const errors: string[] = [];
  const code = await runGitleaks(['version'], {
    root,
    platform: PLATFORM,
    spawnImpl,
    error: (line: string) => errors.push(line),
  });
  return { code, errors, spawnImpl };
}

describe('fetch-tool', () => {
  it('extrae un paquete correcto sin dejar la descarga ni marcadores', async () => {
    const result = await install();
    expect(result.code).toBe(0);
    expect(result.log.at(-1)).toBe(executable());
    expect(readFileSync(executable(), 'utf8')).toBe(CONTENT);
    expect(installed()).toEqual(['gitleaks']);
    expect(entries()).toEqual(['gitleaks']);
  });

  it('instala un binario suelto sin llamar a tar y sin otra copia', async () => {
    writeLock({
      format: 'binary',
      archiveSha256: hash(CONTENT),
      executableSha256: hash(CONTENT),
    });
    const extractImpl = vi.fn();
    const result = await install({ fetchImpl: async () => ok(CONTENT), extractImpl });
    expect(result.code).toBe(0);
    expect(extractImpl).not.toHaveBeenCalled();
    expect(readFileSync(executable(), 'utf8')).toBe(CONTENT);
    expect(installed()).toEqual(['gitleaks']);
  });

  it('con una suma incorrecta sale con 1 y no deja nada', async () => {
    const result = await install({ fetchImpl: async () => ok('otra cosa') });
    expect(result.code).toBe(1);
    expect(result.errors).toEqual(['suma SHA-256 incorrecta para gitleaks 1.0.0']);
    expect(entries()).toEqual([]);
  });

  it('con un ejecutable distinto del esperado sale con 1 y no deja nada', async () => {
    writeLock({ executableSha256: hash('otro ejecutable') });
    const result = await install();
    expect(result.code).toBe(1);
    expect(result.errors).toEqual(['suma SHA-256 del ejecutable incorrecta para gitleaks 1.0.0']);
    expect(entries()).toEqual([]);
  });

  it('rechaza una plataforma sin entrada', async () => {
    const result = await install({ platform: 'sunos-x64' });
    expect(result.code).toBe(1);
    expect(result.errors).toEqual(['plataforma no soportada: sunos-x64']);
  });

  it('no pide una URL que no es de GitHub', async () => {
    writeLock({ url: 'https://example.com/tool.tar.gz' });
    const result = await install();
    expect(result.code).toBe(1);
    expect(result.fetchImpl).not.toHaveBeenCalled();
  });

  it('aborta una redirección fuera de GitHub sin visitarla', async () => {
    const fetchImpl = vi.fn(async () => redirect('https://example.com/robado'));
    const result = await install({ fetchImpl });
    expect(result.code).toBe(1);
    expect(result.errors).toEqual(['redirección fuera de GitHub']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(entries()).toEqual([]);
  });

  it('sigue una redirección a los archivos de GitHub', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(redirect('https://release-assets.githubusercontent.com/x'))
      .mockResolvedValueOnce(ok(archive));
    expect((await install({ fetchImpl })).code).toBe(0);
  });

  it('informa un fallo HTTP o de red', async () => {
    const http = await install({ fetchImpl: async () => new Response('', { status: 404 }) });
    expect(http.errors).toEqual(['descarga fallida: HTTP 404']);
    const network = await install({
      fetchImpl: async () => {
        throw new Error('sin red');
      },
    });
    expect(network.code).toBe(1);
    expect(entries()).toEqual([]);
  });

  it('reutiliza la caché correcta sin descargar', async () => {
    await install();
    const again = await install();
    expect(again.code).toBe(0);
    expect(again.fetchImpl).not.toHaveBeenCalled();
  });

  it('no reutiliza una caché alterada: vuelve a descargar', async () => {
    await install();
    writeFileSync(executable(), 'alterado');
    const again = await install();
    expect(again.code).toBe(0);
    expect(again.fetchImpl).toHaveBeenCalledTimes(1);
    expect(readFileSync(executable(), 'utf8')).toBe(CONTENT);
  });

  it('rechaza un lockfile que apunta fuera de .tools/', async () => {
    writeLock({ executable: '../../../fuera' });
    const result = await install();
    expect(result.code).toBe(1);
    expect(result.fetchImpl).not.toHaveBeenCalled();
  });
});

describe('gitleaks del proyecto', () => {
  const expectBlocked = async () => {
    const result = await gitleaks();
    expect(result.code).toBe(2);
    expect(result.errors).toEqual([UNAVAILABLE]);
    expect(result.spawnImpl).not.toHaveBeenCalled();
  };

  it('ejecuta exactamente la ruta verificada', async () => {
    await install();
    const result = await gitleaks();
    expect(result.code).toBe(0);
    expect(result.spawnImpl).toHaveBeenCalledExactlyOnceWith(executable(), ['version'], {
      stdio: 'inherit',
    });
  });

  it('no ejecuta nada si no se ha descargado', async () => {
    await expectBlocked();
  });

  it('bloquea un byte cambiado aunque queden el paquete y un marcador intactos', async () => {
    await install();
    const directory = join(root, '.tools', 'gitleaks', '1.0.0');
    writeFileSync(join(directory, 'paquete.tar.gz'), archive);
    writeFileSync(join(directory, '.sha256'), hash(CONTENT));
    const bytes = readFileSync(executable());
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    writeFileSync(executable(), bytes);
    await expectBlocked();
  });

  it('bloquea un ejecutable sustituido con el mismo nombre y tamaño', async () => {
    await install();
    writeFileSync(executable(), 'x'.repeat(Buffer.byteLength(CONTENT)));
    await expectBlocked();
  });

  it('bloquea un enlace simbólico al original', async (context) => {
    await install();
    const original = join(root, 'original');
    renameSync(executable(), original);
    try {
      symlinkSync(original, executable(), 'file');
    } catch {
      context.skip('esta cuenta no puede crear enlaces simbólicos');
    }
    await expectBlocked();
  });
});

describe('ejecución a través de un enlace a la carpeta', () => {
  // Sin la comparación de rutas reales, el script no haría nada y saldría con 0.
  it.each([
    ['gitleaks.mjs', 2, UNAVAILABLE],
    ['fetch-tool.mjs', 1, 'uso: node scripts/tools/fetch-tool.mjs'],
  ])('%s sigue ejecutándose', (script, status, message) => {
    const real = join(root, 'real');
    const link = join(root, 'enlace');
    cpSync(fileURLToPath(new URL('../scripts/tools', import.meta.url)), join(real, 'tools'), {
      recursive: true,
    });
    symlinkSync(real, link, 'junction');
    const result = spawnSync(process.execPath, [join(link, 'tools', script)], {
      encoding: 'utf8',
    });
    expect(result.stderr).toContain(message);
    expect(result.status).toBe(status);
  });
});
