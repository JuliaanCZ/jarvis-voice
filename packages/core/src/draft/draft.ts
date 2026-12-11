/** Máquina de estados del borrador (plan §4.3). Funciones puras: devuelven una copia nueva. */

export type DraftStatus = 'abierto' | 'enviado' | 'descartado' | 'vencido';
export type FragmentStatus = 'activo' | 'borrado' | 'reemplazado';

export interface Fragment {
  seq: number;
  text: string;
  status: FragmentStatus;
  requestHash: string;
}

export interface ProviderRef {
  id: string;
  /** La cuenta elegida dentro del proveedor. */
  profile: string;
}

export type PromptKind =
  | 'algo_mas'
  | 'dictar_correccion'
  | 'confirmar_descarte'
  | 'confirmar_envio'
  /** «¿Con cuál lo hago?»: lo único que la contesta es el nombre de un proveedor habilitado. */
  | 'elegir_proveedor';

/** La última pregunta de Jarvis. Una confirmación solo vale contra la pregunta vigente. */
export interface Prompt {
  kind: PromptKind;
  version: number;
  sessionHash: string;
  epoch: string;
  askedAt: number;
  /** Intento que crearía la confirmación (§4.3). */
  attempt: number;
  /**
   * El proveedor y el perfil por los que se preguntó (`providerKey`). Una confirmación solo vale
   * contra la pregunta hecha para la elección vigente; un borrador antiguo sin esto no vale.
   */
  providerKey?: string;
}

export interface Draft {
  id: string;
  owner: string;
  status: DraftStatus;
  /** Sube con cada cambio de contenido. */
  version: number;
  provider: ProviderRef | null;
  fragments: Fragment[];
  prompt: Prompt | null;
  createdAt: number;
  updatedAt: number;
}

export const READBACK_LIMIT = 600;

export class DraftTransitionError extends Error {
  constructor(operation: string, status: DraftStatus) {
    // El mensaje nunca incluye contenido del borrador.
    super(`operación no válida sobre un borrador ${status}: ${operation}`);
    this.name = 'DraftTransitionError';
  }
}

export function newDraft(init: {
  id: string;
  owner: string;
  provider: ProviderRef | null;
  now: number;
}): Draft {
  return {
    id: init.id,
    owner: init.owner,
    status: 'abierto',
    version: 0,
    provider: init.provider,
    fragments: [],
    prompt: null,
    createdAt: init.now,
    updatedAt: init.now,
  };
}

/** Quita caracteres de control y colapsa los espacios. */
export function cleanText(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const activeFragments = (draft: Draft): Fragment[] =>
  draft.fragments.filter((fragment) => fragment.status === 'activo');

/** El contenido vigente, que es lo único que se lee o se envía. */
export const draftContent = (draft: Draft): string =>
  activeFragments(draft)
    .map((fragment) => fragment.text)
    .join('\n');

function expectStatus(draft: Draft, operation: string, ...allowed: DraftStatus[]): void {
  if (!allowed.includes(draft.status)) throw new DraftTransitionError(operation, draft.status);
}

function withContent(draft: Draft, fragments: Fragment[], now: number): Draft {
  return { ...draft, fragments, version: draft.version + 1, prompt: null, updatedAt: now };
}

export interface NewFragment {
  text: string;
  requestHash: string;
}

function nextFragment(draft: Draft, input: NewFragment): Fragment {
  const text = cleanText(input.text);
  if (!text) throw new DraftTransitionError('fragmento vacío', draft.status);
  const seq = (draft.fragments.at(-1)?.seq ?? 0) + 1;
  return { seq, text, status: 'activo', requestHash: input.requestHash };
}

export function appendFragment(draft: Draft, input: NewFragment, now: number): Draft {
  expectStatus(draft, 'agregar', 'abierto');
  return withContent(draft, [...draft.fragments, nextFragment(draft, input)], now);
}

function markLast(draft: Draft, status: FragmentStatus): Fragment[] | null {
  const last = activeFragments(draft).at(-1);
  if (!last) return null;
  return draft.fragments.map((f) => (f.seq === last.seq ? { ...f, status } : f));
}

/** `null` si no queda nada que borrar. */
export function deleteLast(draft: Draft, now: number): Draft | null {
  expectStatus(draft, 'borrar', 'abierto');
  const fragments = markLast(draft, 'borrado');
  return fragments && withContent(draft, fragments, now);
}

/** `null` si no hay un fragmento que corregir. */
export function correctLast(draft: Draft, input: NewFragment, now: number): Draft | null {
  expectStatus(draft, 'corregir', 'abierto');
  const fragments = markLast(draft, 'reemplazado');
  return fragments && withContent(draft, [...fragments, nextFragment(draft, input)], now);
}

/**
 * Cambia la elección de proveedor. Es un cambio de versión: la pregunta «¿algo más?» anterior se
 * hizo para otra elección y ya no autoriza nada.
 */
export function withProvider(draft: Draft, provider: ProviderRef | null, now: number): Draft {
  expectStatus(draft, 'elegir proveedor', 'abierto');
  return { ...draft, provider, version: draft.version + 1, prompt: null, updatedAt: now };
}

function moveTo(draft: Draft, status: DraftStatus, now: number): Draft {
  return { ...draft, status, prompt: null, updatedAt: now };
}

export function markSent(draft: Draft, now: number): Draft {
  expectStatus(draft, 'enviar', 'abierto');
  if (activeFragments(draft).length === 0) {
    throw new DraftTransitionError('enviar vacío', draft.status);
  }
  return moveTo(draft, 'enviado', now);
}

/** Solo para modificar un pedido que no llegó a enviarse y espera confirmación. */
export function reopen(draft: Draft, now: number): Draft {
  expectStatus(draft, 'reabrir', 'enviado');
  return moveTo(draft, 'abierto', now);
}

export function discard(draft: Draft, now: number): Draft {
  expectStatus(draft, 'descartar', 'abierto', 'enviado');
  return moveTo(draft, 'descartado', now);
}

/** Purga: elimina el contenido. Un borrador enviado conserva su estado. */
export function purgeContent(draft: Draft, now: number): Draft {
  const status = draft.status === 'enviado' ? 'enviado' : 'vencido';
  return { ...draft, status, fragments: [], prompt: null, updatedAt: now };
}

/** Recorta por puntos de código, contando los puntos suspensivos dentro del límite. */
export function clip(text: string, limit: number = READBACK_LIMIT): string {
  const chars = [...text];
  return chars.length <= limit ? text : `${chars.slice(0, limit - 1).join('')}…`;
}

/** Lectura numerada de los fragmentos vigentes. */
export function readFragments(draft: Draft, limit: number = READBACK_LIMIT): string {
  const numbered = activeFragments(draft).map((fragment, i) => `${i + 1}. ${fragment.text}`);
  return clip(numbered.join(' '), limit);
}
