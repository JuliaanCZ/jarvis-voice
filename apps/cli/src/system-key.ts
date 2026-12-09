import { KeyUnavailableError, WindowsKeyProvider, type KeyProvider } from '@jarvis/security';

/**
 * El almacén real de Windows. `JARVIS_SIN_ALMACEN_DEL_SISTEMA=1` lo desactiva (solo puede
 * negar, nunca sustituirlo): las pruebas automáticas nunca lo tocan.
 */
export function systemKeyProvider(): KeyProvider {
  if (process.env['JARVIS_SIN_ALMACEN_DEL_SISTEMA'] !== '1') return new WindowsKeyProvider();
  const unavailable = async (): Promise<never> => {
    throw new KeyUnavailableError('el almacén del sistema está desactivado');
  };
  return { backend: 'dpapi', getKey: unavailable, init: unavailable };
}
