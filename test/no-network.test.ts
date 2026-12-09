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

  it.each(code.map((file) => [file.slice(ROOT.length)] as const))('%s', (file) => {
    expect(readFileSync(join(ROOT, file), 'utf8')).not.toMatch(NETWORK);
  });
});
