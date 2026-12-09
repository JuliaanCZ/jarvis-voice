export const SUPPORTED_LOCALES: readonly string[] = ['es-US'];

export function isSupportedLocale(locale: string): boolean {
  return SUPPORTED_LOCALES.includes(locale);
}
