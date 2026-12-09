/**
 * El archivo de cliente OAuth que descarga la consola de Google («Descargar JSON»). Vive fuera del
 * repositorio (ver docs/setup/google-calendar.md), así que aquí solo se lee y se valida: nunca se
 * copia, se registra ni se incluye en un mensaje de error.
 */
import { readFileSync } from 'node:fs';

import { TOKEN_ENDPOINT, type ClientCredentials } from './oauth.js';

export type ClientFileProblem =
  'no_existe' | 'no_legible' | 'no_es_de_escritorio' | 'incompleto' | 'servidor_ajeno';

export class ClientFileError extends Error {
  constructor(readonly problem: ClientFileProblem) {
    super(`archivo de cliente OAuth no utilizable (${problem})`);
    this.name = 'ClientFileError';
  }
}

interface InstalledClient {
  client_id?: unknown;
  client_secret?: unknown;
  token_uri?: unknown;
  redirect_uris?: unknown;
}

/**
 * Solo acepta un cliente de tipo «Aplicación de escritorio» (`installed`). Las credenciales no se
 * envían a un `token_uri` que no sea el de Google, aunque el archivo lo diga.
 */
export function parseClientFile(text: string): ClientCredentials {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ClientFileError('no_legible');
  }
  const root = value as { installed?: InstalledClient; web?: unknown } | null;
  if (!root || typeof root !== 'object') throw new ClientFileError('no_legible');
  if (!root.installed) throw new ClientFileError('no_es_de_escritorio');
  const { client_id, client_secret, token_uri } = root.installed;
  if (typeof client_id !== 'string' || !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(client_id)) {
    throw new ClientFileError('incompleto');
  }
  if (token_uri !== undefined && token_uri !== TOKEN_ENDPOINT) {
    throw new ClientFileError('servidor_ajeno');
  }
  return {
    clientId: client_id,
    clientSecret: typeof client_secret === 'string' && client_secret !== '' ? client_secret : null,
  };
}

export function readClientFile(path: string): ClientCredentials {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ClientFileError(
      (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no_existe' : 'no_legible',
    );
  }
  return parseClientFile(text);
}
