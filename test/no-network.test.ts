import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return name.endsWith('.ts') ? [path] : [];
  });
}

/** El gateway es el único que escucha, y solo en 127.0.0.1 (ver las pruebas del propio archivo). */
const LISTENER = join('packages', 'gateway', 'src', 'listener.ts');
/** La devolución de llamada temporal de OAuth: otro servidor, también solo en 127.0.0.1. */
const CALLBACK = join('packages', 'calendar-google', 'src', 'callback.ts');
/** El único archivo que habla con Google (PR-5): solo HTTPS y solo los servidores de Google. */
const GOOGLE_TRANSPORT = join('packages', 'calendar-google', 'src', 'transport.ts');

const code = ['packages', 'apps'].flatMap((folder) =>
  readdirSync(join(ROOT, folder)).flatMap((name) => sources(join(ROOT, folder, name, 'src'))),
);

/** Importaciones y llamadas que abren conexiones. El almacén de claves es local, no de red. */
const NETWORK =
  /from ['"]node:(net|dgram|dns|tls|http|https|http2)['"]|from ['"](net|dgram|dns|tls|http|https|http2)['"]|\bfetch\(|new WebSocket\(|XMLHttpRequest|from ['"](undici|axios|node-fetch|ws)['"]/;

describe('ningún paquete abre conexiones de red', () => {
  it('revisa el código de cada paquete', () => {
    expect(code.length).toBeGreaterThan(20);
  });

  it.each(
    code
      .map((file) => [file.slice(ROOT.length)] as const)
      .filter(([file]) => file !== LISTENER && file !== CALLBACK && file !== GOOGLE_TRANSPORT),
  )('%s', (file) => {
    expect(readFileSync(join(ROOT, file), 'utf8')).not.toMatch(NETWORK);
  });
});

describe('la devolución de llamada de OAuth escucha solo en el bucle local y un puerto dinámico', () => {
  const callback = readFileSync(join(ROOT, CALLBACK), 'utf8');

  it('usa node:http, la dirección fija 127.0.0.1 y el puerto 0', () => {
    expect(callback).toMatch(/LISTEN_HOST = '127\.0\.0\.1'/);
    expect(callback).toContain('host: LISTEN_HOST, port: 0');
    expect(callback).not.toMatch(
      /0\.0\.0\.0|'::'|localhost|\bnet\b|node:(https|http2|tls|dgram|dns|net)/,
    );
    expect(callback).not.toMatch(/fetch\(|WebSocket/);
  });

  it('solo se importa desde el paquete de Google y nunca desde el gateway', () => {
    const importers = code.filter((file) =>
      /from '\.\/callback\.js'/.test(readFileSync(file, 'utf8')),
    );
    expect(importers.every((file) => file.includes(join('packages', 'calendar-google')))).toBe(
      true,
    );
  });
});

describe('solo el transporte de Google sale a Internet, y solo a Google', () => {
  it('ese archivo usa fetch, HTTPS, una lista fija de servidores y no sigue redirecciones', () => {
    const transport = readFileSync(join(ROOT, GOOGLE_TRANSPORT), 'utf8');
    expect(transport).toMatch(/\bfetch\(/);
    expect(transport).toContain("['www.googleapis.com', 'oauth2.googleapis.com']");
    expect(transport).toContain("url.protocol !== 'https:'");
    expect(transport).toContain("redirect: 'error'");
    expect(transport).not.toMatch(/from ['"](node:)?(net|dgram|dns|tls|http|https|http2)['"]/);
    expect(transport).not.toMatch(/\.listen\(|createServer\(|new WebSocket\(/);
  });

  it('ningún otro archivo de ese paquete abre conexiones', () => {
    const own = sources(join(ROOT, 'packages', 'calendar-google', 'src')).filter(
      (file) => !file.endsWith(GOOGLE_TRANSPORT) && !file.endsWith(CALLBACK),
    );
    expect(own.length).toBeGreaterThan(3);
    for (const file of own) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(NETWORK);
    }
  });
});

describe('el gateway es el único que escucha, y solo en el bucle local', () => {
  const listener = readFileSync(join(ROOT, LISTENER), 'utf8');

  it('solo usa node:http y la dirección fija 127.0.0.1', () => {
    expect(listener).toMatch(/LISTEN_HOST = '127\.0\.0\.1'/);
    expect(listener).toContain('host: LISTEN_HOST');
    expect(listener).not.toMatch(
      /0\.0\.0\.0|'::'|localhost|\bnet\b|node:(https|http2|tls|dgram|dns|net)/,
    );
    expect(listener).not.toMatch(/fetch\(|WebSocket/);
  });

  it('ningún otro archivo escucha ni crea servidores', () => {
    const others = code.filter((file) => !file.endsWith(LISTENER) && !file.endsWith(CALLBACK));
    for (const file of others) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/\.listen\(|createServer\(/);
    }
  });
});
