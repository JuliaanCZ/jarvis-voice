/**
 * Las vías de IA que Jarvis conoce por su nombre y las que están habilitadas (plan §4.4). El núcleo
 * no sabe de configuración: quien lo arma le da el catálogo.
 *
 * Los alias son lo que Alexa suele transcribir; se comparan ya normalizados (sin tildes ni
 * puntuación) y por palabras completas, nunca por prefijos.
 */

export interface ProviderInfo {
  id: string;
  /** Lo que se dice en voz alta. */
  name: string;
  aliases: readonly string[];
  /** Para concordar «habilitada» con «IA simulada». */
  feminine?: true;
}

/** Una vía habilitada: el primer perfil es el que se usa por omisión. */
export interface ProviderOption extends ProviderInfo {
  profiles: readonly [string, ...string[]];
}

export interface ProviderCatalog {
  /** Todas las vías con nombre propio, estén habilitadas o no: sirve para reconocer menciones. */
  known(): readonly ProviderInfo[];
  /** Solo las habilitadas, en el orden en que se ofrecen. */
  enabled(): readonly ProviderOption[];
}

/** La IA simulada de las pruebas: sus nombres dicen siempre que es simulada. */
export const FAKE_PROVIDER_ID = 'fake';
export const FAKE_PROFILE = 'demo';
export const FAKE_PROVIDER: ProviderInfo = {
  id: FAKE_PROVIDER_ID,
  name: 'IA simulada',
  aliases: [
    'ia simulada',
    'la ia simulada',
    'simulada',
    'simulado',
    'proveedor ficticio',
    'ficticio',
  ],
  feminine: true,
};

/** Las vías reales del plan §6.1. Hasta el PR-8 ninguna puede habilitarse. */
export const REAL_PROVIDERS: readonly ProviderInfo[] = [
  { id: 'anthropic', name: 'Claude', aliases: ['claude'] },
  { id: 'openai', name: 'ChatGPT', aliases: ['chatgpt', 'chat gpt', 'chat g p t', 'codex'] },
  { id: 'google', name: 'Gemini', aliases: ['gemini'] },
];

export const sameProvider = (
  a: { id: string; profile: string } | null | undefined,
  b: { id: string; profile: string } | null | undefined,
): boolean => (!a && !b) || (!!a && !!b && a.id === b.id && a.profile === b.profile);

/** Una clave estable para ligar una pregunta a un proveedor y un perfil. */
export const providerKey = (
  provider: { id: string; profile: string } | null | undefined,
): string => (provider ? JSON.stringify([provider.id, provider.profile]) : '');

/** Un catálogo fijo, para pruebas y para el simulador. */
export function staticCatalog(
  known: readonly ProviderInfo[],
  enabled: readonly ProviderOption[],
): ProviderCatalog {
  return { known: () => known, enabled: () => enabled };
}
