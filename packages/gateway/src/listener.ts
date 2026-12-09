/**
 * El único archivo de Jarvis que abre un socket de escucha, y solo en el bucle local: Tailscale
 * Funnel llega hasta aquí desde la misma máquina. No hay opción para cambiar la dirección.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { MAX_BODY_BYTES, type Gateway, type GatewayResponse } from './handler.js';

export const LISTEN_HOST = '127.0.0.1';
export const DEFAULT_PORT = 7001;

function send(response: ServerResponse, result: GatewayResponse): void {
  response.writeHead(result.status, {
    ...result.headers,
    'content-length': Buffer.byteLength(result.body),
    connection: 'close',
  });
  response.end(result.body);
}

/** Lee el cuerpo hasta el tope; pasado el tope, deja de leer. */
function readBody(request: IncomingMessage): Promise<Buffer | 'grande'> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        request.removeAllListeners('data');
        resolve('grande');
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

export interface ListenerOptions {
  /** 0 pide un puerto libre (pruebas). */
  port?: number;
}

export async function startListener(
  gateway: Gateway,
  options: ListenerOptions = {},
): Promise<{ server: Server; port: number; close(): Promise<void> }> {
  const server = createServer({ maxHeaderSize: 8 * 1024 }, (request, response) => {
    const early = gateway.precheck(request.method, request.url, request.headers);
    if (early) {
      send(response, early);
      request.destroy();
      return;
    }
    void (async () => {
      try {
        const body = await readBody(request);
        if (body === 'grande') {
          send(
            response,
            await gateway.handle({
              ...fromRequest(request),
              body: Buffer.alloc(MAX_BODY_BYTES + 1),
            }),
          );
          request.destroy();
          return;
        }
        send(response, await gateway.handle({ ...fromRequest(request), body }));
      } catch {
        send(response, { status: 500, headers: {}, body: '' });
      }
    })();
  });
  // Un cliente lento no mantiene conexiones abiertas.
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  server.keepAliveTimeout = 1_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: options.port ?? DEFAULT_PORT, host: LISTEN_HOST }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port =
    typeof address === 'object' && address ? address.port : (options.port ?? DEFAULT_PORT);
  return {
    server,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const fromRequest = (request: IncomingMessage) => ({
  method: request.method,
  url: request.url,
  headers: request.headers,
});
