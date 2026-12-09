/**
 * «Sí, guárdalo» vale solo para la lista exacta que Jarvis leyó, durante cinco minutos y en la
 * misma sesión y época (plan §5.2). Aquí se decide eso; ninguna otra cosa autoriza un guardado.
 */
import type { Fingerprint } from '../runtime/fingerprint.js';
import { listHash, payloadHash, type EventPayload } from './event.js';
import type { Capture, CapturePrompt, CapturePromptKind } from './capture.js';

export const READING_TTL_MS = 5 * 60_000;

export interface ConfirmContext {
  now: number;
  sessionHash: string;
  epoch: string;
}

export type ReadingDenial =
  /** No se leyó nada antes de pedir el guardado. */
  | 'sin_lectura'
  /** Lo leído cambió: una edición, un elemento nuevo o un momento que ya pasó. */
  | 'contenido_cambiado'
  | 'otra_sesion'
  | 'otra_epoca'
  | 'vencida';

export type ReadingCheck = { ok: true } | { ok: false; reason: ReadingDenial };

/** La huella de lo que se va a leer: los hashes de las cargas, en el orden de lectura. */
export const readingHash = (fingerprint: Fingerprint, payloads: readonly EventPayload[]): string =>
  listHash(
    fingerprint,
    payloads.map((payload) => payloadHash(fingerprint, payload)),
  );

export function promptFor(
  capture: Capture,
  kind: CapturePromptKind,
  context: ConfirmContext,
  hash: string | null = null,
): CapturePrompt {
  return {
    kind,
    version: capture.version,
    sessionHash: context.sessionHash,
    epoch: context.epoch,
    askedAt: context.now,
    listHash: hash,
  };
}

/** Comprueba la lectura vigente contra lo que está listo ahora mismo. */
export function checkReading(
  capture: Capture,
  ready: readonly EventPayload[],
  context: ConfirmContext,
  fingerprint: Fingerprint,
): ReadingCheck {
  const prompt = capture.prompt;
  const deny = (reason: ReadingDenial): ReadingCheck => ({ ok: false, reason });
  if (!prompt || prompt.kind !== 'confirmar_guardado' || prompt.listHash === null) {
    return deny('sin_lectura');
  }
  if (prompt.version !== capture.version) return deny('contenido_cambiado');
  if (ready.length === 0 || prompt.listHash !== readingHash(fingerprint, ready)) {
    return deny('contenido_cambiado');
  }
  if (prompt.sessionHash !== context.sessionHash) return deny('otra_sesion');
  if (prompt.epoch !== context.epoch) return deny('otra_epoca');
  const age = context.now - prompt.askedAt;
  return age >= 0 && age <= READING_TTL_MS ? { ok: true } : deny('vencida');
}

/** La pregunta de confirmación (por ejemplo, descartar) debe ser vigente en esta versión y sesión. */
export function currentCapturePrompt(
  capture: Capture,
  kind: CapturePromptKind,
  context: ConfirmContext,
): CapturePrompt | null {
  const prompt = capture.prompt;
  if (!prompt || prompt.kind !== kind) return null;
  const age = context.now - prompt.askedAt;
  const valid =
    prompt.version === capture.version &&
    prompt.sessionHash === context.sessionHash &&
    prompt.epoch === context.epoch &&
    age >= 0 &&
    age <= READING_TTL_MS;
  return valid ? prompt : null;
}
