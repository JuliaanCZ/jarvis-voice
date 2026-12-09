/**
 * Un «proceso» de `keys init` contra un almacén simulado compartido en un archivo. Lo lanza la
 * prueba de concurrencia. Nunca toca el Administrador de credenciales de Windows.
 *
 * Los dos procesos empiezan a la vez (línea de salida común).
 *
 * Argumentos: archivo del almacén, archivo del bloqueo (o `sin-bloqueo`), pausa en ms.
 */
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname } from 'node:path';

import { fileLock, WindowsKeyProvider, type CredentialEntry } from '../../src/index.js';

const [storeFile, lockFile, pause] = process.argv.slice(2) as [string, string, string];
const eventsFile = `${storeFile}.eventos`;

const read = (): number[] | null =>
  existsSync(storeFile) ? (JSON.parse(readFileSync(storeFile, 'utf8')) as number[] | null) : null;
/** Escritura atómica: ningún proceso lee un archivo a medias. */
const save = (value: string) => {
  const temporary = `${storeFile}.${process.pid}.tmp`;
  writeFileSync(temporary, value);
  renameSync(temporary, storeFile);
};
const log = (event: string) => appendFileSync(eventsFile, `${event}\n`);
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const entry: CredentialEntry = {
  getSecret() {
    const secret = read();
    log(secret ? 'lee:hay' : 'lee:vacio');
    // Otro proceso puede escribir justo aquí, entre leer y escribir: se ensancha esa ventana.
    if (!secret) sleep(Number(pause));
    return secret;
  },
  setSecret(secret) {
    log('escribe');
    save(JSON.stringify([...secret]));
  },
  deleteCredential() {
    log('borra');
    save('null');
    return true;
  },
};

const provider = new WindowsKeyProvider({
  platform: 'win32',
  openEntry: async () => entry,
  listCredentials: () => (read() ? '  Destino: LegacyGeneric:target=clave-maestra.jarvis\r\n' : ''),
  withInitLock: lockFile === 'sin-bloqueo' ? (work) => work() : fileLock(lockFile),
});

// Línea de salida: ninguno empieza hasta que los dos han cargado, para que la prueba no dependa de
// cuánto tarde en arrancar cada proceso.
writeFileSync(`${storeFile}.listo.${process.pid}`, '');
const prefix = `${basename(storeFile)}.listo.`;
const started = Date.now();
while (
  readdirSync(dirname(storeFile)).filter((name) => name.startsWith(prefix)).length < 2 &&
  Date.now() - started < 20_000
) {
  sleep(10);
}

try {
  console.log(JSON.stringify({ resultado: await provider.init() }));
} catch (error) {
  console.log(JSON.stringify({ error: (error as Error).message }));
}
