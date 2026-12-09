/**
 * Verificación de una solicitud de Alexa, sobre el cuerpo original y en este orden:
 * firma → ventana de autenticidad → forma → ID de la skill.
 *
 * Esta ventana (150 s como máximo, la de Amazon) solo dice si la solicitud es auténtica y reciente.
 * La regla de Jarvis de 6 s para solicitudes con efecto es otra cosa y la aplica el núcleo con la
 * marca de tiempo de la solicitud.
 */
import {
  SkillRequestSignatureVerifier,
  TimestampVerifier,
  type Verifier,
} from 'ask-sdk-express-adapter';

import { applicationIds, parseEnvelope, type AlexaEnvelope } from './envelope.js';

/** El máximo que permite Amazon: el verificador oficial lo recorta si se pide más. */
export const AUTHENTICITY_WINDOW_MS = 150_000;

/** Las cabeceras de la solicitud, en minúsculas como las entrega Node. Sin depender de `node:http`. */
export type RequestHeaders = Record<string, string | string[] | undefined>;

export type Rejection = 'firma' | 'tiempo' | 'forma' | 'skill_ajena';

export type Verified = { ok: true; envelope: AlexaEnvelope } | { ok: false; reason: Rejection };

export interface RequestVerifierOptions {
  /** La firma y la cadena de certificados. Los verificadores falsos son solo para pruebas. */
  signature: Verifier;
  /** La ventana de antigüedad. Por omisión, el verificador oficial con 150 s. */
  timestamp?: Verifier;
  skillId: string;
  /** El reloj con que se rechaza una solicitud con fecha futura. */
  now?: () => number;
}

/** Producción: los verificadores oficiales de `ask-sdk-express-adapter`. */
export function officialVerifiers(): { signature: Verifier; timestamp: Verifier } {
  return {
    signature: new SkillRequestSignatureVerifier(),
    timestamp: new TimestampVerifier(AUTHENTICITY_WINDOW_MS),
  };
}

export class RequestVerifier {
  readonly #signature: Verifier;
  readonly #timestamp: Verifier;
  readonly #skillId: string;
  readonly #now: () => number;

  constructor(options: RequestVerifierOptions) {
    this.#signature = options.signature;
    this.#timestamp = options.timestamp ?? new TimestampVerifier(AUTHENTICITY_WINDOW_MS);
    this.#skillId = options.skillId;
    this.#now = options.now ?? Date.now;
  }

  async verify(body: string, headers: RequestHeaders): Promise<Verified> {
    try {
      await this.#signature.verify(body, headers);
    } catch {
      return { ok: false, reason: 'firma' };
    }
    const parsed = parseEnvelope(body);
    if (!parsed.ok) return { ok: false, reason: 'forma' };
    const { envelope } = parsed;
    try {
      await this.#timestamp.verify(body);
    } catch {
      return { ok: false, reason: 'tiempo' };
    }

    // El verificador oficial solo rechaza lo antiguo: una fecha del futuro también es sospechosa.
    const sentAt = Date.parse(envelope.request.timestamp);
    if (sentAt - this.#now() > AUTHENTICITY_WINDOW_MS) return { ok: false, reason: 'tiempo' };

    // El ID de la skill consta en el contexto y en la sesión: todos deben ser el de Jarvis.
    if (applicationIds(envelope).some((id) => id !== this.#skillId)) {
      return { ok: false, reason: 'skill_ajena' };
    }
    return { ok: true, envelope };
  }
}
