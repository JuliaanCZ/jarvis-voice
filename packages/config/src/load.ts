import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { LineCounter, parseDocument } from 'yaml';

import { calibrationKey, PHRASE_INTENTS, readCalibration } from './calibration.js';
import { safeText, type Finding, type ValidationResult } from './report.js';
import {
  checkRules,
  checkSchema,
  configSchema,
  EXAMPLE_INSTALLATION_ID,
  type JarvisConfig,
  valueAt,
  ZERO_SKILL_ID,
} from './schema.js';
import { findSecrets } from './secrets-guard.js';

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

export interface ValidateOptions {
  /** Convierte los avisos en errores. */
  strict?: boolean;
  /** Carpeta contra la que se resuelve `calibrationFile`. */
  baseDir?: string;
}

/** Avisos W1–W3 y errores del archivo de calibración. No aplican en la demo. */
function checkReadiness(raw: unknown, baseDir: string) {
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  const at = (path: string) => valueAt(raw, path.split('.'));
  if (at('installation.mode') === 'demo') return { errors, warnings };

  if (at('alexa.skillId') === ZERO_SKILL_ID) {
    warnings.push({
      path: 'alexa.skillId',
      message: 'skillId de ejemplo: reemplázalo por el de tu skill',
    });
  }
  if (at('installation.id') === EXAMPLE_INSTALLATION_ID) {
    warnings.push({
      path: 'installation.id',
      message: 'installation.id de ejemplo: genera uno propio',
    });
  }

  const file = at('alexa.calibrationFile');
  if (typeof file !== 'string' || file === '') return { errors, warnings };
  const calibration = readCalibration(resolve(baseDir, file));
  if (calibration.status === 'invalid') {
    const path = 'alexa.calibrationFile';
    errors.push({
      path,
      message: `valor inválido en ${path}: el archivo de calibración no se puede leer o no cumple el formato`,
    });
    return { errors, warnings };
  }

  for (const intent of PHRASE_INTENTS) {
    const phrases = at(`alexa.phrases.${intent}`);
    if (!Array.isArray(phrases)) continue;
    phrases.forEach((phrase: unknown, index) => {
      if (typeof phrase !== 'string') return;
      if (calibration.approved.has(calibrationKey(intent, phrase))) return;
      warnings.push({
        path: `alexa.phrases.${intent}[${index}]`,
        message: `frase de control sin calibrar: «${safeText(phrase)}»`,
      });
    });
  }
  return { errors, warnings };
}

export function validateConfigText(text: string, options: ValidateOptions = {}): ValidationResult {
  const parsed = parseYaml(text);
  if ('error' in parsed) return { ok: false, errors: [parsed.error], warnings: [] };

  const raw = parsed.value;
  const secrets = findSecrets(raw);
  const readiness = checkReadiness(raw, options.baseDir ?? process.cwd());
  let errors = [...secrets, ...checkSchema(raw), ...checkRules(raw), ...readiness.errors];
  let { warnings } = readiness;
  if (options.strict) {
    errors = [...errors, ...warnings];
    warnings = [];
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function validateConfigFile(
  file: string,
  options: Omit<ValidateOptions, 'baseDir'> = {},
): ValidationResult {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new ConfigReadError(file);
  }
  return validateConfigText(text, { ...options, baseDir: dirname(resolve(file)) });
}

export interface LoadedConfig {
  result: ValidationResult;
  /** Solo si el resultado es válido. */
  config?: JarvisConfig;
  /** Carpeta del archivo: contra ella se resuelven las rutas relativas (`calibrationFile`). */
  baseDir: string;
}

/** Valida el archivo y, si es válido, devuelve también la configuración ya interpretada. */
export function loadConfigFile(
  file: string,
  options: Omit<ValidateOptions, 'baseDir'> = {},
): LoadedConfig {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new ConfigReadError(file);
  }
  const baseDir = dirname(resolve(file));
  const result = validateConfigText(text, { ...options, baseDir });
  if (!result.ok) return { result, baseDir };
  const parsed = parseYaml(text);
  const config = 'value' in parsed ? configSchema.parse(parsed.value) : undefined;
  return config ? { result, config, baseDir } : { result, baseDir };
}
