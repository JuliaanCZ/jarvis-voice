/**
 * Ejecución idempotente de las acciones de calendario (plan §5.4).
 *
 * El orden importa: la aprobación se comprueba y se consume en la misma transacción que marca la
 * acción `en_vuelo`; la llamada al calendario ocurre fuera de ella; el resultado se registra en
 * otra. Una caída entre las dos últimas deja la acción `en_vuelo` y la reconciliación (commit
 * siguiente) la resuelve consultando el calendario, nunca repitiendo a ciegas.
 */
import {
  CalendarAuthError,
  CalendarConflictError,
  CalendarNetworkError,
  CalendarRejectedError,
  CalendarTimeoutError,
  CalendarUncertainError,
  CalendarWriteRefusedError,
  isProposalEvent,
  toCalendarEvent,
  type CalendarEvent,
  type CalendarPort,
} from '../calendar/port.js';
import type { Approval, Proposal } from '../calendar/proposal.js';
import { puedeEjecutar } from '../runtime/authorization.js';
import type { Runtime, CoreDependencies } from '../runtime/runtime.js';
import type { AuditEvent, StoreTransaction } from '../store/port.js';
import { backoff, MAX_ATTEMPTS, type Action, type ActionStatus } from './action.js';

export interface OutboxOptions {
  /** Recordatorios de una entrega, en minutos antes (la configuración trae 1440 y 120). */
  deliveryReminders?: readonly number[];
  maxAttempts?: number;
  /**
   * ¿Atiende este proceso ese destino ahora? Lo que no atiende (otro calendario, o el acceso
   * detenido) se deja como está: ni se escribe ni se consulta ni se cambia de estado.
   */
  serves?(destination: string): boolean;
}

/** Límites de una pasada: la señal corta las esperas y detiene lo que todavía no empezó. */
export interface PassOptions {
  signal?: AbortSignal;
}

export const DEFAULT_REMINDERS = [1440, 120] as const;

const AUDIT_FOR: Partial<Record<ActionStatus, AuditEvent>> = {
  en_vuelo: 'accion_enviada',
  incierta: 'accion_incierta',
  hecha: 'accion_hecha',
  requiere_aprobacion: 'accion_requiere_aprobacion',
  cancelada_por_usuario: 'accion_cancelada_por_usuario',
  fallida: 'accion_fallida',
};

/** Lo que el calendario dice de un evento que debería existir. */
export type Lookup =
  | { kind: 'hecha' }
  | { kind: 'cancelada' }
  | { kind: 'ausente' }
  | { kind: 'conflicto' }
  | { kind: 'incierto' };

/** Qué estado deja cada respuesta del calendario; sin entrada, no se puede concluir nada. */
const RECONCILED: Partial<Record<Lookup['kind'], { status: ActionStatus; code: string | null }>> = {
  hecha: { status: 'hecha', code: null },
  cancelada: { status: 'cancelada_por_usuario', code: null },
  conflicto: { status: 'fallida', code: 'id_en_uso' },
  ausente: { status: 'requiere_aprobacion', code: 'no_ocurrio' },
};

export class Outbox {
  readonly #maxAttempts: number;

