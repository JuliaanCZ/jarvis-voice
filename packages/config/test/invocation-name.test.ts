import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { checkInvocationName } from '../src/invocation-name.js';
import { validateConfigFile, validateConfigText } from '../src/load.js';
import { baseConfig, errorMessages, toYaml } from './helpers.js';

describe('nombre de invocación', () => {
  it.each(['asistente jarvis', 'mi asistente jarvis', 'señor mayordomo'])('acepta «%s»', (name) => {
    expect(checkInvocationName(name)).toBeUndefined();
  });

  it.each([
    ['jarvis', 'al menos dos palabras'],
    ['abre jarvis', 'palabra de lanzamiento «abre»'],
    ['el jarvis', 'artículo o preposición («el»)'],
    ['alexa jarvis', 'palabra reservada «alexa»'],
    ['Asistente Jarvis', 'minúsculas'],
    ['asistente 2', 'dígitos'],
    ['asistente-jarvis', 'solo admite letras y espacios'],
    ['asistente  jarvis', 'solo admite letras y espacios'],
  ])('rechaza «%s»', (name, reason) => {
    expect(checkInvocationName(name)).toContain(reason);
  });

  it('se aplica al validar la configuración', () => {
    const config = baseConfig();
    config.alexa.invocationName = 'jarvis';
    const result = validateConfigText(toYaml(config));
    expect(result.errors).toContainEqual({
      path: 'alexa.invocationName',
      message: 'el nombre de invocación debe tener al menos dos palabras',
    });
  });

  it('el fixture de una sola palabra produce su error', () => {
    const file = fileURLToPath(new URL('./fixtures/invocacion-una-palabra.yaml', import.meta.url));
    expect(errorMessages(validateConfigFile(file))).toContain(
      'el nombre de invocación debe tener al menos dos palabras',
    );
  });
});
