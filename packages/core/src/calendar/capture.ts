/**
 * Captura guiada de un evento (plan §4.5). Cada elemento guarda lo que se le ha dicho; la pregunta
 * que sigue se deduce de ese estado, nunca se guarda: así una respuesta o una edición no puede
 * dejar una pregunta que ya no corresponde.
 */
import {
  chooseDate,
  chooseFranja,
  chooseMidnight,
  chooseOccurrence,
  chooseTwelve,
  parseDuration,
  resolveExpression,
  resolveInstant,
  resolveTimeAnswer,
  speech,
  type PlainDate,
  type TimeOutcome,
} from '../time/index.js';
import {
  cleanTitle,
  DELIVERY_MINUTES,
  KIND_NAME,
  type Destination,
  type EventKind,
  type EventPayload,
} from './event.js';

export interface LinkedDelivery {
  proposalId: string;
  title: string;
}

export interface CaptureItem {
  id: string;
  kind: EventKind;
  title?: string;
  /** Lo que dijo la persona, tal cual: se conserva para las aclaraciones y se vuelve a resolver. */
  dateExpression?: string;
  /** Cuándo lo dijo: «el próximo martes» se resuelve desde ese día, aunque la respuesta tarde. */
  saidAt?: number;
  /** La fecha elegida entre las candidatas. */
  date?: PlainDate;
  /** Lo que se entendió de la hora, antes de aclararla. */
  timeSpoken?: TimeOutcome;
  /** La hora ya aclarada. */
  time?: { h: number; m: number };
  occurrence?: 'primera' | 'segunda';
  durationMin?: number;
  /** `undefined`: aún no se pregunta; `null`: sin entrega. */
  link?: LinkedDelivery | null;
  /** Una propuesta ya guardada que se vuelve a aprobar: manda su carga y no se edita. */
  fixed?: { proposalId: string; payload: EventPayload };
  /** Huella de la carga cuyo duplicado ya se comprobó. */
  checked?: string;
}

export type CapturePromptKind = 'pregunta' | 'confirmar_guardado' | 'confirmar_descarte';

/** Lo último que Jarvis preguntó. Una confirmación solo vale contra la lectura vigente. */
export interface CapturePrompt {
  kind: CapturePromptKind;
  version: number;
  sessionHash: string;
  epoch: string;
  askedAt: number;
  /** Huella de la lista que se leyó; solo en `confirmar_guardado`. */
  listHash: string | null;
}

export type CaptureStatus = 'abierta' | 'cerrada' | 'descartada' | 'vencida';

export interface Capture {
  id: string;
  owner: string;
  status: CaptureStatus;
  /** Sube con cada cambio de contenido; invalida cualquier lectura anterior. */
  version: number;
  items: CaptureItem[];
  prompt: CapturePrompt | null;
  createdAt: number;
  updatedAt: number;
}

export interface AnalysisContext {
  now: number;
  zone: string;
  calendar: { name: string; destino: Destination };
  /** Entregas ya propuestas a las que se podría vincular un bloque de estudio. */
  deliveries: readonly LinkedDelivery[];
}

export type Question =
  | { tipo: 'titulo' }
  | { tipo: 'cuando' }
  | { tipo: 'fecha_candidatas'; fechas: [PlainDate, PlainDate] }
  | { tipo: 'fecha_pasada'; fecha: PlainDate }
  | { tipo: 'fecha_ausente' }
  | { tipo: 'fecha_ilegible' }
  | { tipo: 'hora_ausente' }
  | { tipo: 'hora_ilegible' }
  | { tipo: 'franja'; h: number; m: number }
  | { tipo: 'doce'; m: number }
  | { tipo: 'medianoche' }
  | { tipo: 'hora_inexistente'; fecha: PlainDate; h: number; m: number }
  | { tipo: 'hora_repetida'; fecha: PlainDate; h: number; m: number }
  | { tipo: 'momento_pasado'; fecha: PlainDate; h: number; m: number }
  | { tipo: 'duracion' }
  | { tipo: 'entrega' };

export type Analysis =
  { listo: true; payload: EventPayload } | { listo: false; pregunta: Question };

const ask = (pregunta: Question): Analysis => ({ listo: false, pregunta });

export const newItem = (id: string, kind: EventKind): CaptureItem => ({ id, kind });

