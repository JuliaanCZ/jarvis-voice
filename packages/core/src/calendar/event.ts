/** Eventos de calendario que Jarvis puede proponer: tipos, carga canónica, huellas y lectura. */
import {
  formatDate,
  formatDuration,
  formatTime,
  resolveInstant,
  wallTime,
  zoneLabel,
} from '../time/index.js';
import { normalizeSpeech } from '../time/speech.js';
import type { Fingerprint } from '../runtime/fingerprint.js';

export type EventKind = 'entrega' | 'prueba' | 'estudio';
export const EVENT_KINDS: readonly EventKind[] = ['entrega', 'prueba', 'estudio'];

export const KIND_NAME: Readonly<Record<EventKind, string>> = {
  entrega: 'Entrega',
  prueba: 'Prueba',
  estudio: 'Bloque de estudio',
};

/** El título del evento en el calendario (plan §5.1). */
export const KIND_TAG: Readonly<Record<EventKind, string>> = {
  entrega: '[Entrega]',
  prueba: '[Prueba]',
  estudio: '[Estudio]',
};

/** Una entrega es un evento de 30 min que termina a la hora límite. */
export const DELIVERY_MINUTES = 30;
export const MAX_TITLE_CHARS = 120;

export type Destination = 'fake' | 'google';

/**
 * Lo que se guardaría, en una forma única. Todo lo que se lee y se aprueba sale de aquí: si algo
 * cambia, cambia el hash.
 */
export interface EventPayload {
  v: 1;
  tipo: EventKind;
  titulo: string;
  /** Inicio y fin del evento, en ISO UTC. En una entrega, `fin` es el vencimiento. */
  inicio: string;
  fin: string;
  zona: string;
  /** El calendario de destino y de qué tipo es. */
  calendario: string;
  destino: Destination;
  /** Minutos; solo en pruebas y bloques de estudio. */
  duracion: number | null;
  /** La entrega con la que se relaciona un bloque de estudio. */
  entrega: { propuesta: string; titulo: string } | null;
}

/** Orden fijo de los campos: la misma propuesta siempre produce los mismos bytes. */
export const canonical = (p: EventPayload): string =>
  JSON.stringify([
    p.v,
    p.tipo,
    p.titulo,
    p.inicio,
    p.fin,
    p.zona,
    p.calendario,
    p.destino,
    p.duracion,
    p.entrega ? [p.entrega.propuesta, p.entrega.titulo] : null,
  ]);

export const payloadHash = (fingerprint: Fingerprint, p: EventPayload): string =>
  fingerprint('propuesta', canonical(p));

/** `jv_dedupe = H(tipo, título normalizado, inicio en UTC)` (plan §5.4). */
export const dedupeKey = (fingerprint: Fingerprint, p: EventPayload): string =>
  fingerprint('duplicado', JSON.stringify([p.tipo, normalizeSpeech(p.titulo), p.inicio]));

/** La huella de la lista leída, en el orden en que se leyó. */
export const listHash = (fingerprint: Fingerprint, hashes: readonly string[]): string =>
  fingerprint('lectura', JSON.stringify(hashes));

/** Para reconstruir una carga guardada. Rechaza cualquier cosa que no tenga la forma exacta. */
export function parsePayload(json: string): EventPayload {
  const value: unknown = JSON.parse(json);
  const p = value as Partial<EventPayload> | null;
  const text = (x: unknown): x is string => typeof x === 'string';
  const valid =
    p !== null &&
    typeof p === 'object' &&
    p.v === 1 &&
    EVENT_KINDS.includes(p.tipo as EventKind) &&
    text(p.titulo) &&
    text(p.inicio) &&
    text(p.fin) &&
    text(p.zona) &&
    text(p.calendario) &&
    (p.destino === 'fake' || p.destino === 'google') &&
    (p.duracion === null || typeof p.duracion === 'number') &&
    (p.entrega === null || (text(p.entrega?.propuesta) && text(p.entrega?.titulo)));
  if (!valid) throw new Error('carga de propuesta no válida');
  return p as EventPayload;
}

/** El título del evento tal como aparece en el calendario. */
export const eventSummary = (p: EventPayload): string => `${KIND_TAG[p.tipo]} ${p.titulo}`;

/** Quita caracteres de control y colapsa los espacios; `null` si queda vacío o es demasiado largo. */
export function cleanTitle(raw: string): string | null {
  const title = raw
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const length = [...title].length;
  return length === 0 || length > MAX_TITLE_CHARS ? null : title;
}

const quoted = (title: string) => `«${title}»`;

/** La lectura de una propuesta, tal como se dice en voz alta. */
export function readPayload(p: EventPayload): string {
  const zone = `hora de ${zoneLabel(p.zona)}`;
  const place = `en el calendario ${p.destino === 'fake' ? 'simulado ' : ''}${quoted(p.calendario)}`;
  // El vencimiento de una entrega es el final del evento; los demás eventos se leen por su inicio.
  const moment = wallTime(Date.parse(p.tipo === 'entrega' ? p.fin : p.inicio), p.zona);
  const when = `${formatDate(moment.fecha)} a las ${formatTime(moment.h, moment.m)}`;
  const repeated = resolveInstant(moment.fecha, moment.h, moment.m, p.zona);
  const which =
    repeated.tipo === 'repetida'
      ? Date.parse(p.tipo === 'entrega' ? p.fin : p.inicio) === repeated.primera
        ? ' (la primera vez que ocurre esa hora)'
        : ' (la segunda vez que ocurre esa hora)'
      : '';

  const name = `${KIND_NAME[p.tipo]} ${quoted(p.titulo)}`;
  const link = p.entrega ? `, para la entrega ${quoted(p.entrega.titulo)}` : '';
  const duration = p.duracion === null ? '' : `, dura ${formatDuration(p.duracion)}`;
  return p.tipo === 'entrega'
    ? `${name}: vence el ${when}${which}, ${zone}, ${place}.`
    : `${name}: el ${when}${which}${duration}${link}, ${zone}, ${place}.`;
}

/** Cómo pide la lectura que se guarde, según cuántos elementos y de qué tipo. */
function toSave(payloads: readonly EventPayload[]): string {
  if (payloads.length > 1) return 'guardarlos';
  return payloads[0]?.tipo === 'estudio' ? 'guardarlo' : 'guardarla';
}

/** La lectura de todo lo que está listo, con los elementos incompletos aparte. */
export function readList(payloads: readonly EventPayload[], pending: readonly string[]): string {
  const body =
    payloads.length === 1
      ? readPayload(payloads[0]!)
      : `Tengo ${payloads.length} elementos listos. ` +
        payloads.map((p, i) => `${i + 1}. ${readPayload(p)}`).join(' ');
  const rest =
    pending.length === 0
      ? ''
      : ` Quedan sin completar y no se guardan ahora: ${pending.join(', ')}.`;
  return `${body}${rest} Para ${toSave(payloads)} di «sí, guárdalo».`;
}
