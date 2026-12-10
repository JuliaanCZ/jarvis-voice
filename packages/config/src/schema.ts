import { z } from 'zod';

import { checkInvocationName } from './invocation-name.js';
import { isSupportedLocale, SUPPORTED_LOCALES } from './locale.js';
import { formatPath, safeText, type Finding } from './report.js';
import { isValidTimeZone } from './timezone.js';

/** Datos de un error propio; de aquí salen los mensajes exactos. */
type Problem =
  | { kind: 'range'; min: number; max: number }
  | { kind: 'timezone'; value: string }
  | { kind: 'locale'; value: string }
  | { kind: 'invocation'; message: string }
  | { kind: 'invalid'; reason: string };

function check<T extends z.ZodType>(
  schema: T,
  validate: (value: z.output<T>) => Problem | undefined,
) {
  return schema.superRefine((value, ctx) => {
    const problem = validate(value);
    if (problem) ctx.addIssue({ code: 'custom', params: problem });
  });
}

const ranged = (min: number, max: number) =>
  check(z.number().int(), (v) => (v < min || v > max ? { kind: 'range', min, max } : undefined));

const matching = (pattern: RegExp, reason: string) =>
  check(z.string(), (v) => (pattern.test(v) ? undefined : { kind: 'invalid', reason }));

const profiles = z
  .array(matching(/^[a-z0-9-]{1,32}$/, 'usa de 1 a 32 caracteres a-z, 0-9 o guion'))
  .min(1);

const phraseList = z.array(z.string().min(1)).min(1);

const cliProvider = <C extends string>(cli: C) => ({
  enabled: z.boolean(),
  cli: z.literal(cli),
  version: z.string().min(1),
  profiles,
});

export const configSchema = z.strictObject({
  installation: z.strictObject({
    id: matching(/^jv-[a-z2-7]{26}$/, 'debe ser jv- seguido de 26 caracteres a-z o 2-7'),
    mode: z.enum(['local', 'cloud', 'demo']),
    locale: check(z.string(), (value) =>
      isSupportedLocale(value) ? undefined : { kind: 'locale', value },
    ),
    timezone: check(z.string(), (value) =>
      isValidTimeZone(value) ? undefined : { kind: 'timezone', value },
    ),
  }),
  alexa: z.strictObject({
    skillId: matching(
      /^amzn1\.ask\.skill\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      'no tiene el formato de un ID de skill',
    ),
    invocationName: check(z.string(), (value) => {
      const message = checkInvocationName(value);
      return message ? { kind: 'invocation', message } : undefined;
    }),
    ingress: z.enum(['direct', 'bridge']),
    calibrationFile: z.string().min(1),
    phrases: z.strictObject({
      process: phraseList,
      save: phraseList,
      discard: phraseList,
      confirmSwitch: phraseList,
    }),
  }),
  calendar: z.strictObject({
    backend: z.enum(['fake', 'google']),
    name: z.string().min(1).max(100),
    reminders: z.strictObject({ entrega: z.array(ranged(0, 40320)) }),
    /** Solo con `backend: google`. Ninguna clave es un secreto: el archivo de cliente se lee del disco. */
    google: z
      .strictObject({
        /** El archivo de cliente OAuth («Descargar JSON»), relativo a este archivo de configuración. */
        clientFile: z.string().min(1).optional(),
        /** `personal` no caduca; `testing` obliga a autorizar de nuevo cada 7 días. */
        audience: z.enum(['personal', 'testing']).optional(),
      })
      .optional(),
  }),
  providers: z.strictObject({
    anthropic: z.strictObject({ ...cliProvider('claude'), model: z.string() }),
    openai: z.strictObject(cliProvider('codex')),
    google: z.strictObject(cliProvider('agy')),
    gemini_api_free: z.strictObject({ enabled: z.boolean(), dataUseConsent: z.boolean() }),
  }),
  limits: z.strictObject({
    jobsPerDayPerProvider: ranged(1, 50),
    maxPromptChars: ranged(1000, 50000),
    jobTimeoutSec: ranged(30, 1800),
  }),
  retention: z.strictObject({
    draftHours: ranged(1, 168),
    resultDays: ranged(1, 90),
    auditDays: ranged(7, 365),
  }),
  github: z.strictObject({
    enabled: z.boolean(),
    owner: z.string().min(1),
    repo: z.string().min(1),
    branch: z.string().min(1),
    pathPrefix: check(z.string(), (v) =>
      v.includes('..') || v.startsWith('/')
        ? { kind: 'invalid', reason: 'no puede contener .. ni empezar por /' }
        : undefined,
    ),
  }),
  remote: z.strictObject({
    inboxPort: z.number().int(),
    gatewayPort: z.number().int(),
    funnelPort: z.number().int(),
  }),
  testing: z
    .strictObject({
      faultInjection: z.array(z.string()),
      /**
       * La IA simulada: un proveedor sin red ni cuentas que se ofrece como «IA simulada» y solo
       * registra que recibió el pedido. Está apagada si falta; no es una vía real.
       */
      fakeAi: z
        .strictObject({
          enabled: z.boolean(),
          /** Cuánto tarda en «terminar» un pedido (para poder preguntar «¿cómo va mi pedido?»). */
          delaySec: ranged(0, 600).optional(),
        })
        .optional(),
    })
    .optional(),
});

