/** Qué IA ofrece una instalación: ninguna real (hasta el PR-8) y, en pruebas, la simulada. */
import { loadConfigFile, type JarvisConfig } from '@jarvis/config';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FAKE_DELAY_MS,
  enabledOptions,
  fakeAiSettings,
  providerCatalog,
} from '../src/commands/providers.js';

const example = (): JarvisConfig => loadConfigFile('config/jarvis.config.example.yaml').config!;
const demo = (): JarvisConfig => loadConfigFile('config/demo.config.yaml').config!;

describe('proveedores de una instalación', () => {
  it('la configuración operativa de ejemplo arranca sin ninguna IA habilitada', () => {
    const config = example();
    expect(config.testing?.fakeAi).toBeUndefined();
    expect(enabledOptions(config)).toEqual([]);
    const catalog = providerCatalog(config);
    expect(catalog.enabled()).toEqual([]);
    // Las vías reales se conocen por su nombre, para poder decir que no están habilitadas.
    expect(catalog.known().map((p) => p.name)).toEqual(['Claude', 'ChatGPT', 'Gemini']);
    expect(fakeAiSettings(config)).toEqual({ enabled: false, delayMs: DEFAULT_FAKE_DELAY_MS });
  });

  it('la demostración habilita solo la IA simulada, con su perfil y su demora', () => {
    const config = demo();
    expect(fakeAiSettings(config)).toEqual({ enabled: true, delayMs: 20_000 });
    const options = providerCatalog(config).enabled();
    expect(options).toMatchObject([{ id: 'fake', name: 'IA simulada', profiles: ['demo'] }]);
    expect(
      providerCatalog(config)
        .known()
        .map((p) => p.id),
    ).toEqual(['anthropic', 'openai', 'google', 'fake']);
  });

  it('una vía real habilitada se ofrece con sus perfiles (la validación la rechaza hasta el PR-8)', () => {
    const config = example();
    config.providers.openai.enabled = true;
    config.providers.openai.profiles = ['personal', 'cuenta2'];
    expect(enabledOptions(config)).toMatchObject([
      { id: 'openai', name: 'ChatGPT', profiles: ['personal', 'cuenta2'] },
    ]);
  });
});
