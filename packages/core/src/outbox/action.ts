/** La cola de acciones (outbox): lo que Jarvis debe hacer fuera del proceso y en qué punto va. */

/**
 * - `pendiente`: aprobada y sin tocar el calendario.
 * - `en_vuelo`: se reclamó (la aprobación quedó consumida) y la solicitud está en curso.
 * - `incierta`: pudo llegar al calendario o no; se verifica antes de repetir.
 * - `hecha`: el evento está en el calendario con el hash de la propuesta.
 * - `requiere_aprobacion`: sigue sin hacerse y no puede hacerse con la autorización que había;
 *   pide una nueva sobre la misma propuesta y el mismo identificador.
 * - `cancelada_por_usuario`: el evento existe cancelado: lo borró la persona y nunca se recrea.
 * - `fallida`: no se repite (el identificador está ocupado por otro contenido, o no hay contenido).
 */
export type ActionStatus =
  | 'pendiente'
  | 'en_vuelo'
  | 'incierta'
  | 'hecha'
  | 'requiere_aprobacion'
  | 'cancelada_por_usuario'
  | 'fallida';

export const OPEN_STATUSES: readonly ActionStatus[] = [
  'pendiente',
  'en_vuelo',
  'incierta',
  'requiere_aprobacion',
];

export interface Action {
  id: string;
  owner: string;
  type: 'calendar.create';
  /** Hay una sola acción por propuesta: la reaprobación la reutiliza. */
  proposalId: string;
  /** La aprobación vigente de esta acción. */
  approvalId: string;
  /** El identificador idempotente (`jv…`), fijo durante toda la vida de la propuesta. */
  eventId: string;
  status: ActionStatus;
  /** Intentos con la aprobación vigente (vuelve a 0 con una aprobación nueva). */
  attempts: number;
  /** La época del último reclamo. */
  epoch: string | null;
  /** Código enumerado del último motivo de espera o fallo. */
  errorCode: string | null;
  /** Cuándo vence la espera para el siguiente intento; solo en `incierta`. */
  retryAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export const MAX_ATTEMPTS = 3;
/** Espera exponencial: 1 s, 2 s y 4 s. */
export const BASE_BACKOFF_MS = 1_000;

export const backoff = (attempts: number): number =>
  BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1);

export const isOpen = (action: Action): boolean => OPEN_STATUSES.includes(action.status);
