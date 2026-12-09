/**
 * Exclusión entre procesos para crear la clave maestra. El Administrador de credenciales no ofrece
 * «escribir solo si no existe», así que dos `keys init` a la vez podían leer «no hay clave» los dos y
 * escribir cada uno la suya. El bloqueo es un archivo creado con `wx` (falla si ya existe).
 *
 * Un bloqueo solo se rompe si el proceso que lo creó ya no existe. Un `keys init` dura milisegundos,
 * así que esperar unos segundos basta; si no llega el turno, se falla sin tocar la clave.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';

import { KeyUnavailableError } from './key-provider.js';

export type WithLock = <T>(work: () => Promise<T>) => Promise<T>;

export interface FileLockOptions {
  /** Cuánto esperar el turno antes de rendirse. */
  timeoutMs?: number;
  pollMs?: number;
  /** Un archivo sin contenido legible se considera abandonado pasado este tiempo. */
  unreadableAfterMs?: number;
  isProcessAlive?: (pid: number) => boolean;
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: existe, pero es de otro usuario.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function readOwner(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (code(error) === 'ENOENT') return null;
    throw error;
  }
}

export function fileLock(path: string, options: FileLockOptions = {}): WithLock {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const pollMs = options.pollMs ?? 50;
  const unreadableAfterMs = options.unreadableAfterMs ?? 10_000;
  const alive = options.isProcessAlive ?? isProcessAlive;

  /** ¿Se puede retirar el bloqueo que vemos? Solo si su dueño ya no existe. */
  function abandoned(owner: string): boolean {
    const pid = Number(/^(\d+):/.exec(owner)?.[1]);
    if (Number.isInteger(pid) && pid > 0) return !alive(pid);
    // Recién creado y aún sin escribir: se espera, salvo que lleve mucho tiempo así.
    try {
      return Date.now() - statSync(path).mtimeMs > unreadableAfterMs;
    } catch {
      return false;
    }
  }

  async function acquire(): Promise<string> {
    const mine = `${process.pid}:${randomBytes(8).toString('hex')}`;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        writeFileSync(path, mine, { flag: 'wx', mode: 0o600 });
        return mine;
      } catch (error) {
        if (code(error) !== 'EEXIST') {
          throw new KeyUnavailableError('no se pudo crear el bloqueo de la clave maestra');
        }
      }
      try {
        const owner = readOwner(path);
        // Se vuelve a leer justo antes de borrar: solo se retira lo que se vio abandonado.
        if (owner !== null && abandoned(owner) && readOwner(path) === owner) unlinkSync(path);
      } catch {
        // Otro proceso lo retiró o lo tomó entre medias: se reintenta.
      }
      if (Date.now() >= deadline) {
        throw new KeyUnavailableError(
          'otra ejecución de keys init sigue en curso; no se cambió la clave',
        );
      }
      await sleep(pollMs);
    }
  }

  function release(mine: string): void {
    try {
      // Nunca se borra el bloqueo de otro.
      if (readOwner(path) === mine) unlinkSync(path);
    } catch {
      // Ya no está.
    }
  }

  return async (work) => {
    const mine = await acquire();
    try {
      return await work();
    } finally {
      release(mine);
    }
  };
}
