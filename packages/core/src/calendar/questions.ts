/** Lo que Jarvis pregunta en la captura guiada. */
import { formatCandidates, formatDate, formatTime, zoneLabel } from '../time/index.js';
import type { CaptureItem, Question } from './capture.js';
import type { EventKind } from './event.js';

const whenQuestion: Record<EventKind, string> = {
  entrega: '¿Para cuándo vence?',
  prueba: '¿Cuándo es la prueba?',
  estudio: '¿Cuándo es el bloque de estudio?',
};

const clockOf = (h: number, m: number) =>
  m === 0 ? String(h) : `${h}:${String(m).padStart(2, '0')}`;

export interface QuestionContext {
  zone: string;
  /** Los títulos que se pueden vincular a un bloque de estudio. */
  deliveries: readonly string[];
}

export function questionText(
  question: Question,
  item: CaptureItem,
  context: QuestionContext,
): string {
  const city = zoneLabel(context.zone);
  const spoken = item.dateExpression ? `«${item.dateExpression}»` : '';
  switch (question.tipo) {
    case 'titulo':
      return '¿Cuál es el título?';
    case 'cuando':
      return whenQuestion[item.kind];
    case 'fecha_candidatas':
      return `¿Te refieres al ${formatCandidates(...question.fechas)}?`;
    case 'fecha_pasada':
      return `Esa fecha, ${formatDate(question.fecha)}, ya pasó. ¿Para qué otra fecha?`;
    case 'fecha_ausente':
      return '¿Para qué día?';
    case 'fecha_ilegible':
      return `No entendí la fecha${spoken ? ` ${spoken}` : ''}. ¿Para qué día?`;
    case 'hora_ausente':
      return item.kind === 'entrega'
        ? '¿A qué hora vence? Di «fin del día» para las 23:59.'
        : '¿A qué hora empieza?';
    case 'hora_ilegible':
      return 'No entendí la hora. ¿A qué hora?';
    case 'franja':
      return `¿A las ${clockOf(question.h, question.m)} de la mañana o de la noche?`;
    case 'doce':
      return question.m === 0
        ? '¿Al mediodía o a la medianoche?'
        : `¿A las 12:${String(question.m).padStart(2, '0')} del día o de la medianoche?`;
    case 'medianoche':
      return '¿Medianoche al empezar el día, a las 00:00, o al terminar, a las 23:59?';
    case 'hora_inexistente':
      return (
        `Las ${formatTime(question.h, question.m)} del ${formatDate(question.fecha)} no existen en ` +
        `${city} por el cambio de horario. ¿A qué otra hora?`
      );
    case 'hora_repetida':
      return (
        `Las ${formatTime(question.h, question.m)} del ${formatDate(question.fecha)} ocurren dos ` +
        `veces en ${city} por el cambio de horario. ¿La primera vez o la segunda?`
      );
    case 'momento_pasado':
      return (
        `${formatDate(question.fecha)} a las ${formatTime(question.h, question.m)} ya pasó. ` +
        '¿Para cuándo es?'
      );
    case 'duracion':
      return '¿Cuánto dura?';
    case 'entrega':
      return (
        '¿Lo relaciono con alguna de tus entregas? Tienes: ' +
        `${context.deliveries.map((title) => `«${title}»`).join(', ')}. Di el título o «ninguna».`
      );
  }
}
