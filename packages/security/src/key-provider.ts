/** Puerto de la clave maestra (plan §8.5). */
import { randomBytes } from 'node:crypto';

export const MASTER_KEY_BYTES = 32;

export type KeyBackend = 'memory' | 'dpapi';

export interface KeyProvider {
  readonly backend: KeyBackend;
  /** Devuelve la clave de 32 bytes o lanza `KeyUnavailableError`. */
  getKey(): Promise<Buffer>;
  /** Crea la clave si falta. Nunca sobrescribe una que ya existe. */
  init(): Promise<'creada' | 'existente'>;
}

/** El motivo es texto fijo: nunca incluye la clave ni el error del sistema. */
export class KeyUnavailableError extends Error {
  constructor(reason: string) {
    super(`clave maestra no disponible: ${reason}`);
    this.name = 'KeyUnavailableError';
  }
}

/** Solo para la demo y las pruebas: la clave desaparece con el proceso. */
export class MemoryKeyProvider implements KeyProvider {
  readonly backend = 'memory';
  #key: Buffer | undefined;

  async getKey(): Promise<Buffer> {
    if (!this.#key) throw new KeyUnavailableError('no se ha creado');
    return Buffer.from(this.#key);
  }

  async init(): Promise<'creada' | 'existente'> {
    if (this.#key) return 'existente';
    this.#key = randomBytes(MASTER_KEY_BYTES);
    return 'creada';
  }
}
