import { randomBytes, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { validateConfigText } from '../src/load.js';
import { formatResult } from '../src/report.js';
import { findSecrets } from '../src/secrets-guard.js';
import { baseConfig, errorMessages, toYaml } from './helpers.js';

// Los valores con forma de secreto se generan al ejecutar: nunca están en el repo.
const random = () => randomBytes(18).toString('hex');
const githubToken = () => `ghp_${random()}`;
const apiKey = () => `sk-${random()}`;

const check = (config: unknown) => validateConfigText(toYaml(config));
const output = (config: unknown) => {
  const result = check(config);
  return formatResult(result) + JSON.stringify(result);
};

describe('guardia de secretos', () => {
  it.each(['(raíz)', 'github', 'providers'])('detecta una clave de token en %s', (where) => {
    const token = githubToken();
    const config = baseConfig();
    const target = where === '(raíz)' ? config : config[where as 'github' | 'providers'];
    Object.assign(target, { githubToken: token });
    const path = where === '(raíz)' ? 'githubToken' : `${where}.githubToken`;

    expect(errorMessages(check(config))).toContain(
      `posible secreto en ${path}: usa una referencia secret://`,
    );
    expect(output(config)).not.toContain(token);
  });

  it('detecta un valor con forma de secreto bajo una clave inocente', () => {
    const key = apiKey();
    const config = baseConfig();
    Object.assign(config, { notas: key });
    expect(errorMessages(check(config))).toContain('valor con forma de secreto en notas');
    expect(output(config)).not.toContain(key);
  });

  it('acepta una referencia secret:// y falla solo como clave desconocida', () => {
    const config = baseConfig();
    Object.assign(config, { clientSecret: 'secret://google/cliente' });
    expect(errorMessages(check(config))).toEqual(['clave desconocida: clientSecret']);
  });

  it('revisa los elementos de una lista bajo una clave de secreto', () => {
    expect(findSecrets({ tokens: ['abc'] })[0]?.path).toBe('tokens[0]');
  });

  it.each(['ghs_', 'github_pat_', 'AIza', 'GOCSPX-', 'xoxb-', 'ya29.', '1//'])(
    'reconoce el prefijo %s',
    (prefix) => {
      expect(findSecrets({ nota: `${prefix}${random()}` })).toHaveLength(1);
    },
  );

  it('reconoce una clave en formato PEM', () => {
    expect(findSecrets({ nota: `-----${'BEGIN'} X` })).toHaveLength(1);
  });

  it('admite un skillId real solo en alexa.skillId', () => {
    const skillId = `amzn1.ask.skill.${randomUUID()}`;
    const config = baseConfig();
    config.alexa.skillId = skillId;
    expect(check(config).errors).toEqual([]);

    config.calendar.name = skillId;
    expect(errorMessages(check(config))).toEqual(['valor con forma de secreto en calendar.name']);
    expect(output(config)).not.toContain(skillId);
  });

  it('no repite un secreto escrito en un campo que se cita en el mensaje', () => {
    const token = githubToken();
    for (const mutate of [
      (c: ReturnType<typeof baseConfig>) => (c.installation.timezone = token),
      (c: ReturnType<typeof baseConfig>) => (c.installation.locale = token),
      (c: ReturnType<typeof baseConfig>) => (c.providers.anthropic.model = token),
      (c: ReturnType<typeof baseConfig>) => (c.alexa.phrases.save = [token]),
      (c: ReturnType<typeof baseConfig>) => Object.assign(c, { [token]: 1 }),
      (c: ReturnType<typeof baseConfig>) =>
        Object.assign(c.providers, { [token]: { enabled: true } }),
    ]) {
      const config = baseConfig();
      mutate(config);
      expect(output(config)).not.toContain(token);
    }
  });

  it('no repite un secreto al fallar la sintaxis', () => {
    const token = githubToken();
    const result = validateConfigText(`githubToken: "${token}\n`);
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('no se cuelga con alias que se contienen a sí mismos', () => {
    const cycle: unknown[] = [];
    cycle.push(cycle);
    expect(findSecrets({ cycle })).toEqual([]);
  });
});
