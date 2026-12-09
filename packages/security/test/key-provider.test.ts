import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { fileLock } from '../src/init-lock.js';
import { KeyUnavailableError, MemoryKeyProvider } from '../src/key-provider.js';
import {
  WindowsKeyProvider,
  type CredentialEntry,
  type WindowsKeyEnvironment,
} from '../src/windows-key-provider.js';

/** Almacén simulado: estas pruebas nunca tocan el de Windows. */
function fakeWindows(options: { listed?: boolean } = {}) {
  let stored: Buffer | null = null;
  const entry: CredentialEntry = {
    getSecret: vi.fn(() => stored && [...stored]),
    setSecret: vi.fn((secret: Uint8Array) => {
      stored = Buffer.from(secret);
    }),
    deleteCredential: vi.fn(() => {
      stored = null;
      return true;
    }),
  };
  const environment: WindowsKeyEnvironment = {
    platform: 'win32',
    openEntry: vi.fn(async () => entry),
    withInitLock: (work) => work(),
    listCredentials: () =>
      stored && options.listed !== false
        ? '    Destino: LegacyGeneric:target=clave-maestra.jarvis\r\n'
        : '* NINGUNO *\r\n',
  };
  return { entry, environment, provider: new WindowsKeyProvider(environment) };
}

describe('MemoryKeyProvider', () => {
  it('sin crear la clave, la rechaza; creada, no cambia', async () => {
    const provider = new MemoryKeyProvider();
    await expect(provider.getKey()).rejects.toThrow(KeyUnavailableError);
    expect(await provider.init()).toBe('creada');
    const key = await provider.getKey();
    expect(key).toHaveLength(32);
    expect(await provider.init()).toBe('existente');
    expect(await provider.getKey()).toEqual(key);
  });
});

describe('WindowsKeyProvider', () => {
  it('crea una vez y nunca sobrescribe', async () => {
    const { entry, provider } = fakeWindows();
    await expect(provider.getKey()).rejects.toThrow('falta');
    expect(await provider.init()).toBe('creada');
    const key = await provider.getKey();
    expect(await provider.init()).toBe('existente');
    expect(await provider.getKey()).toEqual(key);
    expect(entry.setSecret).toHaveBeenCalledTimes(1);
  });

  it('si la clave no figura en el Administrador de credenciales, la retira y falla', async () => {
    const { entry, provider } = fakeWindows({ listed: false });
    await expect(provider.init()).rejects.toThrow('no figura');
    expect(entry.deleteCredential).toHaveBeenCalled();
    await expect(provider.getKey()).rejects.toThrow('falta');
  });

  it('no usa una clave existente sin el respaldo comprobado', async () => {
    const { environment, provider } = fakeWindows();
    await provider.init();
    environment.listCredentials = () => 'Destino: clave-maestra.jarvis';
    await expect(provider.getKey()).rejects.toThrow('no figura');
    await expect(provider.init()).rejects.toThrow('no figura');
  });

  it('si no puede leer, no escribe encima', async () => {
    const { entry, provider } = fakeWindows();
    vi.mocked(entry.getSecret).mockImplementation(() => {
      throw new Error('detalle del sistema');
    });
    await expect(provider.init()).rejects.toThrow('clave maestra no disponible: no se pudo leer');
    expect(entry.setSecret).not.toHaveBeenCalled();
  });

  it('rechaza un tamaño inesperado y los fallos del almacén', async () => {
    const short = fakeWindows();
    vi.mocked(short.entry.getSecret).mockReturnValue([1, 2, 3]);
    await expect(short.provider.getKey()).rejects.toThrow('tamaño inesperado');

    const closed = fakeWindows();
    closed.environment.openEntry = async () => {
      throw new Error('no carga');
    };
    await expect(closed.provider.getKey()).rejects.toThrow('no se pudo abrir');

    const mismatch = fakeWindows();
    vi.mocked(mismatch.entry.setSecret).mockImplementation(() => undefined);
    await expect(mismatch.provider.init()).rejects.toThrow('no coincide');
  });

  it('fuera de Windows no carga el módulo', async () => {
    const { environment } = fakeWindows();
    const provider = new WindowsKeyProvider({ ...environment, platform: 'linux' });
    await expect(provider.getKey()).rejects.toThrow('solo funciona en Windows');
    await expect(provider.init()).rejects.toThrow(KeyUnavailableError);
    expect(environment.openEntry).not.toHaveBeenCalled();
  });
});

