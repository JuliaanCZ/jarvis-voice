const LISTED: ReadonlySet<string> = new Set(Intl.supportedValuesOf('timeZone'));

function resolveZone(zone: string): string | undefined {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/**
 * UTC, o un nombre IANA `Área/Lugar` que Node resuelva a una zona listada o a UTC.
 * Se mira el nombre resuelto porque la lista usa nombres antiguos (Asia/Calcutta por
 * Asia/Kolkata). Los desfases fijos (+05:00, GMT-5, Etc/GMT+5) quedan fuera.
 */
export function isValidTimeZone(zone: string): boolean {
  if (zone === 'UTC') return true;
  if (!zone.includes('/')) return false;
  const resolved = resolveZone(zone);
  return resolved !== undefined && (resolved === 'UTC' || LISTED.has(resolved));
}
