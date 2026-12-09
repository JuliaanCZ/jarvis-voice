/**
 * Transporte HTTP hacia Google. Es el único archivo de este paquete que abre conexiones: solo
 * HTTPS, solo los dos servidores de Google que usa Jarvis, sin seguir redirecciones y con un tope
 * para el tamaño de lo que se lee. El resto del paquete recibe un `Transport`, de modo que las
 * pruebas automáticas usan un Google simulado y nunca tocan la red.
 */

export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  /** Texto de la respuesta; nunca se registra: puede contener datos de la persona. */
  body: string;
}

export interface Transport {
  send(request: HttpRequest): Promise<HttpResponse>;
}

/** La solicitud se cortó (por plazo o por una señal): pudo llegar o no. */
export class TransportAbortError extends Error {
  constructor() {
    super('solicitud cortada');
    this.name = 'TransportAbortError';
  }
}

/** No se pudo hablar con el servidor. */
export class TransportNetworkError extends Error {
  constructor() {
    super('sin conexión');
    this.name = 'TransportNetworkError';
  }
}

export const GOOGLE_HOSTS: readonly string[] = ['www.googleapis.com', 'oauth2.googleapis.com'];

/** Más de lo que devuelve cualquier llamada de Jarvis (páginas de 250 eventos). */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** Falla antes de enviar nada si el destino no es de Google o no es HTTPS. */
export function assertGoogleUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !GOOGLE_HOSTS.includes(url.hostname) || url.port !== '') {
    throw new TransportNetworkError();
  }
  return url;
}

const isAbort = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');

/** El transporte real. Los errores no llevan la URL ni el cuerpo. */
export function fetchTransport(): Transport {
  return {
    async send(request) {
      const url = assertGoogleUrl(request.url);
      try {
        const response = await fetch(url, {
          method: request.method,
          headers: request.headers ?? {},
          ...(request.body === undefined ? {} : { body: request.body }),
          ...(request.signal ? { signal: request.signal } : {}),
          redirect: 'error',
        });
        const declared = Number(response.headers.get('content-length') ?? 0);
        if (declared > MAX_RESPONSE_BYTES) throw new TransportNetworkError();
        const text = await response.text();
        if (text.length > MAX_RESPONSE_BYTES) throw new TransportNetworkError();
        return { status: response.status, body: text };
      } catch (error) {
        if (error instanceof TransportNetworkError) throw error;
        if (isAbort(error)) throw new TransportAbortError();
        throw new TransportNetworkError();
      }
    },
  };
}
