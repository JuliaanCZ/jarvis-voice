import { stringify } from 'yaml';

import type { ValidationResult } from '../src/report.js';

export const ZERO_SKILL_ID = 'amzn1.ask.skill.00000000-0000-0000-0000-000000000000';

/** Configuración local válida con datos ficticios; cada prueba modifica su copia. */
export function baseConfig() {
  return {
    installation: {
      id: 'jv-demodemodemodemodemodemode',
      mode: 'local',
      locale: 'es-US',
      timezone: 'America/Guayaquil',
    },
    alexa: {
      skillId: ZERO_SKILL_ID,
      invocationName: 'asistente jarvis',
      ingress: 'direct',
      calibrationFile: 'calibration.json',
      phrases: {
        process: ['listo procesa'],
        save: ['si guardalo'],
        discard: ['si descartalo'],
        confirmSwitch: ['si cambia'],
      },
    },
    calendar: { backend: 'fake', name: 'Jarvis Pruebas', reminders: { entrega: [1440, 120] } },
    providers: {
      anthropic: {
        enabled: false,
        cli: 'claude',
        version: '0.0.0',
        model: 'sonnet',
        profiles: ['personal'],
      },
      openai: { enabled: false, cli: 'codex', version: '0.0.0', profiles: ['personal'] },
      google: { enabled: false, cli: 'agy', version: '0.0.0', profiles: ['personal'] },
      gemini_api_free: { enabled: false, dataUseConsent: false },
    },
    limits: { jobsPerDayPerProvider: 15, maxPromptChars: 20000, jobTimeoutSec: 600 },
    retention: { draftHours: 72, resultDays: 30, auditDays: 90 },
    github: {
      enabled: false,
      owner: 'ejemplo',
      repo: 'jarvis-resultados',
      branch: 'main',
      pathPrefix: 'resultados/',
    },
    remote: { inboxPort: 7000, gatewayPort: 7001, funnelPort: 8443 },
    testing: { faultInjection: [] as string[] },
  };
}

export const toYaml = (config: unknown): string => stringify(config);

export const errorMessages = (result: ValidationResult): string[] =>
  result.errors.map((finding) => finding.message);
