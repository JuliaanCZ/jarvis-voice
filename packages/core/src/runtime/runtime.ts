/** Épocas, vencimientos y envío de trabajos sobre el almacenamiento (plan §5.4.1). */
import { draftContent, type ProviderRef } from '../draft/draft.js';
import type { Job, JobStatus } from '../draft/job.js';
import type { AuditEvent, Store, StoreTransaction } from '../store/port.js';
import { DEFAULT_RETENTION, purge, type Retention } from '../store/purge.js';
import {
  acceptsResult,
  needsConfirmation,
  onNewEpoch,
  onTimeout,
  puedeEjecutar,
} from './authorization.js';
import type { Clock } from './clock.js';
import type { Fingerprint } from './fingerprint.js';
import { NetworkMonitor, SuspensionDetector, type EpochReason } from './epoch.js';

/** p persona, b borrador, t trabajo, a autorización, e época, l lease, c captura, i elemento, r propuesta, v aprobación, x acción. */
export type IdKind = 'p' | 'b' | 't' | 'a' | 'e' | 'l' | 'c' | 'i' | 'r' | 'v' | 'x';

/** Lo que el núcleo necesita del exterior. */
export interface CoreDependencies {
  store: Store;
  clock: Clock;
  newId(kind: IdKind): string;
  /** Huella con clave; el núcleo nunca guarda identificadores externos en claro. */
  fingerprint: Fingerprint;
}

export interface ExecutionRequest {
  jobId: string;
  idempotencyKey: string;
  provider: ProviderRef;
  attempt: number;
  content: string;
}

export type ExecutionResult = 'hecho' | 'fallido' | 'cupo_agotado';

/** En PR-2 solo existe un ejecutor de prueba que no actúa fuera del proceso. */
export interface Executor {
  ejecutar(request: ExecutionRequest): Promise<ExecutionResult>;
}

export interface RuntimeOptions {
  jobTimeoutMs?: number;
  retention?: Retention;
  /**
   * ¿Sigue habilitada esa vía y ese perfil? Se mira al tomar un trabajo, justo antes de enviarlo:
   * si ya no, el pedido queda detenido y esperando confirmación; nunca se manda a otra vía. Sin
   * esta función no se comprueba (solo pruebas del núcleo).
   */
  providerEnabled?(provider: ProviderRef): boolean;
}

/** El motivo con el que queda detenido un pedido cuya vía dejó de estar habilitada. */
export const PROVIDER_DISABLED = 'proveedor_deshabilitado';

/**
 * Un pedido que espera confirmación mientras hay que aclarar el proveedor (una mención deshabilitada
 * o ambigua): no se lee ni se confirma hasta que la persona vuelva a elegir de forma explícita.
 */
export const PROVIDER_UNCLEAR = 'proveedor_sin_aclarar';

const PURGE_EVERY_MS = 3_600_000;

const EVENT_FOR: Partial<Record<JobStatus, AuditEvent>> = {
  requiere_confirmacion: 'trabajo_pendiente',
  interrumpido: 'trabajo_interrumpido',
  hecho: 'trabajo_hecho',
  fallido: 'trabajo_fallido',
  cupo_agotado: 'trabajo_fallido',
};

export class Runtime {
  #suspension: SuspensionDetector | null = null;
  #network = new NetworkMonitor();
  #purgedAt = 0;

  constructor(
    private readonly deps: CoreDependencies,
    private readonly options: RuntimeOptions = {},
  ) {}

  /** Hasta que `arrancar` termine no se atienden solicitudes. */
  get listo(): boolean {
    return this.#suspension !== null;
  }

  async arrancar(): Promise<void> {
    await this.#newEpoch('arranque');
    await this.#maintain();
    this.#suspension = new SuspensionDetector(this.deps.clock.now());
  }

  /** Se llama cada 5 s y antes de cada operación. Devuelve `true` si empezó una época. */
  async observarReloj(): Promise<boolean> {
    const jumped = this.#suspension?.observe(this.deps.clock.now()) ?? false;
    if (jumped) await this.#newEpoch('suspension');
    return jumped;
  }

  async tick(): Promise<void> {
    await this.observarReloj();
    await this.#maintain();
  }

  async falloDeRed(): Promise<boolean> {
    const lost = this.#network.fail(this.deps.clock.now());
    if (lost) await this.#newEpoch('red');
    return lost;
  }

  exitoDeRed(): void {
    this.#network.succeed();
  }

