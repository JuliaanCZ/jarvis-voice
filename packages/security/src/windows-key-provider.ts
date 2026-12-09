/**
 * Clave maestra en el Administrador de credenciales de Windows, mediante `@napi-rs/keyring`
 * (credencial genérica, protegida por Windows para el usuario actual). El módulo nativo se carga
 * solo al usarlo. Antes de confiar en la clave se comprueba, con `cmdkey`, que de verdad está en
 * ese almacén y no en uno en memoria de la librería.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fileLock, type WithLock } from './init-lock.js';
import { KeyUnavailableError, MASTER_KEY_BYTES, type KeyProvider } from './key-provider.js';

export const CREDENTIAL_SERVICE = 'jarvis';
export const CREDENTIAL_ACCOUNT = 'clave-maestra';
/** Así nombra el destino la librería: `cuenta.servicio`. */
const CREDENTIAL_TARGET = `${CREDENTIAL_ACCOUNT}.${CREDENTIAL_SERVICE}`;

export interface CredentialEntry {
  getSecret(): ArrayLike<number> | null;
  setSecret(secret: Uint8Array): void;
  deleteCredential(): boolean;
}

export interface WindowsKeyEnvironment {
  platform: NodeJS.Platform;
  openEntry(service: string, account: string): Promise<CredentialEntry>;
  /** Salida de `cmdkey /list`. */
  listCredentials(): string;
  /** Exclusión entre procesos: dos `keys init` a la vez no pueden crear la clave los dos. */
  withInitLock: WithLock;
}

const systemEnvironment: WindowsKeyEnvironment = {
  platform: process.platform,
  async openEntry(service, account) {
    const { Entry } = await import('@napi-rs/keyring');
    return new Entry(service, account);
  },
  listCredentials() {
    // Ruta completa para que no se ejecute otro cmdkey que esté antes en el PATH.
    const cmdkey = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmdkey.exe');
    return execFileSync(cmdkey, ['/list'], { encoding: 'latin1', windowsHide: true });
  },
  // %TEMP% es de cada usuario de Windows: el bloqueo no cruza cuentas.
  withInitLock: (work) => fileLock(join(tmpdir(), 'jarvis-clave-maestra.lock'))(work),
};

export class WindowsKeyProvider implements KeyProvider {
  readonly backend = 'dpapi';

  constructor(private readonly environment: WindowsKeyEnvironment = systemEnvironment) {}

  async getKey(): Promise<Buffer> {
    const key = this.#read(await this.#entry());
    if (!key) throw new KeyUnavailableError('falta: ejecuta jarvis keys init --backend dpapi');
    this.#checkBacking();
    return key;
  }

  async init(): Promise<'creada' | 'existente'> {
    const entry = await this.#entry();
    // Leer y escribir no es atómico: sin el bloqueo, dos ejecuciones a la vez leerían «no hay clave»
    // las dos y la segunda sobrescribiría a la primera.
    return this.environment.withInitLock(async () => this.#create(entry));
  }

  #create(entry: CredentialEntry): 'creada' | 'existente' {
    // Si la lectura falla se lanza el error: escribir encima borraría los datos cifrados.
    if (this.#read(entry)) {
      this.#checkBacking();
      return 'existente';
    }
    const key = randomBytes(MASTER_KEY_BYTES);
    this.#attempt('no se pudo guardar', () => entry.setSecret(key));
    try {
      const stored = this.#read(entry);
      if (!stored?.equals(key)) {
        if (stored) {
          // Alguien escribió otra clave sin pasar por el bloqueo: es suya, no se toca.
          this.#checkBacking();
          return 'existente';
        }
        throw new KeyUnavailableError('lo guardado no coincide');
      }
      this.#checkBacking();
    } catch (error) {
      this.#removeIfOurs(entry, key);
      throw error;
    }
    return 'creada';
  }

  /** Retira la credencial fallida, pero solo si es la que acabamos de escribir. */
  #removeIfOurs(entry: CredentialEntry, key: Buffer): void {
    let current: Buffer | null;
    try {
      current = this.#read(entry);
    } catch {
      return; // Sin poder leerla no se sabe de quién es: no se borra.
    }
    if (current?.equals(key)) {
      this.#attempt('no se pudo retirar la credencial fallida', () => entry.deleteCredential());
    }
  }

  async #entry(): Promise<CredentialEntry> {
    if (this.environment.platform !== 'win32') {
      throw new KeyUnavailableError('el backend dpapi solo funciona en Windows');
    }
    try {
      return await this.environment.openEntry(CREDENTIAL_SERVICE, CREDENTIAL_ACCOUNT);
    } catch {
      throw new KeyUnavailableError('no se pudo abrir el almacén de credenciales');
    }
  }

  #read(entry: CredentialEntry): Buffer | null {
    const secret = this.#attempt('no se pudo leer', () => entry.getSecret());
    if (secret === null) return null;
    const key = Buffer.from(Array.from(secret));
    if (key.length !== MASTER_KEY_BYTES) throw new KeyUnavailableError('tamaño inesperado');
    return key;
  }

  #checkBacking(): void {
    const output = this.#attempt('no se pudo comprobar el almacén', () =>
      this.environment.listCredentials(),
    );
    // `LegacyGeneric:target=` no se traduce con el idioma de Windows.
    const expected = `LegacyGeneric:target=${CREDENTIAL_TARGET}`;
    if (!output.split(/\r?\n/).some((line) => line.trim().endsWith(expected))) {
      throw new KeyUnavailableError('no figura en el Administrador de credenciales de Windows');
    }
  }

  #attempt<T>(reason: string, action: () => T): T {
    try {
      return action();
    } catch {
      throw new KeyUnavailableError(reason);
    }
  }
}