  constructor(
    private readonly deps: CoreDependencies,
    private readonly runtime: Runtime,
    private readonly calendar: CalendarPort,
    private readonly options: OutboxOptions = {},
  ) {
    this.#maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  }

  /**
   * Procesa las acciones a las que les toca, cada una como mucho una vez por llamada, de la más
   * antigua a la más reciente. Devuelve cuántas llegaron a hablar con el calendario.
   */
  async procesar(pass: PassOptions = {}): Promise<number> {
    await this.reconciliar(pass);
    const ids = await this.deps.store.transaction((tx) =>
      tx
        .listActions()
        .filter((action) => this.#due(action, this.deps.clock.now()) && this.#served(tx, action))
        .map((action) => action.id),
    );
    let contacted = 0;
    for (const id of ids) {
      // Agotado el tiempo no se empieza nada nuevo: queda para la siguiente pasada.
      if (pass.signal?.aborted) break;
      if (await this.#attempt(id, pass.signal)) contacted += 1;
    }
    return contacted;
  }

  #served(tx: StoreTransaction, action: Action): boolean {
    const { serves } = this.options;
    if (!serves) return true;
    const proposal = tx.getProposal(action.proposalId);
    return proposal !== undefined && proposal !== null && serves(proposal.destination);
  }

  /**
   * Reconciliación (§5.4.1): lo que pudo haberse hecho en otra época, o con un resultado que
   * nunca se supo, se verifica en el calendario y NO se ejecuta. Es de solo lectura: ninguna
   * autorización vieja produce una escritura.
   *
   * - `hecha` si el evento está con el hash de la propuesta;
   * - `cancelada_por_usuario` si está cancelado (nunca se recrea);
   * - `fallida` si el identificador es de otro contenido;
   * - `requiere_aprobacion` si no existe: pide otra aprobación sobre la misma propuesta e ID.
   *
   * Si el calendario no responde, nada cambia y se vuelve a intentar la verificación.
   */
  async reconciliar(pass: PassOptions = {}): Promise<number> {
    await this.runtime.tick();
    const { store } = this.deps;
    const targets = await store.transaction((tx) => {
      const epoch = tx.currentEpoch()!.id;
      return tx
        .listActions()
        .filter((action) => this.#unverified(tx, action, epoch) && this.#served(tx, action))
        .map((action) => ({ id: action.id, status: action.status }));
    });
    let resolved = 0;
    for (const { id, status } of targets) {
      if (pass.signal?.aborted) break;
      const snapshot = await store.transaction((tx) => {
        const action = tx.getAction(id)!;
        return { action, proposal: tx.getProposal(action.proposalId)! };
      });
      const found = await this.lookup(snapshot.action, snapshot.proposal, pass.signal);
      const verdict = RECONCILED[found.kind];
      if (!verdict) {
        // Sin respuesta del calendario: una acción dudosa sigue dudosa; una pendiente no cambia.
        if (status !== 'pendiente') {
          await this.#resolve(id, status, 'incierta', 'sin_red');
        }
        continue;
      }
      if (await this.#resolve(id, status, verdict.status, verdict.code)) resolved += 1;
    }
    return resolved;
  }

  /** Lo que ya no se puede dar por bueno sin mirar el calendario. */
  #unverified(tx: StoreTransaction, action: Action, epoch: string): boolean {
    switch (action.status) {
      case 'en_vuelo':
        return action.epoch !== epoch;
      case 'incierta':
        return action.epoch !== epoch || action.retryAt === null;
      case 'pendiente':
        return tx.getApproval(action.approvalId)?.epoch !== epoch;
      default:
        return false;
    }
  }

  /** Cambia el estado solo si nadie más lo cambió desde que se leyó. */
  async #resolve(
    actionId: string,
    from: ActionStatus,
    status: ActionStatus,
    code: string | null,
  ): Promise<boolean> {
    return this.deps.store.transaction((tx) => {
      const current = tx.getAction(actionId);
      if (!current || current.status !== from) return false;
      this.#move(tx, current, status, code, null);
      return true;
    });
  }

  #due(action: Action, now: number): boolean {
    if (action.status === 'pendiente') return true;
    return action.status === 'incierta' && action.retryAt !== null && action.retryAt <= now;
  }

  /** Un intento completo. `true` si se llamó al calendario. */
  async #attempt(actionId: string, signal?: AbortSignal): Promise<boolean> {
    const claim = await this.#claim(actionId);
    if (!claim) return false;

    if (claim.retry) {
      // Tras un fallo incierto se mira primero el calendario: puede que ya esté.
      const found = await this.lookup(claim.action, claim.proposal, signal);
      if (found.kind !== 'ausente') return this.#afterLookup(claim.action, found);
    }
    if (!claim.proposal.payload) {
      await this.#settle(actionId, 'fallida', 'sin_contenido');
      return false;
    }

    // La consulta de arriba pudo tardar: la autorización se vuelve a comprobar JUSTO antes de
    // escribir. Si el evento no existe y ya no vale, se pide otra confirmación sobre la misma
    // propuesta y el mismo identificador, y no se escribe nada.
    const refused = await this.#refusal(claim);
    if (refused) {
      await this.#settle(actionId, 'requiere_aprobacion', refused);
      return false;
    }

    const event = toCalendarEvent(claim.proposal.destination, claim.proposal.payload, {
      eventId: claim.action.eventId,
      proposalId: claim.proposal.id,
      payloadHash: claim.proposal.payloadHash,
      dedupe: claim.proposal.dedupeKey,
      deliveryReminders: this.options.deliveryReminders ?? DEFAULT_REMINDERS,
    });
    try {
      await this.calendar.insert(claim.proposal.destination, event, {
        ...(signal ? { signal } : {}),
        // Con un calendario remoto pasa tiempo entre aquí y el envío (renovar credenciales): la
        // autorización se mira otra vez en el último instante y, si ya no vale, no sale nada.
        beforeSend: () => this.#refusal(claim),
      });
    } catch (error) {
      if (error instanceof CalendarWriteRefusedError) {
        await this.#settle(actionId, 'requiere_aprobacion', error.reason);
        return false;
      }
      await this.#failed(claim.action, error, signal);
      return true;
    }
    this.runtime.exitoDeRed();
    await this.#settle(actionId, 'hecha', null);
    return true;
  }

