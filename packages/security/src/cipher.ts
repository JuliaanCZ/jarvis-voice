/** Cifrado de campos con AES-256-GCM y huellas con clave (plan §3.5). */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const FORMAT = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** Dónde vive el dato. Un texto cifrado movido a otro sitio no se puede descifrar. */
export interface FieldContext {
  installationId: string;
  table: string;
  column: string;
  id: string;
}

export class DecryptionError extends Error {
  constructor() {
    super('no se pudo descifrar: clave distinta o dato alterado');
    this.name = 'DecryptionError';
  }
}

/** Codificación sin ambigüedad de `installation_id ‖ tabla ‖ columna ‖ id`. */
const additionalData = (c: FieldContext) =>
  Buffer.from(JSON.stringify([c.installationId, c.table, c.column, c.id]), 'utf8');

export class FieldCipher {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    this.#key = Buffer.from(key);
  }

  /** Formato: versión ‖ nonce ‖ etiqueta ‖ cifrado. El nonce es nuevo en cada operación. */
  encrypt(plaintext: string, context: FieldContext): Buffer {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(additionalData(context));
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([FORMAT]), nonce, cipher.getAuthTag(), body]);
  }

  decrypt(blob: Uint8Array, context: FieldContext): string {
    const data = Buffer.from(blob);
    const header = 1 + NONCE_BYTES + TAG_BYTES;
    if (data.length < header || data[0] !== FORMAT) throw new DecryptionError();
    try {
      const nonce = data.subarray(1, 1 + NONCE_BYTES);
      const decipher = createDecipheriv('aes-256-gcm', this.#key, nonce, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(additionalData(context));
      decipher.setAuthTag(data.subarray(1 + NONCE_BYTES, header));
      const body = Buffer.concat([decipher.update(data.subarray(header)), decipher.final()]);
      return body.toString('utf8');
    } catch {
      throw new DecryptionError();
    }
  }
}

export type FingerprintDomain =
  | 'usuario'
  | 'sesion'
  | 'solicitud'
  | 'contenido'
  | 'propuesta'
  | 'duplicado'
  | 'evento'
  | 'lectura'
  | 'persona'
  /** El código de cuatro dígitos de una ventana de emparejamiento. */
  | 'emparejamiento';

/** HMAC con clave propia: sin ella no se puede adivinar el valor probando candidatos. */
export type Fingerprint = (domain: FingerprintDomain, value: string) => string;

export interface Keys {
  cipher: FieldCipher;
  fingerprint: Fingerprint;
}

/** Deriva de la clave maestra una subclave por uso y por instalación (HKDF-SHA256). */
export function deriveKeys(master: Buffer, installationId: string): Keys {
  const derive = (use: string) =>
    Buffer.from(hkdfSync('sha256', master, installationId, `jarvis/v1/${use}`, 32));
  const identityKey = derive('identidad');
  return {
    cipher: new FieldCipher(derive('campos')),
    fingerprint: (domain, value) =>
      createHmac('sha256', identityKey)
        .update(JSON.stringify([domain, value]))
        .digest('hex'),
  };
}
