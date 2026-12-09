import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  currentPlatform,
  resolveTool,
  ROOT,
  verifyExecutable,
} from '../scripts/tools/fetch-tool.mjs';

const CONFIG = fileURLToPath(new URL('../.gitleaks.toml', import.meta.url));

function localGitleaks(): string | undefined {
  try {
    const tool = resolveTool(ROOT, 'gitleaks', currentPlatform());
    return verifyExecutable(tool) ? tool.path : undefined;
  } catch {
    return undefined;
  }
}

const binary = localGitleaks();
if (!binary) console.warn('gitleaks-rules omitida: ejecuta pnpm tools:fetch');

// Las muestras se arman al ejecutar para que no existan como texto en el repo.
const label = () => `n${randomBytes(4).toString('hex')}`;
const samples = {
  'jarvis-alexa-skill-id': () => ['amzn1', 'ask', 'skill', randomUUID()].join('.'),
  'jarvis-tailnet-host': () => [label(), label(), 'ts', 'net'].join('.'),
  'jarvis-workers-host': () => [label(), label(), 'workers', 'dev'].join('.'),
  'jarvis-google-oauth-client-secret': () =>
    ['GOC', 'SPX-', randomBytes(21).toString('base64url')].join(''),
  'jarvis-google-oauth-client-id': () =>
    `${randomBytes(6).readUIntBE(0, 6)}-${randomBytes(16).toString('hex')}.apps.googleusercontent.com`,
  'jarvis-google-refresh-token': () => ['1/', '/0', randomBytes(45).toString('base64url')].join(''),
};
const zeroSkillId = 'amzn1.ask.skill.00000000-0000-0000-0000-000000000000';

describe.skipIf(!binary)('reglas propias de gitleaks', () => {
  let dir: string;
  let findings: { RuleID: string; File: string }[];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis leaks '));
    const source = join(dir, 'muestras');
    mkdirSync(source);
    for (const [rule, sample] of Object.entries(samples)) {
      writeFileSync(join(source, `${rule}.txt`), `valor: ${sample()}\n`);
    }
    writeFileSync(join(source, 'ceros.txt'), `skillId: ${zeroSkillId}\n`);
    const report = join(dir, 'informe.json');
    const result = spawnSync(binary as string, [
      'dir',
      source,
      '--config',
      CONFIG,
      '--redact',
      '--no-banner',
      '--report-format',
      'json',
      '--report-path',
      report,
    ]);
    expect(result.status).toBe(1);
    findings = JSON.parse(readFileSync(report, 'utf8')) as typeof findings;
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(Object.keys(samples))('detecta %s', (rule) => {
    expect(
      findings.filter((f) => f.RuleID === rule && f.File.endsWith(`${rule}.txt`)),
    ).toHaveLength(1);
  });

  it('ignora el ID de skill de ceros', () => {
    expect(findings.filter((f) => f.File.endsWith('ceros.txt'))).toEqual([]);
  });
});
