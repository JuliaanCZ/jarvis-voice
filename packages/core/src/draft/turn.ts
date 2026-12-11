/**
 * API de turnos: `turno(entrada) → { respuesta, efectos }`. No sabe nada de Alexa ni de la
 * terminal. Cada turno es una sola transacción; enviar el trabajo es cosa del `Runtime`.
 */
import {
  analyze,
  answerQuestion,
  checkReading,
  clearField,
  currentCapturePrompt,
  dedupeKey,
  describePending,
  newItem,
  partition,
  payloadHash,
  promptFor,
  questionText,
  readingHash,
  readList,
  READING_TTL_MS,
  type AnalysisContext,
  type Capture,
  type CaptureItem,
  type Destination,
  type EventKind,
  type EventPayload,
  type Field,
  type LinkedDelivery,
  type ReadingDenial,
} from '../calendar/index.js';
import {
  sameProvider,
  type ProviderCatalog,
  type ProviderInfo,
  type ProviderOption,
} from '../provider/catalog.js';
import {
  detectDictationSelection,
  detectTurnSelection,
  type Selection,
} from '../provider/selection.js';
import type { AuditEvent, StoreTransaction } from '../store/port.js';
import type { Action } from '../outbox/action.js';
import { eventId } from '../outbox/ids.js';
import { AI_AUTHORIZATION_TTL_MS } from '../runtime/authorization.js';
import {
  PROVIDER_DISABLED,
  PROVIDER_UNCLEAR,
  type CoreDependencies,
  type Runtime,
} from '../runtime/runtime.js';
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
  withProvider,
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
  | { tipo: 'captura_descartada' }
  | { tipo: 'evento_aprobado'; propuesta: string; reaprobado: boolean }
  | { tipo: 'fin_sesion' };

export interface Salida {
  respuesta: string;
  efectos: Efecto[];
}

export interface TurnOptions {
  /** Las vías de IA conocidas y las habilitadas; ninguna se elige sin que la persona lo diga. */
  providers: ProviderCatalog;
  timeZone: string;
  phrases?: ControlPhrases;
  maxPromptChars?: number;
  /**
   * El calendario de destino de lo que se propone. `id` es el identificador del calendario cuando
   * lo hay (Google): es lo que se guarda como destino; el nombre solo se dice en voz alta.
   */
  calendar?: { name: string; destino: Destination; id?: string };
  /**
   * ¿Se puede guardar ahora en ese calendario? Si no (acceso revocado, calendario perdido,
   * creación incierta), no se abre ni se guarda nada y se avisa. Sin esta función, siempre.
   */
  calendarAvailable?(): boolean;
  /**
   * ¿Ya hay en el calendario un evento con esa clave (`jv_dedupe`)? Lo responde quien conoce el
   * calendario, fuera de la transacción del turno. Si falla, el turno sigue con lo que sabe Jarvis.
   */
  duplicates?: { exists(key: string): Promise<boolean> };
}

const DEFAULT_CALENDAR = { name: 'Jarvis', destino: 'fake' } as const;
const MAX_LOOKUP_ROUNDS = 8;

/** El turno necesita saber algo del calendario: se deshace, se consulta y se vuelve a intentar. */
class NeedsLookup extends Error {
  constructor(readonly key: string) {
    super('consulta pendiente del calendario');
    this.name = 'NeedsLookup';
  }
}

type Lookups = ReadonlyMap<string, boolean | 'desconocido'>;

/** Cuánto se recuerda un `requestId` ya atendido: una copia que llegue después no tiene efecto. */
export const SEEN_TTL_MS = 10 * 60_000;
/** Órdenes que no cambian nada o solo retiran preguntas: se atienden aunque lleguen tarde. */
const HARMLESS: ReadonlySet<Command> = new Set(['cancelar', 'ayuda', 'respuesta_suelta', 'estado']);

