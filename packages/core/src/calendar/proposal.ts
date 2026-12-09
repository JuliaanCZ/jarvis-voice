/** Propuestas de evento y las aprobaciones que las autorizan (plan §3.5). */
import type { EventPayload } from './event.js';

export type ProposalType = 'calendar.create';

/** Lo que se aprobó guardar. El contenido es cifrado y se retira a los 30 días; el hash se conserva. */
export interface Proposal {
  id: string;
  owner: string;
  type: ProposalType;
  /** `null` cuando la purga retiró el contenido. */
  payload: EventPayload | null;
  payloadHash: string;
  /** `jv_dedupe`: la clave de duplicado semántico. */
  dedupeKey: string;
  /** El calendario de destino. */
  destination: string;
  createdAt: number;
  updatedAt: number;
}

/** La autorización de una propuesta: un solo uso, ligada a su hash, a la sesión y a la época. */
export interface Approval {
  id: string;
  owner: string;
  proposalId: string;
  payloadHash: string;
  destination: string;
  channel: 'voz';
  epoch: string;
  sessionHash: string;
  authorizedAt: number;
  expiresAt: number;
  consumedAt: number | null;
}
