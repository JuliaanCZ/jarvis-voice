import { formatPath, type Finding } from './report.js';

const SECRET_KEY = /(token|secret|password|passwd|api_?key|private_?key|client_?secret|refresh)/i;

const TOKEN_PATTERNS = [
  /^gh[pousr]_/,
  /^github_pat_/,
  /^sk-/,
  /^AIza/,
  /^GOCSPX-/,
  /^xox[abpr]-/,
  /^ya29\./,
  /^1\/\//,
  /-----BEGIN/,
];

const REAL_SKILL_ID = /amzn1\.ask\.skill\.(?!00000000-0000-0000-0000-000000000000)/;

// El ID de la skill tiene su sitio previsto: ahí no cuenta como secreto.
const SKILL_ID_PATH = 'alexa.skillId';

function hasSecretShape(value: string, path: string): boolean {
  if (TOKEN_PATTERNS.some((pattern) => pattern.test(value))) return true;
  return path !== SKILL_ID_PATH && REAL_SKILL_ID.test(value);
}

/**
 * Recorre el YAML ya leído, antes del esquema.
 * Los hallazgos llevan la ruta y nunca el valor.
 */
export function findSecrets(root: unknown): Finding[] {
  const findings: Finding[] = [];
  const ancestors = new Set<object>();

  const visit = (value: unknown, segments: PropertyKey[], underSecretKey: boolean): void => {
    if (typeof value === 'string') {
      const path = formatPath(segments);
      if (underSecretKey && !value.startsWith('secret://')) {
        findings.push({
          path,
          message: `posible secreto en ${path}: usa una referencia secret://`,
        });
      } else if (hasSecretShape(value, path)) {
        findings.push({ path, message: `valor con forma de secreto en ${path}` });
      }
      return;
    }
    if (typeof value !== 'object' || value === null || ancestors.has(value)) return;

    ancestors.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...segments, index], underSecretKey));
    } else {
      for (const [key, item] of Object.entries(value)) {
        visit(item, [...segments, key], SECRET_KEY.test(key));
      }
    }
    ancestors.delete(value);
  };

  visit(root, [], false);
  return findings;
}