const say = (respuesta: string, ...efectos: Efecto[]): Salida => ({ respuesta, efectos });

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
    private readonly lookups: Lookups,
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

  #info(id: string): ProviderInfo | undefined {
    return this.options.providers.known().find((provider) => provider.id === id);
  }

  #name(provider: ProviderRef | ProviderInfo): string {
    return this.#info(provider.id)?.name ?? provider.id;
  }

  #enabled(): readonly ProviderOption[] {
    return this.options.providers.enabled();
  }

  /** La vía habilitada que corresponde a ese proveedor y perfil, si la hay. */
  #option(provider: ProviderRef): ProviderOption | undefined {
    return this.#enabled().find(
      (option) => option.id === provider.id && option.profiles.includes(provider.profile),
    );
  }

  /** El perfil que se conserva si es la misma vía; si no, el primero de la lista. */
  #refFor(option: ProviderOption, current: ProviderRef | null): ProviderRef {
    const keep = current?.id === option.id && option.profiles.includes(current.profile);
    return { id: option.id, profile: keep ? current.profile : option.profiles[0] };
  }

  #enabledNames(): string[] {
    return this.#enabled().map((option) => option.name);
  }

  /* ---------- cambios ---------- */

  #audit(
    event: AuditEvent,
    draftId: string | null,
    jobId: string | null,
    code?: string,
    proposalId?: string,
  ): void {
    this.tx.audit({
      at: this.context.now,
      event,
      draftId,
      jobId,
      code: code ?? null,
      ...(proposalId ? { proposalId } : {}),
    });
  }

  clearQuestions(): void {
    for (const draft of this.#drafts()) {
      if (draft.prompt) this.tx.saveDraft({ ...draft, prompt: null });
    }
    for (const capture of this.tx.listCaptures(this.owner)) {
      if (capture.prompt) this.tx.saveCapture({ ...capture, prompt: null });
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

  /**
   * Lo que se dice tras cambiar el contenido. `selection` es lo que el dictado eligió, si algo:
   * una elección solo se acepta si la vía está habilitada y no contradice la anterior.
   */
  #afterEdit(
    draft: Draft,
    reply: string,
    changedPending: boolean,
    selection: Selection = { kind: 'ninguna' },
  ): Salida {
    const lead = (text: string) => (changedPending ? `${replies.pendingChanged} ${text}` : text);
    if (activeFragments(draft).length === 0) {
      this.tx.saveDraft(draft);
      return say(lead(reply));
    }
    const enabled = this.#enabled();
    const options = this.#enabledNames();
    const disabled = (info: ProviderInfo) =>
      replies.providerDisabled(info.name, options, info.feminine === true);

    if (selection.kind === 'eleccion') {
      const info = selection.provider;
      const option = enabled.find((candidate) => candidate.id === info.id);
      if (enabled.length === 0) {
        this.#ask(draft, 'algo_mas');
        return say(lead(replies.notedNoneEnabled));
      }
      if (!option) {
        this.#clarify(draft);
        return say(lead(disabled(info)));
      }
      const current = draft.provider;
      if (current && current.id !== option.id) {
        // Contradice una elección anterior: no se cambia sin que la persona lo diga.
        const mentioned = [this.#info(current.id) ?? { name: current.id }, info].map((i) => i.name);
        this.#clarify(draft);
        return say(lead(replies.providerAmbiguous(mentioned, options)));
      }
      const provider = this.#refFor(option, current);
      this.#ask({ ...draft, provider }, 'algo_mas');
      return say(lead(replies.notedWithProvider(option.name, provider.profile)));
    }
    if (selection.kind === 'ambigua') {
      const mentioned = selection.providers.map((info) => info.name);
      if (enabled.length === 0) {
        this.#ask(draft, 'algo_mas');
        return say(lead(replies.notedNoneEnabled));
      }
      this.#clarify(draft);
      return say(lead(replies.providerAmbiguous(mentioned, options)));
    }
    this.#ask(draft, 'algo_mas');
    return say(lead(reply));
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

    // Lo aprobado que no llegó al calendario se vuelve a leer: solo una confirmación nueva, en
    // esta sesión y época, puede guardarlo (misma propuesta, mismo identificador de evento).
    const unsaved = this.#unsavedActions();
    if (unsaved.length > 0) return this.#offerUnsaved(unsaved);

    const parts = [replies.greeting];
    const open = this.#openDraft();
    const waiting = this.#waitingJob();
    if (open) parts.push(replies.openDraftNotice);
    if (this.#openCapture()) parts.push(replies.openCaptureNotice);
    if (waiting) {
      const name = this.#name(waiting.job.provider);
      const stopped = waiting.job.errorCode === PROVIDER_DISABLED;
      const unclear = waiting.job.errorCode === PROVIDER_UNCLEAR;
      const notice = unclear
        ? (n: string, at: string) => replies.providerUnclearNotice(n, at, this.#enabledNames())
        : stopped
          ? replies.providerStoppedNotice
          : open
            ? replies.pendingAfterDraft
            : replies.pendingNotice;
      parts.push(notice(name, time(waiting.job)));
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
    if (heard.kind === 'fragmento') return this.#fragment(text);

    switch (heard.command) {
      case 'procesar':
        return this.#unlessCapture(() => this.#process());
      case 'confirmar_descarte':
        return this.#confirmDiscard();
      case 'descartar':
        return this.#unlessCapture(() => this.#askDiscard());
      case 'borrar_ultimo':
        return this.#unlessCapture(() => this.#deleteLast());
      case 'corregir_ultimo':
        return this.#unlessCapture(() => this.#askCorrection());
      case 'leer':
        return this.#readCapture() ?? this.#read(replies.read);
      case 'retomar':
        return this.#resumeCapture() ?? this.#read(replies.resume);
      case 'cancelar':
        return this.#cancel();
      case 'reintentar':
        return this.#unlessCapture(() => this.#retry());
      case 'estado':
        return this.#orderStatus();
      case 'ayuda':
        return say(replies.help);
      case 'respuesta_suelta':
        return say(replies.bareAnswer);
      case 'agregar_entrega':
        return this.#startCapture('entrega');
      case 'agregar_prueba':
        return this.#startCapture('prueba');
      case 'agregar_estudio':
        return this.#startCapture('estudio');
      case 'guardar':
        return this.#save();
      case 'cambiar_titulo':
        return this.#change('titulo');
      case 'cambiar_fecha':
        return this.#change('fecha');
      case 'cambiar_hora':
        return this.#change('hora');
      case 'cambiar_duracion':
        return this.#change('duracion');
      case 'descartar_captura':
        return this.#askDiscardCapture();
    }
  }

  /* ---------- captura guiada de calendario (§4.5) ---------- */

  #openCapture(): Capture | undefined {
    return this.tx.listCaptures(this.owner).find((capture) => capture.status === 'abierta');
  }

  /** La captura con una pregunta o una lectura pendiente en esta sesión. */
  #liveCapture(): Capture | undefined {
    const capture = this.#openCapture();
    return capture?.prompt?.sessionHash === this.context.sessionHash ? capture : undefined;
  }

  /** La captura a la que se refiere «continúa» o «¿qué entendiste?»: la más reciente. */
  #captureFirst(): Capture | undefined {
    const capture = this.#openCapture();
    if (!capture) return undefined;
    const draft = this.#focus();
    return !draft || capture.updatedAt >= draft.updatedAt ? capture : undefined;
  }

  /** Acciones aprobadas que esperan otra aprobación y todavía tienen contenido que leer. */
  #unsavedActions(): { action: Action; payload: EventPayload }[] {
    const destination = this.#destination();
    const inCapture = new Set(
      this.#openCapture()?.items.flatMap((item) => (item.fixed ? [item.fixed.proposalId] : [])) ??
        [],
    );
    return this.tx.listActions(this.owner).flatMap((action) => {
      const proposal = this.tx.getProposal(action.proposalId);
      const payload = proposal?.payload;
      // Lo aprobado para otro calendario no se vuelve a ofrecer: cambiar el destino no lo mueve.
      return action.status === 'requiere_aprobacion' &&
        payload &&
        proposal.destination === destination &&
        !inCapture.has(action.proposalId)
        ? [{ action, payload }]
        : [];
    });
  }

  #offerUnsaved(unsaved: { action: Action; payload: EventPayload }[]): Salida {
    const now = this.context.now;
    const open = this.#openCapture();
    const base: Capture = open ?? {
      id: this.deps.newId('c'),
      owner: this.owner,
      status: 'abierta',
      version: 0,
      items: [],
      prompt: null,
      createdAt: now,
      updatedAt: now,
    };
    if (!open) this.#audit('captura_abierta', null, null);
    const fixed: CaptureItem[] = unsaved.map(({ action, payload }) => ({
      id: this.deps.newId('i'),
      kind: payload.tipo,
      fixed: { proposalId: action.proposalId, payload },
    }));
    return this.#settle(
      { ...base, items: [...base.items, ...fixed], version: base.version + 1, updatedAt: now },
      `${replies.greeting} ${replies.unsavedNotice(unsaved.length)}`,
      'read',
    );
  }

  /** Entregas ya propuestas, de la más reciente a la más antigua, a las que se puede vincular un bloque. */
  #deliveries(): LinkedDelivery[] {
    return this.tx
      .listProposals(this.owner)
      .flatMap((proposal) =>
        proposal.payload?.tipo === 'entrega'
          ? [{ proposalId: proposal.id, title: proposal.payload.titulo }]
          : [],
      )
      .reverse();
  }

  #analysis(): AnalysisContext {
    return {
      now: this.context.now,
      zone: this.options.timeZone,
      calendar: this.options.calendar ?? DEFAULT_CALENDAR,
      deliveries: this.#deliveries(),
    };
  }

  /** Un duplicado semántico se detecta antes de leer la propuesta (§5.4). */
  #isDuplicate(payload: EventPayload): boolean {
    const key = dedupeKey(this.deps.fingerprint, payload);
    const remote = this.options.duplicates ? this.lookups.get(key) : undefined;
    if (this.options.duplicates && remote === undefined) throw new NeedsLookup(key);
    if (remote === true) return true;
    return this.tx.listProposals(this.owner).some((proposal) => proposal.dedupeKey === key);
  }

  #unlessCapture(otherwise: () => Salida): Salida {
    return this.#liveCapture() ? say(replies.captureBusy) : otherwise();
  }

  #fragment(text: string): Salida {
    const capture = this.#liveCapture();
    if (!capture) return this.#dictateOrChoose(text);
    return capture.prompt!.kind === 'pregunta'
      ? this.#answerCapture(capture, text)
      : say(replies.captureWaiting);
  }

  /**
   * Un turno completo que nombra un proveedor («con claude», «usa gemini») es una elección; el
   * nombre solo lo es justo después de preguntar «¿con cuál?». Cualquier otra cosa se dicta.
   */
  #dictateOrChoose(text: string): Salida {
    const focus = this.#focus();
    const asked =
      focus !== undefined && currentPrompt(focus, 'elegir_proveedor', this.context) !== null;
    const turn = detectTurnSelection(text, this.options.providers.known(), { bare: asked });
    if (turn.kind !== 'eleccion') return this.#dictate(text);
    return focus ? this.#choose(focus, turn.provider) : say(replies.noDraftForProvider);
  }

  /** Aplica una elección dicha como orden sobre el borrador (o el pedido que espera confirmación). */
  #choose(draft: Draft, info: ProviderInfo): Salida {
    const enabled = this.#enabled();
    if (enabled.length === 0) return say(replies.noneEnabled);
    const option = enabled.find((candidate) => candidate.id === info.id);
    if (!option) {
      this.#clarify(draft);
      return say(replies.providerDisabled(info.name, this.#enabledNames(), info.feminine === true));
    }
    const provider = this.#refFor(option, draft.provider);

    let target = draft;
    let prefix = '';
    if (draft.status === 'enviado') {
      const waiting = this.#waitingJob(draft.id);
      if (!waiting) return say(replies.providerLocked(this.#name(draft.provider ?? info)));
      // El mismo proveedor: es el pedido que ya espera, se vuelve a leer para confirmarlo.
      if (sameProvider(waiting.job.provider, provider)) {
        // La elección explícita resuelve la aclaración; sigue siendo el mismo trabajo y la misma clave.
        const job =
          waiting.job.errorCode === PROVIDER_UNCLEAR
            ? { ...waiting.job, errorCode: null, updatedAt: this.context.now }
            : waiting.job;
        if (job !== waiting.job) this.tx.updateJob(job);
        return this.#confirmPending(job, draft);
      }
      this.#cancelWaiting(draft.id, 'proveedor_cambiado');
      target = reopen(draft, this.context.now);
      prefix = `${replies.pendingReplaced} `;
    }
    const chosen = sameProvider(target.provider, provider)
      ? target
      : withProvider(target, provider, this.context.now);
    this.#ask(chosen, 'algo_mas');
    return say(`${prefix}${replies.providerSet(option.name, provider.profile)}`);
  }

  /** El destino que se guarda en las propuestas: el ID del calendario, o su nombre en el simulado. */
  #destination(): string {
    const calendar: NonNullable<TurnOptions['calendar']> =
      this.options.calendar ?? DEFAULT_CALENDAR;
    return calendar.id ?? calendar.name;
  }

  #available(): boolean {
    return this.options.calendarAvailable ? this.options.calendarAvailable() : true;
  }

  #startCapture(kind: EventKind): Salida {
    if (!this.#available()) return say(replies.calendarUnavailable);
    this.clearQuestions();
    const now = this.context.now;
    const open = this.#openCapture();
    if (!open) this.#audit('captura_abierta', null, null);
    const base: Capture = open ?? {
      id: this.deps.newId('c'),
      owner: this.owner,
      status: 'abierta',
      version: 0,
      items: [],
      prompt: null,
      createdAt: now,
      updatedAt: now,
    };
    const item = newItem(this.deps.newId('i'), kind);
    return this.#settle({
      ...base,
      items: [...base.items, item],
      version: base.version + 1,
      updatedAt: now,
    });
  }

  #answerCapture(capture: Capture, text: string): Salida {
    const analysis = this.#analysis();
    const focus = partition(capture.items, analysis).pending.at(-1);
    if (!focus) return this.#settle(capture);
    const answered = answerQuestion(focus.item, focus.pregunta, text, analysis);
    if (!answered.understood) {
      this.clearQuestions();
      this.tx.saveCapture({ ...capture, prompt: promptFor(capture, 'pregunta', this.context) });
      const again = questionText(focus.pregunta, focus.item, this.#questionContext(analysis));
      return say(`${replies.notUnderstood} ${again}`);
    }
    return this.#settle({
      ...capture,
      items: capture.items.map((item) => (item.id === focus.item.id ? answered.item : item)),
      version: capture.version + 1,
      updatedAt: this.context.now,
    });
  }

  #questionContext(analysis: AnalysisContext) {
    return { zone: analysis.zone, deliveries: analysis.deliveries.map((d) => d.title) };
  }

  /**
   * Lo siguiente que Jarvis dice: la duda del elemento más reciente, o la lectura de todo lo que
   * ya está listo. Los incompletos no bloquean a los completos, y los duplicados se descartan.
   * Con `read`, se lee lo listo aunque queden dudas pendientes.
   */
  #settle(input: Capture, lead = '', mode: 'auto' | 'read' = 'auto'): Salida {
    const analysis = this.#analysis();
    const notices: string[] = [];
    const kept: CaptureItem[] = [];
    for (const item of input.items) {
      const step = analyze(item, analysis);
      if (!step.listo || item.fixed) {
        kept.push(item);
        continue;
      }
      const hash = payloadHash(this.deps.fingerprint, step.payload);
      if (item.checked === hash) {
        kept.push(item);
      } else if (this.#isDuplicate(step.payload)) {
        notices.push(replies.duplicate(item.kind));
        this.#audit('duplicado_detectado', null, null);
      } else {
        kept.push({ ...item, checked: hash });
      }
    }
    const dropped = kept.length !== input.items.length;
    const capture: Capture = {
      ...input,
      items: kept,
      version: dropped ? input.version + 1 : input.version,
      updatedAt: this.context.now,
    };
    const say_ = (text: string) => say([lead, ...notices, text].filter(Boolean).join(' '));

    const { ready, pending } = partition(capture.items, analysis);
    this.clearQuestions();
    if (ready.length > 0 && (pending.length === 0 || mode === 'read')) {
      const payloads = ready.map((entry) => entry.payload);
      const hash = readingHash(this.deps.fingerprint, payloads);
      this.tx.saveCapture({
        ...capture,
        prompt: promptFor(capture, 'confirmar_guardado', this.context, hash),
      });
      return say_(
        readList(
          payloads,
          pending.map((entry) => describePending(entry.item)),
        ),
      );
    }
    const next = pending.at(-1);
    if (next) {
      this.tx.saveCapture({ ...capture, prompt: promptFor(capture, 'pregunta', this.context) });
      return say_(questionText(next.pregunta, next.item, this.#questionContext(analysis)));
    }
    this.tx.saveCapture({ ...capture, status: 'cerrada', items: [], prompt: null });
    return say(lead || notices.join(' ') || replies.nothingLeft);
  }

  #readCapture(): Salida | undefined {
    const capture = this.#captureFirst();
    return capture && this.#settle(capture, '', 'read');
  }

  #resumeCapture(): Salida | undefined {
    const capture = this.#captureFirst();
    return capture && this.#settle(capture, replies.resumeCapture);
  }

  /** «Sí, guárdalo»: solo para la lista exacta que se leyó, vigente y sin cambios. */
  #save(): Salida {
    const capture = this.#openCapture();
    if (!capture) return say(this.#justSaved() ? replies.alreadySaved : replies.nothingToSave);
    if (!this.#available()) return say(replies.calendarUnavailable);
    const destination = this.#destination();
    const elsewhere = capture.items.some(
      (item) =>
        item.fixed && this.tx.getProposal(item.fixed.proposalId)?.destination !== destination,
    );
    if (elsewhere) return say(replies.destinationChanged);

    const { ready } = partition(capture.items, this.#analysis());
    const payloads = ready.map((entry) => entry.payload);
    const check = checkReading(capture, payloads, this.context, this.deps.fingerprint);
    if (!check.ok) return this.#rejectSave(capture, payloads.length > 0, check.reason);

    // La lectura se consume aquí: crea las propuestas y sus aprobaciones en esta misma transacción.
    const { now, epoch, sessionHash } = this.context;
    const effects: Efecto[] = [];
    for (const { item, payload } of ready) {
      const proposalId = item.fixed?.proposalId ?? this.deps.newId('r');
      const hash = payloadHash(this.deps.fingerprint, payload);
      if (!item.fixed) {
        this.tx.insertProposal({
          id: proposalId,
          owner: this.owner,
          type: 'calendar.create',
          payload,
          payloadHash: hash,
          dedupeKey: dedupeKey(this.deps.fingerprint, payload),
          destination,
          createdAt: now,
          updatedAt: now,
        });
      }
      const approvalId = this.deps.newId('v');
      this.tx.insertApproval({
        id: approvalId,
        owner: this.owner,
        proposalId,
        payloadHash: hash,
        destination,
        channel: 'voz',
        epoch,
        sessionHash,
        authorizedAt: now,
        expiresAt: now + READING_TTL_MS,
        consumedAt: null,
      });
      this.#enqueue(proposalId, approvalId, now);
      this.#audit('propuesta_aprobada', null, null, undefined, proposalId);
      effects.push({ tipo: 'evento_aprobado', propuesta: proposalId, reaprobado: !!item.fixed });
    }

    const savedIds = new Set(ready.map((entry) => entry.item.id));
    const out = this.#settle(
      {
        ...capture,
        items: capture.items.filter((item) => !savedIds.has(item.id)),
        version: capture.version + 1,
        prompt: null,
        updatedAt: now,
      },
      replies.saved(ready.length),
    );
    return { ...out, efectos: [...effects, ...out.efectos] };
  }

  /**
   * Registra la acción pendiente en la misma transacción que consume la lectura y crea la
   * aprobación. Una propuesta tiene una sola acción: una reaprobación la reutiliza (y su
   * identificador de evento) en lugar de crear otra.
   */
  #enqueue(proposalId: string, approvalId: string, now: number): void {
    const existing = this.tx.getActionByProposal(proposalId);
    if (existing) {
      // Solo una acción que espera otra aprobación puede volver a la cola.
      if (existing.status === 'requiere_aprobacion') {
        this.tx.updateAction({
          ...existing,
          approvalId,
          status: 'pendiente',
          attempts: 0,
          errorCode: null,
          retryAt: null,
          updatedAt: now,
        });
        this.#audit('accion_encolada', null, null, 'reaprobada', proposalId);
      }
      return;
    }
    this.tx.insertAction({
      id: this.deps.newId('x'),
      owner: this.owner,
      type: 'calendar.create',
      proposalId,
      approvalId,
      eventId: eventId(this.deps.fingerprint, proposalId),
      status: 'pendiente',
      attempts: 0,
      epoch: null,
      errorCode: null,
      retryAt: null,
      createdAt: now,
      updatedAt: now,
    });
    this.#audit('accion_encolada', null, null, undefined, proposalId);
  }

  /** Repetir «sí, guárdalo» justo después de guardar no hace nada más. */
  #justSaved(): boolean {
    const { now, sessionHash } = this.context;
    return this.tx
      .listApprovals()
      .some(
        (approval) =>
          approval.owner === this.owner &&
          approval.sessionHash === sessionHash &&
          now - approval.authorizedAt <= READING_TTL_MS,
      );
  }

  #rejectSave(capture: Capture, anythingReady: boolean, reason: ReadingDenial): Salida {
    this.#audit('confirmacion_rechazada', null, null, reason);
    const lead: Record<ReadingDenial, string> = {
      sin_lectura: anythingReady ? replies.readFirst : replies.nothingToSave,
      contenido_cambiado: replies.readingChanged,
      otra_sesion: replies.readingElsewhere,
      otra_epoca: replies.readingExpired,
      vencida: replies.readingExpired,
    };
    return this.#settle(capture, lead[reason], 'read');
  }

  /** «Cambia la hora»: se borra esa parte del último elemento y se vuelve a preguntar. */
  #change(field: Field): Salida {
    const capture = this.#openCapture();
    const item = capture?.items.at(-1);
    if (!capture || !item) return say(replies.noFieldToChange);
    if (item.fixed) return say(replies.fixedItem);
    if (field === 'duracion' && item.kind === 'entrega') return say(replies.noDurationToChange);
    return this.#settle({
      ...capture,
      items: capture.items.map((each) => (each.id === item.id ? clearField(item, field) : each)),
      version: capture.version + 1,
      updatedAt: this.context.now,
    });
  }

  #askDiscardCapture(): Salida {
    const capture = this.#openCapture();
    if (!capture) return say(replies.noCapture);
    this.clearQuestions();
    this.tx.saveCapture({
      ...capture,
      prompt: promptFor(capture, 'confirmar_descarte', this.context),
    });
    return say(replies.askDiscardCapture);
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
            provider: null,
            now: this.context.now,
          }),
          changedPending: false,
        };
    if (!active) this.#audit('borrador_abierto', draft.id, null);

    const fragment = { text, requestHash: this.requestHash };
    const corrected = correcting ? correctLast(draft, fragment, this.context.now) : null;
    const next = corrected ?? appendFragment(draft, fragment, this.context.now);
    const selection = detectDictationSelection(text, this.options.providers.known());
    return this.#afterEdit(
      next,
      corrected ? replies.corrected : replies.noted,
      changedPending,
      selection,
    );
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
    if (!this.#option(job.provider)) return this.#stopForProvider(job);
    if (job.errorCode === PROVIDER_UNCLEAR) return this.#stillUnclear(draft);
    this.#ask(draft, 'confirmar_envio');
    const { provider } = job;
    return say(replies.confirmPending(this.#name(provider), provider.profile, reading(draft)));
  }

  #cancel(): Salida {
    const capture = this.#openCapture() !== undefined;
    const kept = this.#focus() !== undefined;
    this.clearQuestions();
    const text = capture
      ? replies.cancelledKeepingCapture
      : kept
        ? replies.cancelledKeepingDraft
        : replies.cancelled;
    return say(text, { tipo: 'fin_sesion' });
  }

  #askDiscard(): Salida {
    const draft = this.#focus();
    if (!draft) return say(replies.noDraft);
    this.#ask(draft, 'confirmar_descarte');
    return say(replies.askDiscard);
  }

  #confirmDiscard(): Salida {
    const capture = this.#openCapture();
    if (capture && currentCapturePrompt(capture, 'confirmar_descarte', this.context)) {
      this.tx.saveCapture({ ...capture, status: 'descartada', items: [], prompt: null });
      this.#audit('captura_descartada', null, null);
      // Lo que la persona descarta no se vuelve a ofrecer.
      for (const item of capture.items) {
        const action = item.fixed && this.tx.getActionByProposal(item.fixed.proposalId);
        if (action && action.status === 'requiere_aprobacion') {
          this.tx.updateAction({
            ...action,
            status: 'fallida',
            errorCode: 'descartada',
            updatedAt: this.context.now,
          });
          this.#audit('accion_fallida', null, null, 'descartada', action.proposalId);
        }
      }
      return say(replies.discardedCapture, { tipo: 'captura_descartada' });
    }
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
  /**
   * Hay que aclarar el proveedor: se suelta la elección anterior de un borrador abierto para que
   * nada salga hasta que la persona vuelva a elegir de forma explícita. Una pregunta vencida, otra
   * sesión o un fragmento nuevo no lo desbloquean: sin elección, «listo, procesa» solo pregunta.
   */
  #clarify(draft: Draft): void {
    if (draft.status === 'enviado') {
      // El pedido que espera confirmación queda bloqueado: ni «continúa» ni «listo, procesa» lo leen
      // o lo envían hasta que se elija de nuevo (el mismo trabajo y la misma clave si se repite).
      const waiting = this.#waitingJob(draft.id);
      if (waiting && waiting.job.errorCode !== PROVIDER_UNCLEAR) {
        this.tx.updateJob({
          ...waiting.job,
          errorCode: PROVIDER_UNCLEAR,
          updatedAt: this.context.now,
        });
      }
    }
    const cleared =
      draft.status === 'abierto' && draft.provider !== null
        ? withProvider(draft, null, this.context.now)
        : draft;
    this.#ask(cleared, 'elegir_proveedor');
  }

  /** El pedido sin enviar de ese borrador, si está bloqueado por una aclaración pendiente. */
  #unclear(draftId: string): Job | undefined {
    return this.#waitingJob(draftId)?.job.errorCode === PROVIDER_UNCLEAR
      ? this.#waitingJob(draftId)?.job
      : undefined;
  }

  #stillUnclear(draft: Draft): Salida {
    this.#ask(draft, 'elegir_proveedor');
    return say(replies.chooseProvider(this.#enabledNames()));
  }

  #authorizeDraft(draft: Draft): Salida {
    const enabled = this.#enabled();
    if (enabled.length === 0) return say(replies.noneEnabled);
    if (draft.status === 'enviado' && this.#unclear(draft.id)) return this.#stillUnclear(draft);
    const attempt = draft.prompt?.kind === 'algo_mas' ? draft.prompt.attempt : 1;

    const provider = draft.provider;
    if (provider === null) {
      // Sin una elección explícita se pregunta, aunque solo quede una opción.
      this.#ask(draft, 'elegir_proveedor');
      return say(replies.chooseProvider(this.#enabledNames()));
    }
    if (!this.#option(provider)) {
      // Una vía que dejó de estar habilitada nunca se sustituye por otra.
      if (draft.status === 'enviado') return say(replies.providerGone(this.#name(provider)));
      this.#clarify(draft);
      const info = this.#info(provider.id);
      return say(
        replies.providerDisabled(
          this.#name(provider),
          this.#enabledNames(),
          info?.feminine === true,
        ),
      );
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

  /** Queda detenido con su motivo; nunca pasa a otra vía por su cuenta. */
  #stopForProvider(job: Job): Salida {
    if (job.errorCode !== PROVIDER_DISABLED) {
      this.tx.updateJob({ ...job, errorCode: PROVIDER_DISABLED, updatedAt: this.context.now });
    }
    return say(replies.providerGone(this.#name(job.provider)));
  }

  /** La misma tarea y la misma clave, con la época y la hora nuevas. */
  #reconfirm(job: Job, draft: Draft): Salida {
    if (!this.#option(job.provider)) return this.#stopForProvider(job);
    if (job.errorCode === PROVIDER_UNCLEAR) return this.#stillUnclear(draft);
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
    return say(replies.received(this.#name(job.provider)), {
      tipo: 'trabajo_autorizado',
      trabajo: job.id,
      intento: job.attempt,
      reconfirmado,
    });
  }

  /** El estado del último pedido de esta persona. Solo lee: no cambia nada ni envía nada. */
  #orderStatus(): Salida {
    const job = this.#latestJob();
    if (!job) return say(replies.noOrder);
    const name = this.#name(job.provider);
    const at = new Intl.DateTimeFormat('es-US', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: this.options.timeZone,
    }).format(job.authorizedAt);
    switch (job.status) {
      case 'en_cola':
        return say(replies.orderQueued(name, at));
      case 'ejecutando':
        return say(replies.orderRunning(name, at));
      case 'hecho':
        return say(replies.orderDone(name, at));
      case 'fallido':
        return say(replies.orderFailed(name, at));
      case 'cupo_agotado':
        return say(replies.orderQuota(name, at));
      case 'interrumpido':
        return say(replies.interruptedNotice(name, at));
      case 'necesita_datos':
        return say(replies.orderNeedsData(name, at));
      case 'cancelado':
        return say(replies.orderCancelled(name, at));
      case 'requiere_confirmacion':
      case 'caducado':
        return say(
          job.errorCode === PROVIDER_DISABLED
            ? replies.providerStoppedNotice(name, at)
            : job.errorCode === PROVIDER_UNCLEAR
              ? replies.providerUnclearNotice(name, at, this.#enabledNames())
              : replies.orderWaiting(name, at),
        );
    }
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
    if (job.errorCode === PROVIDER_UNCLEAR && draft) return this.#stillUnclear(draft);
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
    const lookups = new Map<string, boolean | 'desconocido'>();
    for (let round = 0; ; round += 1) {
      try {
        return await runTurn(deps, options, entrada, lookups);
      } catch (error) {
        if (!(error instanceof NeedsLookup) || round >= MAX_LOOKUP_ROUNDS) throw error;
        // La transacción se deshizo entera; se pregunta al calendario y se vuelve a intentar.
        try {
          lookups.set(error.key, await options.duplicates!.exists(error.key));
        } catch {
          lookups.set(error.key, 'desconocido');
        }
      }
    }
  };
}

function runTurn(
  deps: CoreDependencies,
  options: TurnOptions,
  entrada: Entrada,
  lookups: Lookups,
): Promise<Salida> {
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
    const turn = new Turn(tx, deps, options, owner, context, requestHash, lookups);
    if (entrada.tipo === 'inicio') return turn.start();
    if (entrada.tipo === 'silencio') return turn.silence();
    return turn.text(entrada.texto ?? '', entrada.hora);
  });
}
