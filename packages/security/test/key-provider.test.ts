import { describe, expect, it, vi } from 'vitest';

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
