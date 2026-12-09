/**
 * API de turnos: `turno(entrada) → { respuesta, efectos }`. No sabe nada de Alexa ni de la
 * terminal. Cada turno es una sola transacción; enviar el trabajo es cosa del `Runtime`.
 */
import type { AuditEvent, StoreTransaction } from '../store/port.js';
import { AI_AUTHORIZATION_TTL_MS } from '../runtime/authorization.js';
import type { CoreDependencies, Runtime } from '../runtime/runtime.js';
import { ask, currentPrompt, isLate, type TurnContext } from './confirm.js';
import {
  activeFragments,
  appendFragment,
  cleanText,
  correctLast,
  deleteLast,
  discard,
  draftContent,
  markSent,
  newDraft,
  READBACK_LIMIT,
  readFragments,
  reopen,
  type Draft,
  type PromptKind,
  type ProviderRef,
} from './draft.js';
import { interpret, type Command, type ControlPhrases, DEFAULT_PHRASES } from './interpret.js';
import { idempotencyKey, inProgress, nextAttempt, type Job } from './job.js';
import { replies } from './replies.js';

export interface Entrada {
  tipo: 'texto' | 'silencio' | 'inicio';
  texto?: string;
  usuario: string;
  sesion: string;
  /** Identificador único de la solicitud; repetirlo no tiene efecto. */
  solicitud: string;
  /** Hora de la solicitud, en milisegundos Unix. */
  hora: number;
}

export type Efecto =
  | { tipo: 'trabajo_autorizado'; trabajo: string; intento: number; reconfirmado: boolean }
  | { tipo: 'borrador_descartado' }
  | { tipo: 'fin_sesion' };

export interface Salida {
  respuesta: string;
  efectos: Efecto[];
}

export interface TurnOptions {
  /** El proveedor elegido para la instalación; la elección por voz llega en PR-6. */
  provider(): ProviderRef | null;
  providerName(id: string): string;
  timeZone: string;
  phrases?: ControlPhrases;
  maxPromptChars?: number;
}

const SEEN_TTL_MS = 10 * 60_000;
/** Órdenes que no cambian nada o solo retiran preguntas: se atienden aunque lleguen tarde. */
const HARMLESS: ReadonlySet<Command> = new Set(['cancelar', 'ayuda', 'respuesta_suelta']);

const say = (respuesta: string, ...efectos: Efecto[]): Salida => ({ respuesta, efectos });

const sameProvider = (a: ProviderRef | null, b: ProviderRef | null) =>
  a?.id === b?.id && a?.profile === b?.profile;

/** Lectura sin el punto final, para que las plantillas no lo dupliquen. */
const reading = (draft: Draft) => readFragments(draft, READBACK_LIMIT).replace(/\.$/, '');

/** El estado de una persona dentro de la transacción de su turno. */
class Turn {
  constructor(
    private readonly tx: StoreTransaction,
    private readonly deps: CoreDependencies,
    private readonly options: TurnOptions,
    private readonly owner: string,
    private readonly context: TurnContext,
    private readonly requestHash: string,
  ) {}

  /* ---------- consultas ---------- */

