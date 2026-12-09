/**
 * Exclusión entre procesos para crear la clave maestra. El Administrador de credenciales no ofrece
 * «escribir solo si no existe», así que dos `keys init` a la vez podían leer «no hay clave» los dos y
 * escribir cada uno la suya. El bloqueo es un archivo creado con `wx` (falla si ya existe).
 *
 * Un bloqueo solo se retira si el proceso que lo creó ya no existe. Un `keys init` dura milisegundos,
 * así que esperar unos segundos basta; si no llega el turno, se falla sin tocar la clave.
 *
 * Retirar un bloqueo abandonado no puede hacerse con «mirar y borrar»: entre mirar y borrar, otro
 * proceso puede haber retirado el mismo bloqueo y haber creado el suyo, y se borraría un bloqueo
 * vivo. Por eso se aparta con `rename` (atómico: solo uno lo consigue) y se comprueba qué se apartó.
 * Si no era el abandonado que se vio, no se puede garantizar la exclusión: se devuelve a su sitio y
 * se falla sin tocar la clave.
 */
import { randomBytes } from 'node:crypto';
import { linkSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';

import { KeyUnavailableError } from './key-provider.js';

export type WithLock = <T>(work: () => Promise<T>) => Promise<T>;

export interface FileLockOptions {
  /** Cuánto esperar el turno antes de rendirse. */
  timeoutMs?: number;
  pollMs?: number;
  /** Un archivo sin contenido legible se considera abandonado pasado este tiempo. */
  unreadableAfterMs?: number;
  isProcessAlive?: (pid: number) => boolean;
  /** Solo para pruebas: se llama justo antes de apartar un bloqueo abandonado. */
  beforeRetire?: () => void;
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

/** Lo que se vio del bloqueo: su contenido y su fecha, que lo identifican. */
interface Seen {
  owner: string;
  mtimeMs: number;
}

function observe(path: string): Seen | null {
  try {
    return { owner: readFileSync(path, 'utf8'), mtimeMs: statSync(path).mtimeMs };
  } catch (error) {
    if (code(error) === 'ENOENT') return null;
    throw new KeyUnavailableError('no se pudo leer el bloqueo de la clave maestra');
  }
}

const same = (a: Seen | null, b: Seen | null) =>
  a !== null && b !== null && a.owner === b.owner && a.mtimeMs === b.mtimeMs;

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Ya no está.
  }
}

export function fileLock(path: string, options: FileLockOptions = {}): WithLock {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const pollMs = options.pollMs ?? 50;
  const unreadableAfterMs = options.unreadableAfterMs ?? 10_000;
  const alive = options.isProcessAlive ?? isProcessAlive;

  const hint = `si no hay otro keys init en marcha, borra ${path} y vuelve a intentarlo`;

  /** ¿Se puede retirar el bloqueo que vemos? Solo si su dueño ya no existe. */
  function abandoned(seen: Seen): boolean {
    const pid = Number(/^(\d+):/.exec(seen.owner)?.[1]);
    if (Number.isInteger(pid) && pid > 0) return !alive(pid);
    // Recién creado y aún sin escribir: se espera, salvo que lleve mucho tiempo así.
    return Date.now() - seen.mtimeMs > unreadableAfterMs;
  }

  /**
   * Retira el bloqueo abandonado `seen`. Vuelve sin más si ya no estaba (alguien lo retiró antes);
   * falla si lo que se apartó no era ese bloqueo.
   */
  function retire(seen: Seen): void {
    if (!same(observe(path), seen)) return;
    options.beforeRetire?.();
    const apartado = `${path}.retirado-${randomBytes(6).toString('hex')}`;
    try {
      renameSync(path, apartado);
    } catch {
      return; // Ya no estaba: se reintenta.
    }
    if (same(observe(apartado), seen)) {
      removeQuietly(apartado);
      return;
    }
    // Se apartó el bloqueo de otro proceso que acababa de crearlo. Se devuelve si el sitio sigue
    // libre (`link` no sobrescribe), pero ya no se puede asegurar que nadie más entró.
    try {
      linkSync(apartado, path);
    } catch {
      // El sitio ya lo ocupa otro bloqueo.
    }
    removeQuietly(apartado);
    throw new KeyUnavailableError(
      `no se pudo recuperar con seguridad el bloqueo de keys init (otra ejecución lo estaba tomando); no se cambió la clave. Vuelve a intentarlo; ${hint}`,
    );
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
      const seen = observe(path);
      if (seen !== null && abandoned(seen)) retire(seen);
      if (Date.now() >= deadline) {
        throw new KeyUnavailableError(
          `otra ejecución de keys init sigue en curso; no se cambió la clave (${hint})`,
        );
      }
      await sleep(pollMs);
    }
  }

  function release(mine: string): void {
    try {
      // Nunca se borra el bloqueo de otro.
      if (observe(path)?.owner === mine) unlinkSync(path);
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
