/**
 * Las dos operaciones de calendario (no de eventos) que necesita la vinculación: crear el
 * calendario secundario de Jarvis y comprobar que sigue accesible con el ámbito mínimo.
 *
 * Con `calendar.app.created` no se puede listar el calendario (`calendarList.list` no admite ese
 * ámbito): un calendario cuya creación se perdió no se puede descubrir, solo asociar por su ID.
 */
import { CalendarAuthError } from '@jarvis/core';

import { RATE_LIMIT_REASONS, reasonsOf } from './adapter.js';
import type { GoogleApi } from './api.js';

/** El texto que Jarvis escribe en la descripción para reconocer su calendario. */
export const MARKER_PATTERN = /\[jv:([0-9a-f]{32})\]/;
export const markerText = (marker: string): string => `Calendario de Jarvis [jv:${marker}]`;
export const markerOf = (description: string): string | null =>
  MARKER_PATTERN.exec(description)?.[1] ?? null;

export type CreateOutcome =
  | { kind: 'creado'; id: string }
  /** Google rechazó la solicitud de forma definitiva: no se creó nada. */
  | { kind: 'rechazado' }
  | { kind: 'autorizacion' }
  /** La respuesta se perdió o no se entiende: el calendario pudo crearse o no. */
  | { kind: 'incierto' };

export async function createCalendar(
  api: GoogleApi,
  calendar: { name: string; marker: string; timeZone: string },
  signal?: AbortSignal,
): Promise<CreateOutcome> {
  let response;
  try {
    response = await api.send(
      {
        method: 'POST',
        path: '/calendars',
        body: JSON.stringify({
          summary: calendar.name,
          description: markerText(calendar.marker),
          timeZone: calendar.timeZone,
        }),
      },
      signal ? { signal } : {},
    );
  } catch (error) {
    // Una solicitud que pudo salir y no tuvo respuesta no permite afirmar que no se creó.
    return error instanceof CalendarAuthError ? { kind: 'autorizacion' } : { kind: 'incierto' };
  }
  if (response.status === 200) {
    try {
      const id = (JSON.parse(response.body) as { id?: unknown }).id;
      if (typeof id === 'string' && id !== '') return { kind: 'creado', id };
    } catch {
      // cae abajo
    }
    return { kind: 'incierto' };
  }
  if (response.status === 401) return { kind: 'autorizacion' };
  // 400, 403 (que no sea de límite de uso) y 404: Google rechazó antes de crear nada. Un límite
  // de uso, 5xx o cualquier otro estado no permiten concluirlo.
  const reasons = reasonsOf(response.body);
  const rate = reasons.some((r) => RATE_LIMIT_REASONS.includes(r));
  const definitive =
    response.status === 400 || response.status === 404 || (response.status === 403 && !rate);
  return definitive ? { kind: 'rechazado' } : { kind: 'incierto' };
}

export type ProbeOutcome =
  | { kind: 'accesible'; name: string; description: string }
  /** 404 o 403: no existe, o no es accesible con esta cuenta y este cliente. */
  | { kind: 'inaccesible' }
  | { kind: 'autorizacion' }
  | { kind: 'sin_red' }
  | { kind: 'incierto' };

/** `calendars.get`: el ámbito mínimo lo admite solo para calendarios creados por este cliente. */
export async function probeCalendar(
  api: GoogleApi,
  calendarId: string,
  signal?: AbortSignal,
): Promise<ProbeOutcome> {
  let response;
  try {
    response = await api.send(
      { method: 'GET', path: `/calendars/${encodeURIComponent(calendarId)}` },
      signal ? { signal } : {},
    );
  } catch (error) {
    if (error instanceof CalendarAuthError) return { kind: 'autorizacion' };
    return (error as { code?: string }).code === 'sin_red'
      ? { kind: 'sin_red' }
      : { kind: 'incierto' };
  }
  if (response.status === 200) {
    try {
      const body = JSON.parse(response.body) as {
        id?: unknown;
        summary?: unknown;
        description?: unknown;
      };
      if (body.id === calendarId) {
        return {
          kind: 'accesible',
          name: typeof body.summary === 'string' ? body.summary : '',
          description: typeof body.description === 'string' ? body.description : '',
        };
      }
    } catch {
      // cae abajo
    }
    return { kind: 'incierto' };
  }
  if (response.status === 401) return { kind: 'autorizacion' };
  if (response.status === 404 || response.status === 403) {
    const rate = reasonsOf(response.body).some((r) => RATE_LIMIT_REASONS.includes(r));
    return rate ? { kind: 'incierto' } : { kind: 'inaccesible' };
  }
  return { kind: 'incierto' };
}
