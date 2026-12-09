const ZONES: ReadonlySet<string> = new Set(Intl.supportedValuesOf('timeZone'));

/** Solo zonas IANA canónicas; no se admiten desfases como GMT-5. */
export function isValidTimeZone(zone: string): boolean {
  return ZONES.has(zone);
}