/** Un elemento listo para leer es uno sin preguntas pendientes. */
export function analyze(item: CaptureItem, ctx: AnalysisContext): Analysis {
  if (item.fixed) return { listo: true, payload: item.fixed.payload };
  if (!item.title) return ask({ tipo: 'titulo' });
  const said = {
    now: item.saidAt ?? ctx.now,
    zone: ctx.zone,
  };
  if (
    item.dateExpression === undefined &&
    item.date === undefined &&
    item.timeSpoken === undefined &&
    item.time === undefined
  ) {
    return ask({ tipo: 'cuando' });
  }

  // Fecha
  let date = item.date;
  if (date === undefined) {
    const fecha =
      item.dateExpression === undefined
        ? ({ tipo: 'ausente' } as const)
        : resolveExpression(item.dateExpression, said).fecha;
    switch (fecha.tipo) {
      case 'candidatas':
        return ask({ tipo: 'fecha_candidatas', fechas: fecha.fechas });
      case 'pasada':
        return ask({ tipo: 'fecha_pasada', fecha: fecha.fecha });
      case 'ausente':
        return ask({ tipo: 'fecha_ausente' });
      case 'ilegible':
        return ask({ tipo: 'fecha_ilegible' });
      case 'fecha':
        date = fecha.fecha;
    }
  }

  // Hora
  const spoken: TimeOutcome = item.time
    ? { tipo: 'hora', ...item.time }
    : (item.timeSpoken ?? { tipo: 'ausente' });
  switch (spoken.tipo) {
    case 'ausente':
      return ask({ tipo: 'hora_ausente' });
    case 'ilegible':
      return ask({ tipo: 'hora_ilegible' });
    case 'franja':
      return ask({ tipo: 'franja', h: spoken.h, m: spoken.m });
    case 'doce':
      return ask({ tipo: 'doce', m: spoken.m });
    case 'medianoche':
      return ask({ tipo: 'medianoche' });
    case 'hora':
      break;
  }

  // Instante
  const instant = resolveInstant(date, spoken.h, spoken.m, ctx.zone, item.occurrence);
  const where = { fecha: date, h: spoken.h, m: spoken.m };
  if (instant.tipo === 'inexistente') return ask({ tipo: 'hora_inexistente', ...where });
  if (instant.tipo === 'repetida') return ask({ tipo: 'hora_repetida', ...where });
  if (instant.ms <= ctx.now) return ask({ tipo: 'momento_pasado', ...where });

  const duration = item.kind === 'entrega' ? null : (item.durationMin ?? null);
  if (item.kind !== 'entrega' && duration === null) return ask({ tipo: 'duracion' });
  if (item.kind === 'estudio' && item.link === undefined && ctx.deliveries.length > 0) {
    return ask({ tipo: 'entrega' });
  }

  const start = item.kind === 'entrega' ? instant.ms - DELIVERY_MINUTES * 60_000 : instant.ms;
  const end = item.kind === 'entrega' ? instant.ms : instant.ms + duration! * 60_000;
  return {
    listo: true,
    payload: {
      v: 1,
      tipo: item.kind,
      titulo: item.title,
      inicio: new Date(start).toISOString(),
      fin: new Date(end).toISOString(),
      zona: ctx.zone,
      calendario: ctx.calendar.name,
      destino: ctx.calendar.destino,
      duracion: duration,
      entrega: item.link ? { propuesta: item.link.proposalId, titulo: item.link.title } : null,
    },
  };
}

export interface Answered {
  item: CaptureItem;
  understood: boolean;
}

/** Una expresión nueva sustituye a la fecha; conserva la hora anterior si la nueva no trae una. */
function withExpression(item: CaptureItem, text: string, ctx: AnalysisContext): CaptureItem {
  const said = resolveExpression(text, { now: ctx.now, zone: ctx.zone });
  const next: CaptureItem = { ...item, dateExpression: text, saidAt: ctx.now };
  delete next.date;
  if (said.hora.tipo !== 'ausente') {
    next.timeSpoken = said.hora;
    delete next.time;
    delete next.occurrence;
  }
  return next;
}

/** Una hora nueva, dicha sola: sirve para pedir «¿a qué hora?» y para una hora que no existe. */
function withTime(item: CaptureItem, text: string): Answered {
  const spoken = resolveTimeAnswer(text);
  if (spoken.tipo === 'ausente' || spoken.tipo === 'ilegible') return { item, understood: false };
  const next: CaptureItem = { ...item, timeSpoken: spoken };
  delete next.time;
  delete next.occurrence;
  return { item: next, understood: true };
}

const NONE =
  /^(?:ninguna|ninguno|ningun[ao]? de ellas|ninguna entrega|sin entrega|no tiene|ni una)$/;

