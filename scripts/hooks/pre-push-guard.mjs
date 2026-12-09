// Hook pre-push: nada llega a main por push directo.
// Única excepción: crear main en un remoto donde no existe, con el commit raíz vacío.
import { execFileSync } from 'node:child_process';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const ZERO_SHA = /^0{40}$/;
const SHA = /^[0-9a-f]{40}$/;
const BLOCKED = 'push directo a main bloqueado: abre un PR';
const INITIAL = 'creación inicial de main permitida: commit raíz vacío';

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function isInitialCreation(localSha, remoteSha) {
  if (!ZERO_SHA.test(remoteSha ?? '')) return false;
  if (!SHA.test(localSha) || ZERO_SHA.test(localSha)) return false;
  try {
    const hasNoParents = git('rev-list', '--parents', '-n', '1', localSha).split(' ').length === 1;
    return hasNoParents && git('rev-parse', `${localSha}^{tree}`) === EMPTY_TREE;
  } catch {
    return false; // Si git falla, se bloquea.
  }
}

let input = '';
for await (const chunk of process.stdin) input += chunk;

for (const line of input.split('\n').filter((text) => text.trim() !== '')) {
  // La expresión de origen puede llevar espacios (HEAD@{1 day ago}): se lee desde el final.
  const fields = line.trim().split(' ');
  const [localSha, remoteRef, remoteSha] = fields.slice(-3);
  // Una línea que no se entiende también se bloquea.
  const understood =
    fields.length >= 4 &&
    SHA.test(localSha) &&
    SHA.test(remoteSha) &&
    remoteRef.startsWith('refs/');
  if (understood && remoteRef !== 'refs/heads/main') continue;
  if (remoteRef === 'refs/heads/main' && isInitialCreation(localSha, remoteSha)) {
    console.log(INITIAL);
    continue;
  }
  console.error(BLOCKED);
  process.exitCode = 1;
}
