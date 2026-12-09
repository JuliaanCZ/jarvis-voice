import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runDoctor, type DoctorEnvironment } from '../src/commands/doctor.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jarvis doctor '));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const environment = (overrides: Partial<DoctorEnvironment> = {}): DoctorEnvironment => ({
  root,
  nodeVersion: '24.1.0',
  platform: 'linux-x64',
  version: (command) => (command === 'pnpm' ? '10.34.9\n' : 'git version 2.45.1\n'),
  ...overrides,
});

const write = (path: string, content: string) => {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

const lockGitleaks = (content: string) =>
  write(
    'tools.lock.json',
    JSON.stringify({
      gitleaks: {
        version: '1.0.0',
        platforms: {
          'linux-x64': {
            executable: 'gitleaks',
            executableSha256: createHash('sha256').update(content).digest('hex'),
          },
        },
      },
    }),
  );

const line = (lines: string[], name: string) => lines.find((l) => l.includes(` ${name}: `));

describe('doctor', () => {
  it('Node 22 es un error y sale con 1', () => {
    const report = runDoctor(environment({ nodeVersion: '22.5.0' }));
    expect(line(report.lines, 'node')).toMatch(/^error /);
    expect(report.exitCode).toBe(1);
  });

  it('sin gitleaks avisa y sale con 0', () => {
    lockGitleaks('binario');
    const report = runDoctor(environment());
    expect(line(report.lines, 'gitleaks')).toBe(
      'aviso gitleaks: no descargado: ejecuta pnpm tools:fetch',
    );
    expect(report.exitCode).toBe(0);
  });

  it('con el binario correcto informa ok', () => {
    lockGitleaks('binario');
    write('.tools/gitleaks/1.0.0/gitleaks', 'binario');
    expect(line(runDoctor(environment()).lines, 'gitleaks')).toMatch(/^ok /);
  });

  it('un binario alterado es un error', () => {
    lockGitleaks('binario');
    write('.tools/gitleaks/1.0.0/gitleaks', 'binarIo');
    const report = runDoctor(environment());
    expect(line(report.lines, 'gitleaks')).toMatch(/^error /);
    expect(report.exitCode).toBe(1);
  });

  it('avisa si falta tools.lock.json o la plataforma', () => {
    expect(line(runDoctor(environment()).lines, 'gitleaks')).toMatch(/^aviso .*tools\.lock/);
    lockGitleaks('binario');
    expect(line(runDoctor(environment({ platform: 'sunos-x64' })).lines, 'gitleaks')).toBe(
      'aviso gitleaks: plataforma no soportada: sunos-x64',
    );
  });

  it('sin pnpm o con uno antiguo avisa; sin git es un error', () => {
    const noTools = runDoctor(environment({ version: () => undefined }));
    expect(line(noTools.lines, 'pnpm')).toMatch(/^aviso /);
    expect(line(noTools.lines, 'git')).toMatch(/^error /);
    const old = runDoctor(environment({ version: () => '9.0.0' }));
    expect(line(old.lines, 'pnpm')).toMatch(/^aviso /);
  });

  it('reconoce los hooks de lefthook', () => {
    expect(line(runDoctor(environment()).lines, 'hooks')).toMatch(/^aviso /);
    write('.git/hooks/pre-commit', '#!/bin/sh\nlefthook run pre-commit\n');
    write('.git/hooks/pre-push', '#!/bin/sh\nlefthook run pre-push\n');
    expect(line(runDoctor(environment()).lines, 'hooks')).toMatch(/^ok /);
  });

  it('informa la clave maestra solo si se consultó', () => {
    expect(line(runDoctor(environment()).lines, 'clave')).toBeUndefined();
    const report = runDoctor(environment({ masterKey: { level: 'ok', detail: 'presente' } }));
    expect(line(report.lines, 'clave')).toBe('ok clave: presente');
  });

  it('resume la configuración local, válida o no', () => {
    expect(line(runDoctor(environment()).lines, 'configuración')).toMatch(/^aviso /);

    write('jarvis.config.yaml', 'installation: {}\n');
    const invalid = runDoctor(environment());
    expect(line(invalid.lines, 'configuración')).toMatch(/^error .*jarvis\.config\.yaml inválida/);
    expect(invalid.exitCode).toBe(1);

    const missing = runDoctor(environment(), join(root, 'nada.yaml'));
    expect(line(missing.lines, 'configuración')).toMatch(/^error .*no se pudo leer/);
  });
});