/** Aplica la respuesta a la pregunta vigente. Si no se entiende, el elemento queda igual. */
export function answerQuestion(
  item: CaptureItem,
  question: Question,
  text: string,
  ctx: AnalysisContext,
): Answered {
  const said = speech(text);
  const fixed = (time: { h: number; m: number } | null): Answered =>
    time ? { item: { ...item, time }, understood: true } : { item, understood: false };

  switch (question.tipo) {
    case 'titulo': {
      const title = cleanTitle(text);
      return title ? { item: { ...item, title }, understood: true } : { item, understood: false };
    }
    case 'cuando':
    case 'fecha_ausente':
    case 'fecha_ilegible':
    case 'fecha_pasada':
      return { item: withExpression(item, text, ctx), understood: said !== '' };
    case 'momento_pasado': {
      // Ya pasó el momento completo: se empieza de nuevo con lo que diga.
      const fresh: CaptureItem = { ...withExpression(item, text, ctx) };
      delete fresh.time;
      delete fresh.occurrence;
      if (resolveExpression(text, ctx).hora.tipo === 'ausente') delete fresh.timeSpoken;
      return { item: fresh, understood: said !== '' };
    }
    case 'fecha_candidatas': {
      const date = chooseDate(said, question.fechas);
      return date ? { item: { ...item, date }, understood: true } : { item, understood: false };
    }
    case 'hora_ausente':
    case 'hora_ilegible':
    case 'hora_inexistente':
      return withTime(item, text);
    case 'franja':
      return fixed(chooseFranja(said, question.h, question.m));
    case 'doce':
      return fixed(chooseTwelve(said, question.m));
    case 'medianoche':
      return fixed(chooseMidnight(said));
    case 'hora_repetida': {
      const occurrence = chooseOccurrence(said);
      return occurrence
        ? { item: { ...item, occurrence }, understood: true }
        : { item, understood: false };
    }
    case 'duracion': {
      const durationMin = parseDuration(text);
      return durationMin === null
        ? { item, understood: false }
        : { item: { ...item, durationMin }, understood: true };
    }
    case 'entrega': {
      if (NONE.test(said)) return { item: { ...item, link: null }, understood: true };
      // «El informe», «la entrega informe mensual»: se quita el artículo antes de comparar.
      const wanted = said.replace(/^(?:para )?(?:(?:el|la) )?(?:entrega )?/, '');
      const matches = ctx.deliveries.filter((d) => speech(d.title) === wanted);
      const loose = ctx.deliveries.filter((d) => wanted !== '' && speech(d.title).includes(wanted));
      const found = matches.length === 1 ? matches : loose;
      return found.length === 1
        ? { item: { ...item, link: found[0]! }, understood: true }
        : { item, understood: false };
    }
  }
}

/** Qué parte de un elemento se puede cambiar después de leerlo. */
export type Field = 'titulo' | 'fecha' | 'hora' | 'duracion';

/** Borra esa parte para que la pregunta correspondiente vuelva a hacerse. */
export function clearField(item: CaptureItem, field: Field): CaptureItem {
  const next = { ...item };
  delete next.checked;
  switch (field) {
    case 'titulo':
      delete next.title;
      break;
    case 'fecha':
      delete next.dateExpression;
      delete next.saidAt;
      delete next.date;
      delete next.occurrence;
      break;
    case 'hora':
      delete next.timeSpoken;
      delete next.time;
      delete next.occurrence;
      break;
    case 'duracion':
      delete next.durationMin;
      break;
  }
  return next;
}

export interface Settled {
  ready: Array<{ item: CaptureItem; payload: EventPayload }>;
  pending: Array<{ item: CaptureItem; pregunta: Question }>;
}

/** Separa lo que ya se puede leer de lo incompleto, sin que lo segundo bloquee lo primero. */
export function partition(items: readonly CaptureItem[], ctx: AnalysisContext): Settled {
  const settled: Settled = { ready: [], pending: [] };
  for (const item of items) {
    const result = analyze(item, ctx);
    if (result.listo) settled.ready.push({ item, payload: result.payload });
    else settled.pending.push({ item, pregunta: result.pregunta });
  }
  return settled;
}

/** Cómo se nombra un elemento incompleto al decir qué falta. */
export const describePending = (item: CaptureItem): string =>
  item.title ? `${KIND_NAME[item.kind]} «${item.title}»` : `${KIND_NAME[item.kind]} sin título`;
