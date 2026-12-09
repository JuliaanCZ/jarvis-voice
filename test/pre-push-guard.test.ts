import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const HOOK = fileURLToPath(new URL('../scripts/hooks/pre-push-guard.mjs', import.meta.url));
const ZERO = '0'.repeat(40);
const BLOCKED = 'push directo a main bloqueado: abre un PR';
const INITIAL = 'creación inicial de main permitida: commit raíz vacío';

let root: string;
let env: NodeJS.ProcessEnv;
let emptyRoot: string;
let withFiles: string;
let emptyChild: string;

// Se eliminan todas las GIT_*: durante `git rebase -x` apuntarían al repositorio real.
function isolatedEnv(globalConfig: string): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  return {
    ...clean,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Prueba',
    GIT_AUTHOR_EMAIL: 'prueba@example.invalid',
    GIT_COMMITTER_NAME: 'Prueba',
    GIT_COMMITTER_EMAIL: 'prueba@example.invalid',
  };
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

function newRepo(name: string): string {
  const repo = join(root, name);
  git(root, 'init', '-q', '-b', 'main', repo);
  return repo;
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'jarvis hook '));
  const globalConfig = join(root, 'gitconfig');
  writeFileSync(globalConfig, '');
  env = isolatedEnv(globalConfig);

  const repo = newRepo('repo');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'raíz');
  emptyRoot = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'hijo vacío');
  emptyChild = git(repo, 'rev-parse', 'HEAD');

  git(repo, 'checkout', '-q', '--orphan', 'otra');
  writeFileSync(join(repo, 'archivo.txt'), 'contenido');
  git(repo, 'add', 'archivo.txt');
  git(repo, 'commit', '-q', '-m', 'raíz con archivos');
  withFiles = git(repo, 'rev-parse', 'HEAD');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function hook(...lines: string[]) {
  const result = spawnSync(process.execPath, [HOOK], {
    cwd: join(root, 'repo'),
    env,
    encoding: 'utf8',
    input: lines.map((line) => `${line}\n`).join(''),
  });
  return { code: result.status, output: result.stdout + result.stderr };
}

const push = (localSha: string, remoteRef: string, remoteSha: string) =>
  `refs/heads/x ${localSha} ${remoteRef} ${remoteSha}`;
const toMain = (localSha: string, remoteSha = ZERO) => push(localSha, 'refs/heads/main', remoteSha);

describe('guardia de main', () => {
  it('permite crear main con el commit raíz vacío', () => {
    const result = hook(toMain(emptyRoot));
    expect(result.code).toBe(0);
    expect(result.output).toContain(INITIAL);
  });

  it.each([
    ['crear main con un commit raíz con archivos', () => toMain(withFiles)],
    ['crear main con un commit vacío que tiene padre', () => toMain(emptyChild)],
    ['actualizar main', () => toMain(emptyChild, emptyRoot)],
    ['volver a enviar la raíz vacía a un main existente', () => toMain(emptyRoot, emptyChild)],
    ['borrar main', () => `(delete) ${ZERO} refs/heads/main ${emptyRoot}`],
    ['un SHA que git no conoce', () => toMain('1'.repeat(40))],
    ['una línea incompleta', () => 'refs/heads/main'],
  ])('bloquea %s', (_case, line) => {
    const result = hook(line());
    expect(result.code).toBe(1);
    expect(result.output).toContain(BLOCKED);
  });

  it.each(['main^{/hola mundo}', 'HEAD@{1 day ago}'])(
    'bloquea main aunque el origen tenga espacios: %s',
    (source) => {
      const result = hook(`${source} ${withFiles} refs/heads/main ${ZERO}`);
      expect(result.code).toBe(1);
      expect(result.output).toContain(BLOCKED);
    },
  );

  it('deja pasar otra rama aunque el origen tenga espacios', () => {
    expect(hook(`HEAD@{1 day ago} ${emptyChild} refs/heads/feat/x ${ZERO}`).code).toBe(0);
  });

  it('bloquea si una de varias líneas no está permitida', () => {
    const result = hook(
      push(emptyChild, 'refs/heads/feat/x', ZERO),
      toMain(emptyRoot),
      toMain(emptyChild, emptyRoot),
    );
    expect(result.code).toBe(1);
  });

  it('deja pasar otras ramas', () => {
    expect(hook(push(emptyChild, 'refs/heads/feat/x', ZERO)).code).toBe(0);
  });

  it('no hace nada sin entrada', () => {
    expect(hook().code).toBe(0);
  });
});
