import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { DecryptionError, deriveKeys, FieldCipher } from '../src/cipher.js';

const context = { installationId: 'jv-1', table: 'fragments', column: 'text', id: 'b-1:1' };
const cipher = new FieldCipher(randomBytes(32));
const secret = 'canario ñandú 🦜';

describe('cifrado de campos', () => {
  it('recupera el texto y no lo contiene en claro', () => {
    const blob = cipher.encrypt(secret, context);
    expect(blob.includes(Buffer.from('canario'))).toBe(false);
    expect(cipher.decrypt(new Uint8Array(blob), context)).toBe(secret);
  });

  it('usa un nonce nuevo en cada operación', () => {
    const nonces = new Set(
      Array.from({ length: 200 }, () => cipher.encrypt(secret, context).subarray(1, 13).toString()),
    );
    expect(nonces.size).toBe(200);
  });

  it.each(['installationId', 'table', 'column', 'id'] as const)('el AAD vincula %s', (field) => {
    const blob = cipher.encrypt(secret, context);
    expect(() => cipher.decrypt(blob, { ...context, [field]: 'otro' })).toThrow(DecryptionError);
  });

  it('detecta cualquier byte alterado, datos cortos y claves distintas', () => {
    const blob = cipher.encrypt(secret, context);
    for (const index of [0, 1, 13, blob.length - 1]) {
      const altered = Buffer.from(blob);
      altered[index] = altered[index]! ^ 1;
      expect(() => cipher.decrypt(altered, context)).toThrow(DecryptionError);
    }
    expect(() => cipher.decrypt(blob.subarray(0, 20), context)).toThrow(DecryptionError);
    expect(() => new FieldCipher(randomBytes(32)).decrypt(blob, context)).toThrow(DecryptionError);
  });
});

describe('derivación', () => {
  const master = randomBytes(32);

  it('las huellas dependen del dominio, del valor y de la instalación', () => {
    const one = deriveKeys(master, 'jv-1').fingerprint;
    const two = deriveKeys(master, 'jv-2').fingerprint;
    const values = [
      one('usuario', 'a'),
      one('sesion', 'a'),
      one('usuario', 'b'),
      two('usuario', 'a'),
    ];
    expect(new Set(values).size).toBe(4);
    expect(deriveKeys(master, 'jv-1').fingerprint('usuario', 'a')).toBe(values[0]);
  });

  it('otra instalación no puede descifrar', () => {
    const blob = deriveKeys(master, 'jv-1').cipher.encrypt(secret, context);
    expect(() => deriveKeys(master, 'jv-2').cipher.decrypt(blob, context)).toThrow(DecryptionError);
  });
});