export type JarvisConfig = z.infer<typeof configSchema>;

export function valueAt(root: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let current = root;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

function invalidValue(path: string, reason: string): Finding {
  return { path, message: `valor inválido en ${path}: ${reason}` };
}

function problemFinding(path: string, problem: Problem): Finding {
  switch (problem.kind) {
    case 'range':
      return { path, message: `fuera de rango en ${path}: ${problem.min}–${problem.max}` };
    case 'timezone':
      return { path, message: `zona horaria inválida: ${safeText(problem.value)}` };
    case 'locale':
      return {
        path,
        message: `idioma no soportado: ${safeText(problem.value)} (soportados: ${SUPPORTED_LOCALES.join(', ')})`,
      };
    case 'invocation':
      return { path, message: problem.message };
    case 'invalid':
      return invalidValue(path, problem.reason);
  }
}

export function checkSchema(raw: unknown): Finding[] {
  const parsed = configSchema.safeParse(raw);
  if (parsed.success) return [];

  return parsed.error.issues.flatMap((issue): Finding[] => {
    const path = formatPath(issue.path);
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => {
        const keyPath = formatPath([...issue.path, key]);
        return { path: keyPath, message: `clave desconocida: ${keyPath}` };
      });
    }
    if (issue.code === 'custom') return [problemFinding(path, issue.params as Problem)];
    if (valueAt(raw, issue.path) === undefined) {
      return [invalidValue(path, 'falta la clave obligatoria')];
    }
    if (issue.code === 'invalid_value') {
      return [invalidValue(path, `valores admitidos: ${issue.values.map(String).join(', ')}`)];
    }
    return [invalidValue(path, 'tipo o formato no admitido')];
  });
}

export const ZERO_SKILL_ID = 'amzn1.ask.skill.00000000-0000-0000-0000-000000000000';
export const EXAMPLE_INSTALLATION_ID = 'jv-demodemodemodemodemodemode';

const ALLOWED_ANTHROPIC_MODELS: readonly unknown[] = ['sonnet'];
const FUNNEL_PORTS: readonly unknown[] = [8443, 10000];

/**
 * Reglas que cruzan varios campos (vías de IA y modo).
 * Leen el YAML sin tipar para informarse junto con los errores de esquema.
 */
export function checkRules(raw: unknown): Finding[] {
  const findings: Finding[] = [];
  const at = (path: string) => valueAt(raw, path.split('.'));
  const add = (path: string, message: string) => findings.push({ path, message });
  const badPort = (path: string, reason: string) =>
    add(path, `puerto inválido en ${path}: ${reason}`);
  const mode = at('installation.mode');

  const providers = at('providers');
  if (typeof providers === 'object' && providers !== null) {
    for (const name of Object.keys(providers)) {
      if (valueAt(providers, [name, 'enabled']) === true) {
        add(
          formatPath(['providers', name, 'enabled']),
          `la vía de IA ${safeText(name)} no puede habilitarse: no hay verificación aprobada (docs/PLAN.md §6.1.1)`,
        );
      }
    }
  }

  const model = at('providers.anthropic.model');
  if (typeof model === 'string' && !ALLOWED_ANTHROPIC_MODELS.includes(model)) {
    add('providers.anthropic.model', `modelo no permitido: ${safeText(model)}`);
  }

  if (mode === 'demo') {
    const real: [string, boolean][] = [
      ['calendar.backend', at('calendar.backend') === 'google'],
      ['github.enabled', at('github.enabled') === true],
      ['alexa.skillId', at('alexa.skillId') !== ZERO_SKILL_ID],
    ];
    for (const [path, isReal] of real) {
      if (isReal) add(path, `el modo demo no admite integraciones reales: ${path}`);
    }
  }

  const faults = at('testing.faultInjection');
  if (mode !== 'demo' && Array.isArray(faults) && faults.length > 0) {
    add('testing.faultInjection', 'la inyección de fallos solo se admite en el modo demo');
  }

  if (mode === 'cloud') add('installation.mode', 'el modo nube se habilita en PR-15');

  if (at('alexa.ingress') === 'bridge' && mode !== 'local') {
    add('alexa.ingress', 'valor inválido en alexa.ingress: bridge exige el modo local');
  }

  if (mode === 'local') {
    for (const path of ['remote.inboxPort', 'remote.gatewayPort']) {
      const port = at(path);
      if (typeof port === 'number' && (port < 1024 || port > 65535)) {
        badPort(path, 'debe estar entre 1024 y 65535');
      }
    }
    const inbox = at('remote.inboxPort');
    if (typeof inbox === 'number' && inbox === at('remote.gatewayPort')) {
      badPort('remote.gatewayPort', 'no puede repetir inboxPort');
    }
    const funnel = at('remote.funnelPort');
    if (typeof funnel === 'number' && !FUNNEL_PORTS.includes(funnel)) {
      badPort('remote.funnelPort', 'debe ser 8443 o 10000');
    }
  }

  return findings;
}
