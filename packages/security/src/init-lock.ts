/**
 * Exclusión entre procesos para crear la clave maestra. El Administrador de credenciales no ofrece
 * «escribir solo si no existe», así que dos `keys init` a la vez podían leer «no hay clave» los dos y
 * escribir cada uno la suya. El bloqueo es un archivo creado con `wx` (falla si ya existe).
 *
 * Un `keys init` dura milisegundos, así que esperar unos segundos basta. Si el archivo sigue ahí
 * pasado el límite, se falla sin tocar nada: ni el archivo, ni la credencial. No hay recuperación
 * automática: decidir que un bloqueo está abandonado y retirarlo no se puede hacer sin que dos
 * procesos lleguen a la vez a la misma conclusión y uno borre el bloqueo recién creado por el otro.
 * Si quedó uno abandonado, lo retira la persona a mano (ver docs/setup/simulador.md).
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';

import { KeyUnavailableError } from './key-provider.js';

export type WithLock = <T>(work: () => Promise<T>) => Promise<T>;

export interface FileLockOptions {
  /** Cuánto esperar el turno antes de rendirse. */
  timeoutMs?: number;
  pollMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

export function fileLock(path: string, options: FileLockOptions = {}): WithLock {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const pollMs = options.pollMs ?? 50;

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
      if (Date.now() >= deadline) {
        throw new KeyUnavailableError(
          `otra ejecución de keys init sigue en curso o quedó un bloqueo abandonado; no se cambió la clave ni el bloqueo. Si no hay ninguna en marcha, cierra todas y borra ${path} a mano`,
        );
      }
      await sleep(pollMs);
    }
  }

  function release(mine: string): void {
    try {
      // Solo se borra el bloqueo propio.
      if (readFileSync(path, 'utf8') === mine) unlinkSync(path);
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