describe('WindowsKeyProvider: escritura ajena durante init', () => {
  const LISTED = '  Destino: LegacyGeneric:target=clave-maestra.jarvis\r\n';

  it('si otra ejecución escribe su clave, se respeta y no se borra', async () => {
    const { entry, environment, provider } = fakeWindows();
    environment.listCredentials = () => LISTED;
    const theirs = Buffer.alloc(32, 7);
    // Tras nuestra escritura, alguien (sin pasar por el bloqueo) deja otra clave.
    vi.mocked(entry.setSecret).mockImplementationOnce(() => {
      vi.mocked(entry.getSecret).mockReturnValue([...theirs]);
    });
    expect(await provider.init()).toBe('existente');
    expect(entry.deleteCredential).not.toHaveBeenCalled();
  });

  it('si falla la comprobación, retira solo la credencial que escribió él', async () => {
    const { entry, environment, provider } = fakeWindows();
    environment.listCredentials = () => '* NINGUNO *';
    await expect(provider.init()).rejects.toThrow('no figura');
    expect(entry.deleteCredential).toHaveBeenCalledTimes(1);
  });

  it('si falla la comprobación y lo guardado es de otro, no lo borra', async () => {
    const { entry, environment, provider } = fakeWindows();
    environment.listCredentials = () => '* NINGUNO *';
    vi.mocked(entry.getSecret)
      .mockReturnValueOnce(null)
      .mockReturnValue([...Buffer.alloc(32, 9)]);
    await expect(provider.init()).rejects.toThrow('no figura');
    expect(entry.deleteCredential).not.toHaveBeenCalled();
  });

  it('si no puede releer lo guardado, no borra a ciegas', async () => {
    const { entry, provider } = fakeWindows();
    vi.mocked(entry.getSecret)
      .mockReturnValueOnce(null)
      .mockImplementation(() => {
        throw new Error('detalle del sistema');
      });
    await expect(provider.init()).rejects.toThrow('no se pudo leer');
    expect(entry.deleteCredential).not.toHaveBeenCalled();
  });
});

describe('WindowsKeyProvider: bloqueo abandonado', () => {
  it.each([
    ['sin clave previa', false],
    ['con una clave ya creada', true],
  ])('%s: init falla y deja intactos el archivo y la credencial', async (_, withKey) => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis abandonado '));
    try {
      const path = join(dir, 'init.lock');
      writeFileSync(path, '999999:viejo');
      const old = new Date(Date.now() - 60_000);
      utimesSync(path, old, old);
      const lockBefore = statSync(path).mtimeMs;

      const { entry, environment, provider: setup } = fakeWindows();
      let key: Buffer | undefined;
      if (withKey) {
        await setup.init();
        key = await setup.getKey();
      }
      vi.mocked(entry.getSecret).mockClear();
      vi.mocked(entry.setSecret).mockClear();
      vi.mocked(entry.deleteCredential).mockClear();

      const provider = new WindowsKeyProvider({
        ...environment,
        withInitLock: fileLock(path, { pollMs: 5, timeoutMs: 100 }),
      });
      await expect(provider.init()).rejects.toThrow(
        /clave maestra no disponible: otra ejecución de keys init sigue en curso o quedó un bloqueo abandonado/,
      );

      // Con el bloqueo ocupado no se llega a abrir la credencial.
      expect(entry.getSecret).not.toHaveBeenCalled();
      expect(entry.setSecret).not.toHaveBeenCalled();
      expect(entry.deleteCredential).not.toHaveBeenCalled();
      // El archivo, igual que estaba.
      expect(readFileSync(path, 'utf8')).toBe('999999:viejo');
      expect(statSync(path).mtimeMs).toBe(lockBefore);
      // La credencial, igual que estaba: la misma clave, o ninguna.
      if (key) expect(await setup.getKey()).toEqual(key);
      else await expect(setup.getKey()).rejects.toThrow('falta');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
