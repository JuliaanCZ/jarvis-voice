# Entorno de desarrollo

## Prerrequisitos

```powershell
node --version       # v24.x
pnpm --version       # 10.34.9
git --version
tar --version        # incluido en Windows 10 o posterior
git config user.name; git config user.email   # deben existir
```

Si no tienes pnpm 10.34.9, Corepack (incluido con Node 24) puede usarlo sin instalación global:

```powershell
$env:COREPACK_HOME = Join-Path $env:TEMP "jarvis-corepack"
$shims = Join-Path $env:TEMP "jarvis-pnpm"
New-Item -ItemType Directory -Force $shims | Out-Null
corepack enable --install-directory $shims pnpm
$env:PATH = "$shims;$env:PATH"      # solo en esta sesión
pnpm --version                      # lo fija el campo packageManager
```

Antes de publicar un repositorio, revisa qué correo figurará en tus commits.

## Primera vez

```powershell
pnpm install         # también instala los hooks (script prepare)
pnpm tools:fetch     # descarga Gitleaks a .tools/ y verifica su SHA-256
pnpm verify
```

`pnpm tools:fetch` es obligatorio antes del primer commit: sin él, `pre-commit` bloquea.

## Comandos

| Comando                | Qué hace                                     |
| ---------------------- | -------------------------------------------- |
| `pnpm verify`          | Formato, lint, tipos, pruebas, build y demo  |
| `pnpm test`            | Solo las pruebas                             |
| `pnpm test:coverage`   | Pruebas con umbrales                         |
| `pnpm secrets:scan`    | Gitleaks sobre el historial                  |
| `pnpm jarvis doctor`   | Revisión del entorno, sin red                |
| `pnpm jarvis simulate` | Simulador del diálogo ([guía](simulador.md)) |

### Comprobación final de PR-1

```powershell
git status --porcelain                    # vacío
pnpm install --frozen-lockfile; pnpm tools:fetch
pnpm verify
pnpm test:coverage                        # gitleaks-rules no debe quedar omitida
Get-Command gitleaks -ErrorAction SilentlyContinue          # sin resultado

pnpm jarvis config validate --file config/jarvis.config.example.yaml           # 0, con avisos
pnpm jarvis config validate --strict --file config/jarvis.config.example.yaml  # 1
pnpm jarvis config validate --strict --file config/demo.config.yaml            # 0, sin avisos
pnpm jarvis config validate --file no-existe.yaml                              # 2
pnpm jarvis doctor                                                             # 0

git rebase -x "pnpm install --frozen-lockfile && pnpm verify" main
pnpm secrets:scan
git remote -v
```

Las pruebas de rechazo con las configuraciones de ejemplo inválidas, la búsqueda de datos personales y
las pruebas manuales de los hooks están en [el encargo](../encargos/PR-1.md), §10.

`pnpm verify` no usa la red. La prueba de las reglas de Gitleaks se omite, con aviso, si todavía no se
ha descargado el binario.

## Hooks

- **pre-commit:** ejecuta el Gitleaks de `.tools/` sobre lo preparado. Antes de cada ejecución compara
  el SHA-256 del ejecutable con `tools.lock.json`. Si falta o no coincide, bloquea con
  `gitleaks no disponible: ejecuta pnpm tools:fetch`. No descarga nada por su cuenta.
- **pre-push:** bloquea todo lo que vaya a `main`. La única excepción es crear `main` en un remoto
  donde no existe, con el commit raíz vacío. Si no puede comprobarlo, bloquea.

**`--no-verify` está prohibido**, igual que `LEFTHOOK=0` o cambiar `core.hooksPath`. Los hooks son el
único control antes de que algo salga de tu equipo: un secreto publicado hay que revocarlo, aunque se
borre después. Si un hook bloquea algo que crees correcto, detente y revisa la causa.

## Actualizar Gitleaks u OSV-Scanner

En un PR aparte, cambia en `tools.lock.json` la versión, las URL y las sumas de cada plataforma.
`archiveSha256` se copia del archivo de sumas oficial de la release. `executableSha256` se calcula
sobre el ejecutable extraído de un paquete cuya suma ya coincidió.
