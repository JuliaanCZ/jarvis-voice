export interface Finding {
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: Finding[];
  warnings: Finding[];
}

export function formatPath(segments: ReadonlyArray<PropertyKey>): string {
  let path = '';
  for (const segment of segments) {
    if (typeof segment === 'number') path += `[${segment}]`;
    else path += path ? `.${String(segment)}` : String(segment);
  }
  return path || '(raíz)';
}

/** Una línea por hallazgo y una línea final con el veredicto. */
export function formatResult(result: ValidationResult): string {
  return [
    ...result.errors.map((f) => `error ${f.path}: ${f.message}`),
    ...result.warnings.map((f) => `aviso ${f.path}: ${f.message}`),
    result.ok
      ? `configuración válida (${result.warnings.length} avisos)`
      : `configuración inválida (${result.errors.length} errores)`,
  ].join('\n');
}
