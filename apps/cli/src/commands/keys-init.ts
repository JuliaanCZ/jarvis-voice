import {
  KeyUnavailableError,
  MemoryKeyProvider,
  type KeyBackend,
  type KeyProvider,
} from '@jarvis/security';

import { systemKeyProvider } from '../system-key.js';
import type { Output } from './config-validate.js';

const providerFor = (backend: KeyBackend): KeyProvider =>
  backend === 'dpapi' ? systemKeyProvider() : new MemoryKeyProvider();

/** Nunca imprime la clave. Códigos de salida: 0 bien, 1 el backend no está disponible. */
export async function keysInit(
  backend: KeyBackend,
  output: Output,
  create: (backend: KeyBackend) => KeyProvider = providerFor,
): Promise<number> {
  try {
    const result = await create(backend).init();
    if (backend === 'memory') {
      output.out(
        'backend memory: la clave dura lo que dura el proceso y no se guarda; sirve para la demo y las pruebas',
      );
    } else if (result === 'creada') {
      output.out('clave maestra creada en el Administrador de credenciales de Windows');
    } else {
      output.out('la clave maestra ya existía; no se cambió');
    }
    return 0;
  } catch (error) {
    if (!(error instanceof KeyUnavailableError)) throw error;
    output.err(error.message);
    return 1;
  }
}
