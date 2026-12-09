/**
 * El punto de entrada de una solicitud HTTP ya aceptada por el gateway: cuerpo original y cabeceras.
 * Devuelve solo lo que el gateway debe responder; nunca registra el cuerpo.
 */
import type { AlexaResponse } from './respond.js';
import type { AlexaService } from './service.js';
import type { Rejection, RequestHeaders, RequestVerifier } from './verify.js';

export type EndpointResult =
  { status: 200; body: AlexaResponse } | { status: 400; reason: Rejection };

export type EndpointEvent = { kind: 'rechazada'; reason: Rejection } | { kind: 'atendida' };

export interface EndpointDeps {
  verifier: RequestVerifier;
  service: AlexaService;
  /** Solo metadatos: un motivo enumerado, nunca texto dictado ni cabeceras. */
  onEvent?: (event: EndpointEvent) => void;
}

export class Endpoint {
  constructor(private readonly deps: EndpointDeps) {}

  async process(body: string, headers: RequestHeaders): Promise<EndpointResult> {
    const verified = await this.deps.verifier.verify(body, headers);
    if (!verified.ok) {
      this.deps.onEvent?.({ kind: 'rechazada', reason: verified.reason });
      if (verified.reason === 'skill_ajena') await this.deps.service.foreignSkill();
      return { status: 400, reason: verified.reason };
    }
    const response = await this.deps.service.handle(verified.envelope);
    this.deps.onEvent?.({ kind: 'atendida' });
    return { status: 200, body: response };
  }
}
