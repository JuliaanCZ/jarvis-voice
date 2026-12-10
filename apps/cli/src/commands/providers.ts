/**
 * Qué vías de IA ofrece esta instalación. Todas las reales empiezan deshabilitadas (y la
 * validación de la configuración rechaza habilitarlas hasta el PR-8); la única que puede estar
 * activa es la IA simulada de las pruebas (`testing.fakeAi`), que se presenta siempre como simulada.
 */
import type { JarvisConfig } from '@jarvis/config';
import {
  FAKE_PROFILE,
  FAKE_PROVIDER,
  REAL_PROVIDERS,
  type ProviderCatalog,
  type ProviderOption,
} from '@jarvis/core';

/** Cuánto «tarda» en terminar un pedido la IA simulada si la configuración no lo dice. */
export const DEFAULT_FAKE_DELAY_MS = 20_000;

export function fakeAiSettings(config: JarvisConfig): { enabled: boolean; delayMs: number } {
  const fake = config.testing?.fakeAi;
  return {
    enabled: fake?.enabled === true,
    delayMs: fake?.delaySec === undefined ? DEFAULT_FAKE_DELAY_MS : fake.delaySec * 1000,
  };
}

export function enabledOptions(config: JarvisConfig): ProviderOption[] {
  const options: ProviderOption[] = [];
  for (const info of REAL_PROVIDERS) {
    const entry = config.providers[info.id as 'anthropic' | 'openai' | 'google'];
    if (entry.enabled) {
      options.push({ ...info, profiles: entry.profiles as [string, ...string[]] });
    }
  }
  if (fakeAiSettings(config).enabled) {
    options.push({ ...FAKE_PROVIDER, profiles: [FAKE_PROFILE] });
  }
  return options;
}

/** ¿Sigue habilitada esa vía con ese perfil? Es lo que el motor comprueba antes de enviar. */
export const isEnabledIn =
  (catalog: ProviderCatalog) =>
  (provider: { id: string; profile: string }): boolean =>
    catalog.enabled().some((o) => o.id === provider.id && o.profiles.includes(provider.profile));

/** El catálogo de una instalación; se lee de la configuración una sola vez, al arrancar. */
export function providerCatalog(config: JarvisConfig): ProviderCatalog {
  const options = enabledOptions(config);
  const known = [
    ...REAL_PROVIDERS,
    ...(options.some((o) => o.id === FAKE_PROVIDER.id) ? [FAKE_PROVIDER] : []),
  ];
  return { known: () => known, enabled: () => options };
}