  async #newEpoch(reason: EpochReason): Promise<void> {
    const { store, clock, newId } = this.deps;
    await store.transaction((tx) => {
      const now = clock.now();
      const id = newId('e');
      tx.insertEpoch({ id, startedAt: now, reason });
      tx.audit({ at: now, event: 'epoca_nueva', draftId: null, jobId: null, code: reason });
      for (const job of tx.listJobs()) this.#apply(tx, onNewEpoch(job, id, now));
    });
  }

  /** Vencimientos de cola y de leases, y purga horaria. */
  async #maintain(): Promise<void> {
    const { store, clock } = this.deps;
    await store.transaction((tx) => {
      const now = clock.now();
      for (const job of tx.listJobs()) {
        this.#apply(tx, onTimeout(job, now) ?? this.#stoppedProvider(job, now));
      }
      if (now - this.#purgedAt >= PURGE_EVERY_MS) {
        purge(tx, now, this.options.retention ?? DEFAULT_RETENTION);
        this.#purgedAt = now;
      }
    });
  }

  /** Un pedido en cola cuya vía ya no está habilitada se detiene con un motivo explícito. */
  #stoppedProvider(job: Job, now: number): Job | null {
    const enabled = this.options.providerEnabled;
    if (job.status !== 'en_cola' || !enabled || enabled(job.provider)) return null;
    return needsConfirmation(job, PROVIDER_DISABLED, now);
  }

  #apply(tx: StoreTransaction, job: Job | null): void {
    if (!job) return;
    tx.updateJob(job);
    const event = EVENT_FOR[job.status];
    if (!event) return;
    tx.audit({
      at: job.updatedAt,
      event,
      draftId: job.draftId,
      jobId: job.id,
      code: job.errorCode,
    });
  }

  /** Envía los trabajos en cola, de uno en uno. Devuelve cuántos llegaron al ejecutor. */
  async despachar(executor: Executor): Promise<number> {
    let sent = 0;
    for (;;) {
      await this.tick();
      const claim = await this.#claim();
      if (claim === null) return sent;
      if (claim === 'descartado') continue;
      // Una suspensión entre la toma y el envío interrumpe el trabajo antes de que salga.
      if (!(await this.#stillHolds(claim.request.jobId, claim.leaseToken))) continue;

      let result: ExecutionResult;
      try {
        result = await executor.ejecutar(claim.request);
      } catch {
        result = 'fallido';
      }
      sent += 1;
      await this.#record(claim.request.jobId, claim.leaseToken, result);
    }
  }

  /** La autorización se comprueba y se consume en la transacción que marca `ejecutando`. */
  async #claim() {
    const { store, clock, newId, fingerprint } = this.deps;
    return store.transaction((tx) => {
      const jobs = tx.listJobs();
      if (jobs.some((job) => job.status === 'ejecutando')) return null;
      const job = jobs.find((candidate) => candidate.status === 'en_cola');
      if (!job) return null;

      const now = clock.now();
      // Antes de consumir nada: una vía deshabilitada no recibe el pedido ni lo recibe otra.
      const stopped = this.#stoppedProvider(job, now);
      if (stopped) {
        this.#apply(tx, stopped);
        return 'descartado' as const;
      }
      const authorization = tx.latestAuthorization(job.id);
      const decision = puedeEjecutar(authorization, { epoch: tx.currentEpoch()!.id, now });
      const draft = tx.getDraft(job.draftId);
      const content = draft ? draftContent(draft) : '';
      const unchanged =
        draft?.version === job.draftVersion &&
        content !== '' &&
        fingerprint('contenido', content) === authorization?.contentHash;

      if (!decision.ok || !unchanged) {
        const reason = decision.ok ? 'contenido_cambiado' : decision.reason;
        this.#apply(tx, needsConfirmation(job, reason, now));
        return 'descartado' as const;
      }

      const leaseToken = newId('l');
      tx.updateAuthorization({ ...authorization!, consumedAt: now });
      tx.updateJob({
        ...job,
        status: 'ejecutando',
        leaseToken,
        leaseUntil: now + (this.options.jobTimeoutMs ?? 600_000),
        updatedAt: now,
      });
      tx.audit({
        at: now,
        event: 'trabajo_enviado',
        draftId: job.draftId,
        jobId: job.id,
        code: null,
      });
      const request: ExecutionRequest = {
        jobId: job.id,
        idempotencyKey: job.idempotencyKey,
        provider: job.provider,
        attempt: job.attempt,
        content,
      };
      return { request, leaseToken };
    });
  }

  async #stillHolds(jobId: string, leaseToken: string): Promise<boolean> {
    await this.observarReloj();
    return this.deps.store.transaction((tx) => {
      const job = tx.getJob(jobId);
      return job !== undefined && acceptsResult(job, leaseToken);
    });
  }

  async #record(jobId: string, leaseToken: string, result: ExecutionResult): Promise<void> {
    await this.tick();
    const { store, clock } = this.deps;
    await store.transaction((tx) => {
      const job = tx.getJob(jobId)!;
      const now = clock.now();
      if (!acceptsResult(job, leaseToken)) {
        tx.audit({ at: now, event: 'resultado_tardio', draftId: job.draftId, jobId, code: null });
        return;
      }
      this.#apply(tx, {
        ...job,
        status: result,
        leaseToken: null,
        leaseUntil: null,
        updatedAt: now,
      });
    });
  }
}
