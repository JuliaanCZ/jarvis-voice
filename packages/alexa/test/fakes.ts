/**
 * La validación simulada de firma existe SOLO aquí, en las pruebas. El código de producción usa
 * únicamente los verificadores oficiales (`officialVerifiers`).
 */
import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

import type { Verifier } from 'ask-sdk-express-adapter';

export const digest = (body: string): string =>
  createHash('sha256').update(body, 'utf8').digest('base64');

/** Acepta si la cabecera `signature-256` es el SHA-256 exacto del cuerpo original. */
export const fakeSignature: Verifier = {
  async verify(body: string, headers: IncomingHttpHeaders = {}) {
    if (headers['signature-256'] !== digest(body)) throw new Error('firma inválida');
  },
};

export const signedHeaders = (body: string): IncomingHttpHeaders => ({
  'signature-256': digest(body),
  signaturecertchainurl: 'https://s3.amazonaws.com/echo.api/echo-api-cert.pem',
});
