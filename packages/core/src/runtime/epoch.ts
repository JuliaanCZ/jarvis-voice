/** Cuándo empieza una época de ejecución (plan §5.4.1). */

export type EpochReason = 'arranque' | 'suspension' | 'red';

export interface Epoch {
  id: string;
  startedAt: number;
  reason: EpochReason;
}

export const TICK_MS = 5_000;
export const SUSPENSION_GAP_MS = 30_000;
export const NETWORK_WINDOW_MS = 60_000;

/** El reloj de pared avanzó más de 30 s entre dos observaciones: el equipo estuvo suspendido. */
export class SuspensionDetector {
  constructor(private last: number) {}

  observe(now: number): boolean {
    const jumped = now - this.last > SUSPENSION_GAP_MS;
    this.last = now;
    return jumped;
  }
}

/** Dos fallos de red consecutivos en 60 s cuentan como una desconexión. */
export class NetworkMonitor {
  private failedAt: number | null = null;

  fail(now: number): boolean {
    const second = this.failedAt !== null && now - this.failedAt <= NETWORK_WINDOW_MS;
    this.failedAt = second ? null : now;
    return second;
  }

  succeed(): void {
    this.failedAt = null;
  }
}
