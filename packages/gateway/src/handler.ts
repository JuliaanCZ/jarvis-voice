/**
 * El gateway como función pura: una solicitud HTTP entra, una respuesta sale. No abre sockets
 * (eso es de `listener.ts`) y no registra cuerpos, cabeceras ni texto dictado: solo un motivo
 * enumerado por solicitud.
 */
import type { Endpoint, RequestHeaders } from '@jarvis/alexa';

import type { SlidingWindowLimiter } from './rate-limit.js';

export const GATEWAY_PATH = '/alexa';
/** Alexa envía solicitudes de pocos KB; más de 64 KB no es de Alexa. */
export const MAX_BODY_BYTES = 64 * 1024;

export type GatewayReason =
  | 'atendida'
  | 'ruta'
  | 'metodo'
  | 'tamano'
  | 'tasa'
  | 'firma'
  | 'tiempo'
  | 'forma'
  | 'skill_ajena'
  | 'error';

export interface GatewayRequest {
  method: string | undefined;
  url: string | undefined;
  headers: RequestHeaders;
  body: Buffer;
}

export interface GatewayResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface GatewayOptions {
  endpoint: Pick<Endpoint, 'process'>;
  limiter: SlidingWindowLimiter;
  /** Un motivo enumerado y nada más. */
  log?: (status: number, reason: GatewayReason) => void;
}

const empty = (status: number, headers: Record<string, string> = {}): GatewayResponse => ({
  status,
  headers,
  body: '',
});

export class Gateway {
  constructor(private readonly options: GatewayOptions) {}

  #done(response: GatewayResponse, reason: GatewayReason): GatewayResponse {
    this.options.log?.(response.status, reason);
    return response;
  }

  /**
   * Lo que se decide sin leer el cuerpo: solo `POST /alexa` es operativa. `undefined` significa
   * que se puede seguir.
   */
  precheck(
    method: string | undefined,
    url: string | undefined,
    headers: RequestHeaders,
  ): GatewayResponse | undefined {
    if (url !== GATEWAY_PATH) return this.#done(empty(404), 'ruta');
    if (method !== 'POST') return this.#done(empty(405, { allow: 'POST' }), 'metodo');
    const length = headers['content-length'];
    if (typeof length === 'string' && Number(length) > MAX_BODY_BYTES) {
      return this.#done(empty(413), 'tamano');
    }
    return undefined;
  }

  /** El cuerpo pasó del tope mientras se leía (sin Content-Length). */
  tooLarge(): GatewayResponse {
    return this.#done(empty(413), 'tamano');
  }

  async handle(request: GatewayRequest): Promise<GatewayResponse> {
    const early = this.precheck(request.method, request.url, request.headers);
    if (early) return early;
    if (request.body.byteLength > MAX_BODY_BYTES) return this.#done(empty(413), 'tamano');
    if (!this.options.limiter.allow()) {
      return this.#done(empty(429, { 'retry-after': '60' }), 'tasa');
    }
    try {
      const result = await this.options.endpoint.process(
        request.body.toString('utf8'),
        request.headers,
      );
      if (result.status === 400) return this.#done(empty(400), result.reason);
      return this.#done(
        {
          status: 200,
          headers: { 'content-type': 'application/json;charset=utf-8' },
          body: JSON.stringify(result.body),
        },
        'atendida',
      );
    } catch {
      // Nunca se devuelve ni se registra el detalle: podría contener texto dictado.
      return this.#done(empty(500), 'error');
    }
  }
}