  /**
   * `null` si todavía se puede escribir: sigue la época del reclamo y la aprobación sigue vigente.
   * Lee el reloj y la época en el momento de la llamada, después de cualquier espera anterior.
   */
  async #refusal(claim: { epoch: string; approval: Approval }): Promise<string | null> {
    await this.runtime.observarReloj();
    return this.deps.store.transaction((tx) => {
      const epoch = tx.currentEpoch()!.id;
      if (epoch !== claim.epoch) return 'cambio_de_epoca';
      // La aprobación ya está consumida por esta misma acción: se mira solo su vigencia.
      const approval = tx.getApproval(claim.approval.id);
      const decision = puedeEjecutar(approval && { ...approval, consumedAt: null }, {
        epoch,
        now: this.deps.clock.now(),
      });
      return decision.ok ? null : decision.reason;
    });
  }

  /**
   * Reclama la acción: comprueba la aprobación y la consume en la misma transacción que la marca
   * `en_vuelo`. En un reintento la aprobación ya está consumida por esta misma acción: se exige
   * que siga vigente y en la misma época, y que no se hayan agotado los intentos.
   */
  async #claim(actionId: string) {
    const { store, clock } = this.deps;
    return store.transaction((tx) => {
      const action = tx.getAction(actionId);
      const now = clock.now();
      if (!action || !this.#due(action, now)) return null;
      const approval = tx.getApproval(action.approvalId);
      const proposal = tx.getProposal(action.proposalId);
      const retry = action.status === 'incierta';
      const epoch = tx.currentEpoch()!.id;

      const grant = retry && approval ? { ...approval, consumedAt: null } : approval;
      const decision = puedeEjecutar(grant, { epoch, now });
      if (!approval || !proposal || !decision.ok || action.attempts >= this.#maxAttempts) {
        // Sin una autorización vigente nada se escribe; solo queda por verificar si un intento
        // anterior llegó a hacerlo (lo hace la reconciliación).
        const code = !decision.ok ? decision.reason : 'reintentos_agotados';
        this.#move(tx, action, retry ? 'incierta' : 'requiere_aprobacion', code, null);
        return null;
      }
      if (!retry) tx.updateApproval({ ...approval, consumedAt: now });
      const claimed = this.#move(tx, action, 'en_vuelo', null, null, {
        attempts: action.attempts + 1,
        epoch,
      });
      return { action: claimed, proposal, approval: approval as Approval, retry, epoch };
    });
  }

  async #failed(action: Action, error: unknown, signal?: AbortSignal): Promise<void> {
    if (error instanceof CalendarConflictError) {
      // Ya existe el identificador: puede ser el evento de un intento anterior.
      const found = await this.lookup(action, await this.#proposal(action), signal);
      await this.#afterLookup(action, found.kind === 'ausente' ? { kind: 'conflicto' } : found);
      return;
    }
    // Nada se aplicó: se pide otra aprobación (misma propuesta, mismo identificador) o se descarta.
    if (error instanceof CalendarAuthError) {
      await this.#settle(action.id, 'requiere_aprobacion', 'google_requiere_autorizacion');
      return;
    }
    if (error instanceof CalendarRejectedError) {
      await this.#settle(action.id, 'fallida', `rechazada_${error.reason}`);
      return;
    }
    if (error instanceof CalendarNetworkError) await this.runtime.falloDeRed();
    const code =
      error instanceof CalendarNetworkError
        ? 'sin_red'
        : error instanceof CalendarTimeoutError
          ? 'tiempo_agotado'
          : error instanceof CalendarUncertainError
            ? 'incierto'
            : 'error_desconocido';
    await this.deps.store.transaction((tx) => {
      const current = tx.getAction(action.id)!;
      const retryAt = this.deps.clock.now() + backoff(current.attempts);
      this.#move(tx, current, 'incierta', code, retryAt);
    });
  }

  async #proposal(action: Action): Promise<Proposal> {
    return this.deps.store.transaction((tx) => tx.getProposal(action.proposalId)!);
  }

  /** Consulta el calendario por el identificador de la acción. */
  async lookup(action: Action, proposal: Proposal, signal?: AbortSignal): Promise<Lookup> {
    let event: CalendarEvent | null;
    try {
      event = await this.calendar.get(
        proposal.destination,
        action.eventId,
        signal ? { signal } : undefined,
      );
    } catch (error) {
      if (error instanceof CalendarNetworkError) await this.runtime.falloDeRed();
      return { kind: 'incierto' };
    }
    this.runtime.exitoDeRed();
    if (!event) return { kind: 'ausente' };
    if (event.status === 'cancelled') return { kind: 'cancelada' };
    return isProposalEvent(event, proposal.payloadHash) ? { kind: 'hecha' } : { kind: 'conflicto' };
  }

  async #afterLookup(
    action: Action,
    found: Exclude<Lookup, { kind: 'ausente' }>,
  ): Promise<boolean> {
    switch (found.kind) {
      case 'hecha':
        await this.#settle(action.id, 'hecha', null);
        return true;
      case 'cancelada':
        await this.#settle(action.id, 'cancelada_por_usuario', null);
        return true;
      case 'conflicto':
        await this.#settle(action.id, 'fallida', 'id_en_uso');
        return true;
      case 'incierto':
        await this.deps.store.transaction((tx) => {
          const current = tx.getAction(action.id)!;
          this.#move(
            tx,
            current,
            'incierta',
            'sin_red',
            this.deps.clock.now() + backoff(current.attempts),
          );
        });
        return true;
    }
  }

  async #settle(actionId: string, status: ActionStatus, code: string | null): Promise<void> {
    await this.deps.store.transaction((tx) => {
      this.#move(tx, tx.getAction(actionId)!, status, code, null);
    });
  }

  /** Cambia el estado de una acción y lo deja en la auditoría, sin más datos que su propuesta. */
  #move(
    tx: StoreTransaction,
    action: Action,
    status: ActionStatus,
    code: string | null,
    retryAt: number | null,
    extra: Partial<Action> = {},
  ): Action {
    const now = this.deps.clock.now();
    const next: Action = {
      ...action,
      ...extra,
      status,
      errorCode: code,
      retryAt,
      updatedAt: now,
    };
    tx.updateAction(next);
    const event = AUDIT_FOR[status];
    if (event && (status !== action.status || code !== action.errorCode)) {
      tx.audit({ at: now, event, draftId: null, jobId: null, proposalId: action.proposalId, code });
    }
    return next;
  }
}