  #drafts(): Draft[] {
    return this.tx.listDrafts(this.owner);
  }

  #jobs(): Job[] {
    return this.tx.listJobs(this.owner);
  }

  #openDraft(): Draft | undefined {
    return this.#drafts().find((draft) => draft.status === 'abierto');
  }

  /** El abierto, o el enviado sobre el que hay una pregunta pendiente en esta sesión. */
  #activeDraft(): Draft | undefined {
    return (
      this.#openDraft() ??
      this.#drafts().find(
        (draft) =>
          draft.status === 'enviado' &&
          draft.fragments.length > 0 &&
          draft.prompt?.sessionHash === this.context.sessionHash,
      )
    );
  }

  /** El trabajo autorizado más recientemente. */
  #latestJob(): Job | undefined {
    return this.#jobs().reduce<Job | undefined>(
      (latest, job) => (!latest || job.authorizedAt >= latest.authorizedAt ? job : latest),
      undefined,
    );
  }

  #waitingJob(draftId?: string): { job: Job; draft: Draft } | undefined {
    const waiting = this.#jobs().filter(
      (job) =>
        job.status === 'requiere_confirmacion' &&
        (draftId === undefined || job.draftId === draftId),
    );
    for (const job of waiting.reverse()) {
      const draft = this.tx.getDraft(job.draftId);
      if (draft?.status === 'enviado' && draft.fragments.length > 0) return { job, draft };
    }
    return undefined;
  }

  /** Lo que se lee o se descarta: el borrador activo o, si no hay, un pedido sin enviar. */
  #focus(): Draft | undefined {
    return this.#activeDraft() ?? this.#waitingJob()?.draft;
  }

  #name(provider: ProviderRef): string {
    return this.options.providerName(provider.id);
  }

  /* ---------- cambios ---------- */

  #audit(event: AuditEvent, draftId: string | null, jobId: string | null, code?: string): void {
    this.tx.audit({ at: this.context.now, event, draftId, jobId, code: code ?? null });
  }

  clearQuestions(): void {
    for (const draft of this.#drafts()) {
      if (draft.prompt) this.tx.saveDraft({ ...draft, prompt: null });
    }
  }

  /** Solo puede haber una pregunta pendiente por persona. */
  #ask(draft: Draft, kind: PromptKind, attempt = 1): void {
    this.clearQuestions();
    this.tx.saveDraft(ask(draft, kind, this.context, attempt));
  }

  #cancelWaiting(draftId: string, code: string): boolean {
    const waiting = this.#jobs().filter(
      (job) => job.draftId === draftId && job.status === 'requiere_confirmacion',
    );
    for (const job of waiting) {
      this.tx.updateJob({
        ...job,
        status: 'cancelado',
        errorCode: code,
        updatedAt: this.context.now,
      });
      this.#audit('trabajo_cancelado', draftId, job.id, code);
    }
    return waiting.length > 0;
  }

  /** Reabre un pedido sin enviar antes de modificarlo; el trabajo anterior queda cancelado. */
  #editable(draft: Draft): { draft: Draft; changedPending: boolean } {
    if (draft.status === 'abierto') return { draft, changedPending: false };
    const changedPending = this.#cancelWaiting(draft.id, 'contenido_cambiado');
    return { draft: reopen(draft, this.context.now), changedPending };
  }

  #afterEdit(draft: Draft, reply: string, changedPending: boolean): Salida {
    const provider = draft.provider ?? this.options.provider();
    const next = { ...draft, provider };
    if (activeFragments(next).length > 0) this.#ask(next, 'algo_mas');
    else this.tx.saveDraft(next);
    return say(changedPending ? `${replies.pendingChanged} ${reply}` : reply);
  }

  /* ---------- turnos ---------- */

  start(): Salida {
    this.clearQuestions();
    const time = (job: Job) =>
      new Intl.DateTimeFormat('es-US', {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone: this.options.timeZone,
      }).format(job.authorizedAt);

    const parts = [replies.greeting];
    const open = this.#openDraft();
    const waiting = this.#waitingJob();
    if (open) parts.push(replies.openDraftNotice);
    if (waiting) {
      const notice = open ? replies.pendingAfterDraft : replies.pendingNotice;
      parts.push(notice(this.#name(waiting.job.provider), time(waiting.job)));
    }
    const latest = this.#latestJob();
    if (latest?.status === 'interrumpido') {
      parts.push(replies.interruptedNotice(this.#name(latest.provider), time(latest)));
    }
    if (parts.length === 1) parts.push(replies.whatDoYouNeed);
    return say(parts.join(' '));
  }

  silence(): Salida {
    this.clearQuestions();
    return say(replies.silence, { tipo: 'fin_sesion' });
  }

  text(raw: string, sentAt: number): Salida {
    const text = cleanText(raw);
    if (!text) return this.silence();
    const heard = interpret(text, this.options.phrases ?? DEFAULT_PHRASES);
    const harmless = heard.kind === 'orden' && HARMLESS.has(heard.command);
    if (!harmless && isLate(sentAt, this.context.now)) {
      this.#audit('entrada_tardia', null, null);
      return say(replies.late);
    }
    if (heard.kind === 'fragmento') return this.#dictate(text);

    switch (heard.command) {
      case 'procesar':
        return this.#process();
      case 'confirmar_descarte':
        return this.#confirmDiscard();
      case 'descartar':
        return this.#askDiscard();
      case 'borrar_ultimo':
        return this.#deleteLast();
      case 'corregir_ultimo':
        return this.#askCorrection();
      case 'leer':
        return this.#read(replies.read);
      case 'retomar':
        return this.#read(replies.resume);
      case 'cancelar':
        return this.#cancel();
      case 'reintentar':
        return this.#retry();
      case 'ayuda':
        return say(replies.help);
      case 'respuesta_suelta':
        return say(replies.bareAnswer);
    }
  }

  #dictate(text: string): Salida {
    const active = this.#activeDraft();
    const correcting =
      active !== undefined && currentPrompt(active, 'dictar_correccion', this.context) !== null;
    const size = [...(active ? draftContent(active) : '')].length + [...text].length;
    if (size > (this.options.maxPromptChars ?? 20_000)) return say(replies.tooLong);

    const { draft, changedPending } = active
      ? this.#editable(active)
      : {
          draft: newDraft({
            id: this.deps.newId('b'),
            owner: this.owner,
            provider: this.options.provider(),
            now: this.context.now,
          }),
          changedPending: false,
        };
    if (!active) this.#audit('borrador_abierto', draft.id, null);

    const fragment = { text, requestHash: this.requestHash };
    const corrected = correcting ? correctLast(draft, fragment, this.context.now) : null;
    const next = corrected ?? appendFragment(draft, fragment, this.context.now);
    return this.#afterEdit(next, corrected ? replies.corrected : replies.noted, changedPending);
  }

  #deleteLast(): Salida {
    const active = this.#activeDraft();
    if (!active) return say(replies.noDraft);
    if (activeFragments(active).length === 0) return say(replies.nothingToDelete);
    const { draft, changedPending } = this.#editable(active);
    const next = deleteLast(draft, this.context.now)!;
    const left = activeFragments(next).length > 0;
    return this.#afterEdit(next, left ? replies.deleted : replies.deletedAll, changedPending);
  }

  #askCorrection(): Salida {
    const active = this.#activeDraft();
    if (!active) return say(replies.noDraft);
    if (activeFragments(active).length === 0) return say(replies.nothingToDelete);
    this.#ask(active, 'dictar_correccion');
    return say(replies.sayCorrection);
  }

  #read(open: (text: string) => string): Salida {
    const draft = this.#focus();
    if (!draft) return say(replies.nothingPending);
    if (activeFragments(draft).length === 0) return say(replies.emptyOpenDraft);
    const retry = draft.prompt?.kind === 'algo_mas' ? draft.prompt.attempt : 1;
    const waiting = draft.status === 'enviado' ? this.#waitingJob(draft.id) : undefined;
    if (waiting && retry === 1) return this.#confirmPending(waiting.job, draft);
    this.#ask(draft, 'algo_mas', retry);
    return say(open(reading(draft)));
  }

  /** Antes de reenviar se leen proveedor, cuenta e inicio del encargo (§5.4.1). */
  #confirmPending(job: Job, draft: Draft): Salida {
    this.#ask(draft, 'confirmar_envio');
    const { provider } = job;
    return say(replies.confirmPending(this.#name(provider), provider.profile, reading(draft)));
  }

  #cancel(): Salida {
    const kept = this.#focus() !== undefined;
    this.clearQuestions();
    return say(kept ? replies.cancelledKeepingDraft : replies.cancelled, { tipo: 'fin_sesion' });
  }

  #askDiscard(): Salida {
    const draft = this.#focus();
    if (!draft) return say(replies.noDraft);
    this.#ask(draft, 'confirmar_descarte');
    return say(replies.askDiscard);
  }

  #confirmDiscard(): Salida {
    const draft = this.#activeDraft();
    if (!draft || !currentPrompt(draft, 'confirmar_descarte', this.context)) {
      return say(this.#focus() ? replies.notDiscarded : replies.noDraft);
    }
    this.#cancelWaiting(draft.id, 'descartado');
    this.tx.saveDraft(discard(draft, this.context.now));
    this.#audit('borrador_descartado', draft.id, null);
    return say(replies.discarded, { tipo: 'borrador_descartado' });
  }

  #process(): Salida {
    const draft = this.#activeDraft();
    if (!draft) return this.#processWithoutDraft();
    return draft.status === 'abierto' ? this.#processOpen(draft) : this.#processSent(draft);
  }

  #processWithoutDraft(): Salida {
    const latest = this.#latestJob();
    // Repetir la confirmación recién dada no envía nada más.
    const justSent = latest?.epoch === this.context.epoch;
    if (latest && inProgress(latest)) return say(replies.alreadyInProgress);
    if (latest?.status === 'hecho' && justSent) return say(replies.alreadyDone);
    const waiting = this.#waitingJob();
    if (waiting) return this.#confirmPending(waiting.job, waiting.draft);
    if (latest?.status === 'hecho') return say(replies.alreadyDone);
    if (latest && nextAttempt(latest) !== null) return say(replies.notCompleted);
    return say(replies.nothingToSend);
  }

  #processOpen(draft: Draft): Salida {
    if (activeFragments(draft).length === 0) return say(replies.emptyDraft);
    return this.#authorizeDraft(draft);
  }

  /** Un pedido ya enviado: solo avanza con su confirmación o con un reintento preparado. */
  #processSent(draft: Draft): Salida {
    const waiting = this.#waitingJob(draft.id);
    if (waiting && currentPrompt(draft, 'confirmar_envio', this.context)) {
      return this.#reconfirm(waiting.job, draft);
    }
    if (draft.prompt?.kind === 'algo_mas' && draft.prompt.attempt > 1) {
      return this.#authorizeDraft(draft);
    }
    if (waiting) return this.#confirmPending(waiting.job, draft);
    return say(replies.notCompleted);
  }

  /** Crea el trabajo si la pregunta «¿algo más?» sigue vigente para esta versión. */
  #authorizeDraft(draft: Draft): Salida {
    const provider = this.options.provider();
    if (!provider) return say(replies.noProvider);
    const attempt = draft.prompt?.kind === 'algo_mas' ? draft.prompt.attempt : 1;
    if (!sameProvider(draft.provider, provider)) {
      this.#ask({ ...draft, provider }, 'algo_mas', attempt);
      return say(replies.providerSet(this.#name(provider), provider.profile));
    }
    if (!currentPrompt(draft, 'algo_mas', this.context)) {
      this.#ask(draft, 'algo_mas', attempt);
      return say(replies.askMoreFirst);
    }

    const key = idempotencyKey({
      installationId: this.deps.store.installationId,
      draftId: draft.id,
      draftVersion: draft.version,
      provider,
      attempt,
    });
    if (this.#jobs().some((job) => job.idempotencyKey === key)) {
      return say(replies.alreadyInProgress);
    }

    this.#cancelWaiting(draft.id, 'sustituido');
    this.clearQuestions();
    const sent =
      draft.status === 'abierto'
        ? markSent(draft, this.context.now)
        : { ...draft, prompt: null, updatedAt: this.context.now };
    this.tx.saveDraft(sent);

    const job: Job = {
      id: this.deps.newId('t'),
      owner: this.owner,
      draftId: draft.id,
      draftVersion: draft.version,
      type: 'noop',
      provider,
      status: 'en_cola',
      idempotencyKey: key,
      attempt,
      epoch: this.context.epoch,
      authorizedAt: this.context.now,
      leaseToken: null,
      leaseUntil: null,
      errorCode: null,
      createdAt: this.context.now,
      updatedAt: this.context.now,
    };
    this.tx.insertJob(job);
    return this.#authorize(job, sent, false);
  }

  /** La misma tarea y la misma clave, con la época y la hora nuevas. */
  #reconfirm(job: Job, draft: Draft): Salida {
    if (!sameProvider(job.provider, this.options.provider())) {
      return say(replies.providerGone(this.#name(job.provider)));
    }
    const queued: Job = {
      ...job,
      status: 'en_cola',
      errorCode: null,
      epoch: this.context.epoch,
      authorizedAt: this.context.now,
      updatedAt: this.context.now,
    };
    this.tx.updateJob(queued);
    this.clearQuestions();
    return this.#authorize(queued, draft, true);
  }

  #authorize(job: Job, draft: Draft, reconfirmado: boolean): Salida {
    this.tx.insertAuthorization({
      id: this.deps.newId('a'),
      jobId: job.id,
      kind: 'ia',
      epoch: this.context.epoch,
      contentHash: this.deps.fingerprint('contenido', draftContent(draft)),
      sessionHash: this.context.sessionHash,
      authorizedAt: this.context.now,
      expiresAt: this.context.now + AI_AUTHORIZATION_TTL_MS,
      consumedAt: null,
    });
    this.#audit('trabajo_autorizado', draft.id, job.id);
    return say(replies.received, {
      tipo: 'trabajo_autorizado',
      trabajo: job.id,
      intento: job.attempt,
      reconfirmado,
    });
  }

  /** Solo prepara el intento: autoriza el «listo, procesa» siguiente. */
  #retry(): Salida {
    if (this.#openDraft()) return say(replies.openDraftBlocksRetry);
    const job = this.#latestJob();
    if (!job) return say(replies.nothingToRetry);
    const attempt = nextAttempt(job);
    if (attempt === null) {
      if (inProgress(job)) return say(replies.retryRunning);
      if (job.status === 'hecho') return say(replies.retryDone);
      return say(job.status === 'necesita_datos' ? replies.retryNeedsData : replies.retryCancelled);
    }
    const draft = this.tx.getDraft(job.draftId);
    if (draft?.status !== 'enviado' || draft.fragments.length === 0) {
      return say(replies.contentGone);
    }
    this.#ask(draft, 'algo_mas', attempt);
    const { provider } = job;
    return say(replies.retryReady(this.#name(provider), provider.profile, attempt, reading(draft)));
  }
}

export function createTurno(
  deps: CoreDependencies,
  runtime: Runtime,
  options: TurnOptions,
): (entrada: Entrada) => Promise<Salida> {
  return async (entrada) => {
    if (!runtime.listo) return say(replies.catchingUp);
    await runtime.tick();
    return deps.store.transaction((tx) => {
      const now = deps.clock.now();
      const owner = tx.ensurePrincipal(
        deps.fingerprint('usuario', entrada.usuario),
        deps.newId('p'),
        now,
      );
      const requestHash = deps.fingerprint('solicitud', entrada.solicitud);
      if (!tx.markSeen(requestHash, now, now + SEEN_TTL_MS)) {
        tx.audit({ at: now, event: 'solicitud_repetida', draftId: null, jobId: null, code: null });
        return say(replies.repeatedRequest);
      }
      const context: TurnContext = {
        now,
        epoch: tx.currentEpoch()!.id,
        sessionHash: deps.fingerprint('sesion', entrada.sesion),
      };
      const turn = new Turn(tx, deps, options, owner, context, requestHash);
      if (entrada.tipo === 'inicio') return turn.start();
      if (entrada.tipo === 'silencio') return turn.silence();
      return turn.text(entrada.texto ?? '', entrada.hora);
    });
  };
}
