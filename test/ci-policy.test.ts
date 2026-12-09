import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}
interface Workflow {
  permissions: unknown;
  jobs: Record<string, { 'runs-on'?: string; permissions?: unknown; steps: Step[] }>;
}

const text = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const workflow = parse(text) as Workflow;
const jobs = Object.values(workflow.jobs);
const actions = jobs.flatMap((job) => job.steps).filter((step) => step.uses);

describe('política del CI', () => {
  it('declara solo lectura y ningún job pide escritura', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    for (const job of jobs) {
      expect(JSON.stringify(job.permissions ?? {})).not.toContain('write');
    }
  });

  it('fija cada acción por un SHA de 40 caracteres', () => {
    expect(actions.length).toBeGreaterThan(0);
    for (const step of actions) {
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('no usa secretos ni pull_request_target', () => {
    expect(text).not.toContain('secrets.');
    expect(text).not.toContain('pull_request_target');
  });

  it('tiene los jobs requeridos y el de Windows', () => {
    expect(Object.keys(workflow.jobs)).toEqual(
      expect.arrayContaining(['verify', 'verify-windows', 'secrets', 'deps']),
    );
  });

  it('Windows va en un job aparte y verify sigue en Ubuntu', () => {
    expect(workflow.jobs['verify']?.['runs-on']).toBe('ubuntu-latest');
    expect(workflow.jobs['verify-windows']?.['runs-on']).toBe('windows-latest');
    const steps = (name: string) => workflow.jobs[name]?.steps.map((s) => s.run ?? s.uses);
    expect(steps('verify-windows')).toEqual(steps('verify'));
  });

  it('verify prepara gitleaks antes de ejecutar las pruebas', () => {
    const runs = workflow.jobs['verify']?.steps.map((step) => step.run) ?? [];
    const fetched = runs.indexOf('node scripts/tools/fetch-tool.mjs gitleaks');
    expect(fetched).toBeGreaterThanOrEqual(0);
    expect(fetched).toBeLessThan(runs.indexOf('pnpm verify'));
    expect(fetched).toBeLessThan(runs.indexOf('pnpm test:coverage'));
  });

  it('ningún checkout conserva credenciales', () => {
    const checkouts = actions.filter((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkouts).toHaveLength(jobs.length);
    for (const step of checkouts) {
      expect(step.with?.['persist-credentials']).toBe(false);
    }
  });
});
