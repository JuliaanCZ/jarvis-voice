import { readFileSync } from 'node:fs';

import { LineCounter, parseDocument } from 'yaml';

import type { Finding, ValidationResult } from './report.js';
import { checkSchema } from './schema.js';

export class ConfigReadError extends Error {
  constructor(readonly file: string) {
    super(`no se pudo leer ${file}`);
    this.name = 'ConfigReadError';
  }
}

type ParsedYaml = { value: unknown } | { error: Finding };

/** Los mensajes de la librería citan el texto fuente: aquí solo se informa la posición. */
function parseYaml(text: string): ParsedYaml {
  const lineCounter = new LineCounter();
  const syntaxError = (where: string): ParsedYaml => ({
    error: { path: '(raíz)', message: `YAML con errores de sintaxis${where}` },
  });
  try {
    const document = parseDocument(text, { lineCounter, logLevel: 'error' });
    const first = document.errors[0];
    if (first) {
      const { line, col } = lineCounter.linePos(first.pos[0]);
      return syntaxError(` (línea ${line}, columna ${col})`);
    }
    return { value: document.toJS() };
  } catch {
    return syntaxError('');
  }
}

export function validateConfigText(text: string): ValidationResult {
  const parsed = parseYaml(text);
  if ('error' in parsed) return { ok: false, errors: [parsed.error], warnings: [] };

  const errors = checkSchema(parsed.value);
  return { ok: errors.length === 0, errors, warnings: [] };
}

export function validateConfigFile(file: string): ValidationResult {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new ConfigReadError(file);
  }
  return validateConfigText(text);
}
