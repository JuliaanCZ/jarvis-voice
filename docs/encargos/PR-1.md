# Encargo PR-1 · Base del repositorio, CI y configuración validada

> **Destinatario:** agente de código, sin contexto previo.
> **Autonomía:** total dentro de este encargo. Detente solo en los casos de §12.
> **Fuente de diseño:** `docs/PLAN.md` v3 (§3.6, §6.1.1, §10, §10.6 y §12).
> **Estado:** preparado para el siguiente encargo; todavía no se ha ejecutado nada.
> **Prioridad:** si este encargo y el plan no coinciden, sigue este encargo y anota la diferencia en el informe.

## 1. Objetivo

Dejar en la laptop un repositorio git **local** con:
- un workspace TypeScript;
- la validación de la configuración de una instalación;
- una CLI mínima (`jarvis config validate`, `jarvis doctor`);
- la línea base de seguridad (hooks, reglas de gitleaks, plantillas);
- el workflow de CI, validado con una prueba de política;
- la documentación inicial.

Todo se verifica en la laptop. No intervienen cuentas ni servicios externos.

## 2. Límites (no negociables)

1. **Sin cuentas ni remotos.** No crees cuentas, repos remotos, tokens ni secretos. No ejecutes `gh`, no agregues remotos (`git remote add`) y no hagas push a ningún servidor. Publicar en GitHub es el paso humano P-1, posterior a este encargo.
2. **Red permitida, solo lectura:**
   - el registro npm, mediante pnpm;
   - `git ls-remote` contra repos públicos de GitHub, para obtener los SHA de las acciones;
   - las releases oficiales de gitleaks y OSV-Scanner (archivo del binario y archivo de sumas), solo para fijar `tools.lock.json` y mediante `scripts/tools/fetch-tool.mjs` (§7.10);
   - el texto de la licencia en `https://www.apache.org/licenses/LICENSE-2.0.txt`.
   Nada más.
3. **Fuera de alcance:** código de Alexa, almacenamiento, servidores HTTP, Calendar, la API de GitHub e IA.
4. **Sin literales con forma de secreto en el repo:**
   - tokens;
   - `amzn1.ask.skill.` con un UUID distinto de ceros;
   - hosts `*.ts.net` o `*.workers.dev` reales.
   Las pruebas que los necesiten los construyen en tiempo de ejecución, por ejemplo por concatenación o con `crypto.randomInt`.
5. **Sin datos personales en archivos versionados:** nombres, correos, rutas de usuario (`C:\Users\…`).
6. **No modifiques** `docs/PLAN.md` ni nada en `docs/encargos/`. Solo los agregas en el commit 9.
7. **Dependencias:** solo las de §5.
8. **No instales software del sistema** (winget, choco, instaladores). No cambies la configuración global de git. Gitleaks se usa solo desde `.tools/`, con versión y suma fijadas (§7.10).
9. **No integres en `main`.** Tu trabajo termina en la rama `chore/1-base-repo`.
10. **Nunca uses `--no-verify`** ni desactives hooks (`LEFTHOOK=0`, `core.hooksPath`) para hacer pasar un commit o un push.
11. **Herramientas opcionales de Claude Code:** sigue §14. No instales ni habilites plugins, skills ni servidores MCP, y no uses conectores de GitHub, Calendar ni de otros servicios.

## 3. Prerrequisitos (compruébalos antes de tocar nada)

```powershell
node --version                          # v24.x
pnpm --version                          # 10.34.9 (las opciones de §5 se leen desde .npmrc)
git --version
tar --version                           # bsdtar incluido en Windows 10+; extrae .zip y .tar.gz
git config user.name; git config user.email   # comprueba que existan sin publicar sus valores
Test-Path .git                          # debe ser False
```

Si `pnpm` está ausente o tiene otra versión, puedes aprovisionar `pnpm@10.34.9` con Corepack desde el registro npm. Usa una caché del encargo mediante `COREPACK_HOME` y crea los shims de Corepack en una carpeta temporal dedicada, que se añade solo al PATH de la sesión. Fija `pnpm@10.34.9` en `packageManager` y usa esa misma versión localmente y en CI. Conserva la verificación de integridad y la configuración global. Si falla la descarga o cualquier otro prerrequisito, informa qué falta (§12). **No hace falta Gitleaks instalado:** el encargo lo descarga y verifica en `.tools/` (§7.10). La ruta del proyecto puede contener espacios: cita siempre las rutas en los scripts y en las pruebas que lanzan procesos.

Antes de crear el commit raíz, confirma con la persona qué correo debe figurar en el historial. Si elige el correo `noreply` de GitHub, aplica el valor exacto que indique mediante `git config --local user.email` después de `git init` y antes del primer commit. Conserva la configuración global y evita imprimir el correo en el informe.

## 4. Arranque del repositorio

La carpeta ya contiene, sin versionar, `docs/PLAN.md` y `docs/encargos/PR-1.md`.

```powershell
$orig = Join-Path $env:TEMP "jarvis-docs-original"; Copy-Item docs -Destination $orig -Recurse   # para comprobar al final que no cambiaron
git init -b main
# Si la persona autorizó otro correo, configúralo solo en este repositorio antes del commit.
git commit --allow-empty -m "chore: commit raíz"
git switch -c chore/1-base-repo
```

Desde aquí, todos los commits van en `chore/1-base-repo`.

## 5. Stack y dependencias permitidas

- **Runtime:** `zod`, `yaml`.
- **Desarrollo:** `typescript`, `@types/node`, `tsx`, `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-config-prettier`, `prettier`, `vitest`, `@vitest/coverage-v8`, `lefthook`.
- **Versiones:** la última estable compatible con las demás herramientas y con Node 24, **exacta**. En `.npmrc`: `save-exact=true`, `engine-strict=true` y `auto-install-peers=true`.
- **Raíz del repo** (`package.json`):
  - `"private": true` y `"type": "module"`;
  - `"packageManager": "pnpm@<versión instalada>"`;
  - `"engines": { "node": ">=24 <25" }`.
- **Argumentos de la CLI:** `node:util` `parseArgs`. Sin librería de CLI.
- **TypeScript:** `strict`, `noUncheckedIndexedAccess`, `module`/`moduleResolution` `NodeNext` y `target` ES2023.

## 6. Archivos esperados

```
.editorconfig  .gitattributes (* text=auto eol=lf)  .gitignore  .npmrc  .nvmrc (24)
.prettierrc.json  .prettierignore  eslint.config.js  tsconfig.base.json  vitest.config.ts
package.json  pnpm-workspace.yaml  pnpm-lock.yaml  lefthook.yml  .gitleaks.toml  tools.lock.json
LICENSE  README.md  SECURITY.md  CONTRIBUTING.md
.github/workflows/ci.yml  .github/dependabot.yml  .github/pull_request_template.md
.github/ISSUE_TEMPLATE/{config.yml,tarea.yml,bug.yml,seguridad.yml}
scripts/hooks/pre-push-guard.mjs
scripts/tools/{fetch-tool.mjs,gitleaks.mjs}
packages/config/{package.json,tsconfig.json}
packages/config/src/{index.ts,schema.ts,invocation-name.ts,timezone.ts,locale.ts,
                     secrets-guard.ts,phrases.ts,calibration.ts,load.ts,report.ts}
packages/config/test/*.test.ts  packages/config/test/fixtures/*.yaml
apps/cli/{package.json,tsconfig.json}
apps/cli/src/{index.ts,commands/config-validate.ts,commands/doctor.ts}
apps/cli/test/*.test.ts
test/{ci-policy.test.ts,pre-push-guard.test.ts,fetch-tool.test.ts,gitleaks-rules.test.ts}
config/{jarvis.config.example.yaml,demo.config.yaml}
docs/{THREAT_MODEL.md,fuentes.md}
docs/adr/{0001-stack.md,0002-modos-y-proveedores.md,0003-puerta-de-verificacion-ia.md,0004-epocas-de-ejecucion.md}
docs/setup/{desarrollo.md,publicar-repo.md}
docs/PLAN.md  docs/encargos/PR-1.md   (ya existen; se agregan sin cambios)
```

`.gitignore` debe incluir al menos:
- `node_modules/`, `dist/`, `coverage/`, `build/` y `.tools/`;
- `jarvis.config.yaml`, `calibration.json` y `data/`;
- `.env*` y `*.local.*`.

**La configuración real nunca se versiona.**

**Scripts de la raíz:**

| Script | Qué hace |
|---|---|
| `lint` | ESLint sin avisos (`--max-warnings 0`) |
| `format:check` | Prettier en modo comprobación |
| `typecheck` | `tsc --noEmit` en todos los paquetes |
| `test` | Vitest una vez |
| `test:coverage` | Vitest con umbrales |
| `build` | Compila los paquetes a `dist/` |
| `jarvis` | Ejecuta la CLI desde el código fuente (`tsx`), **sin compilar antes** |
| `verify` | Ver §8. No usa la red |
| `tools:fetch` | `node scripts/tools/fetch-tool.mjs gitleaks` (§7.10) |
| `secrets:scan` | `node scripts/tools/gitleaks.mjs git --redact --config .gitleaks.toml` |
| `prepare` | `lefthook install` |

## 7. Especificación funcional

### 7.1 Esquema de configuración (`packages/config`)

**Forma del YAML.** Usa `.strict()` en todos los objetos: una clave desconocida es un error.

```yaml
installation:
  id: jv-demodemodemodemodemodemode      # ^jv-[a-z2-7]{26}$
  mode: local                           # local | cloud | demo
  locale: es-US
  timezone: America/Guayaquil
alexa:
  skillId: amzn1.ask.skill.00000000-0000-0000-0000-000000000000
  invocationName: asistente jarvis
  ingress: direct                       # direct | bridge (bridge exige mode: local)
  calibrationFile: calibration.json     # relativo al archivo de configuración
  phrases:
    process: [listo procesa]
    save: [si guardalo]
    discard: [si descartalo]
    confirmSwitch: [si cambia]
calendar: { backend: fake, name: Jarvis Pruebas, reminders: { entrega: [1440, 120] } }
providers:
  anthropic: { enabled: false, cli: claude, version: "0.0.0", model: sonnet, profiles: [personal] }
  openai:    { enabled: false, cli: codex,  version: "0.0.0", profiles: [personal] }
  google:    { enabled: false, cli: agy,    version: "0.0.0", profiles: [personal] }
  gemini_api_free: { enabled: false, dataUseConsent: false }
limits: { jobsPerDayPerProvider: 15, maxPromptChars: 20000, jobTimeoutSec: 600 }
retention: { draftHours: 72, resultDays: 30, auditDays: 90 }
github: { enabled: false, owner: ejemplo, repo: jarvis-resultados, branch: main, pathPrefix: resultados/ }
remote: { inboxPort: 7000, gatewayPort: 7001, funnelPort: 8443 }
testing: { faultInjection: [] }         # opcional
```

**Reglas.** Cada error lleva la ruta de la clave y **exactamente** este mensaje, que las pruebas comparan:

| # | Regla | Mensaje |
|---|---|---|
| R1 | La zona es `UTC` o un nombre IANA con `/` que Node 24 resuelve a `UTC` o a una zona de `Intl.supportedValuesOf('timeZone')`. Los desfases fijos se rechazan | `zona horaria inválida: <valor>` |
| R2 | El idioma está en `['es-US']` | `idioma no soportado: <valor> (soportados: es-US)` |
| R3 | Nombre de invocación (§7.2) | Los de §7.2 |
| R4 | Ninguna clave con forma de secreto tiene un valor que no sea `secret://…` (§7.3). Se evalúa **antes** que el esquema | `posible secreto en <ruta>: usa una referencia secret://` |
| R5 | Ningún valor tiene forma de secreto (§7.3) | `valor con forma de secreto en <ruta>` |
| R6 | Cualquier `providers.*.enabled: true` | `la vía de IA <nombre> no puede habilitarse: no hay verificación aprobada (docs/PLAN.md §6.1.1)` |
| R7 | `providers.anthropic.model` está en `['sonnet']` | `modelo no permitido: <valor>` |
| R8 | `mode: demo` con `calendar.backend: google`, `github.enabled: true` o un `skillId` distinto del marcador de ceros | `el modo demo no admite integraciones reales: <ruta>` |
| R9 | `testing.faultInjection` no vacío fuera de `mode: demo` | `la inyección de fallos solo se admite en el modo demo` |
| R10 | `mode: cloud` | `el modo nube se habilita en PR-15` |
| R11 | `mode: local`: puertos entre 1024 y 65535, `inboxPort` ≠ `gatewayPort` y `funnelPort` ∈ {8443, 10000} | `puerto inválido en <ruta>: <motivo>` |
| R12 | Una clave desconocida | `clave desconocida: <ruta>` |
| R13 | `github.pathPrefix` sin `..` ni `/` inicial; nombres de perfil `^[a-z0-9-]{1,32}$` | `valor inválido en <ruta>: <motivo>` |
| R14 | Rangos: `jobsPerDayPerProvider` 1–50, `maxPromptChars` 1000–50000, `jobTimeoutSec` 30–1800, `draftHours` 1–168, `resultDays` 1–90, `auditDays` 7–365, recordatorios 0–40320 | `fuera de rango en <ruta>: <min>–<max>` |

**Avisos.** No cambian el código de salida, salvo con `--strict`, que los convierte en errores:

| # | Condición | Mensaje |
|---|---|---|
| W1 | `skillId` es el marcador de ceros fuera de la demo | `skillId de ejemplo: reemplázalo por el de tu skill` |
| W2 | `installation.id` es `jv-demodemodemodemodemodemode` fuera de la demo | `installation.id de ejemplo: genera uno propio` |
| W3 | Una frase de `alexa.phrases` no figura como aprobada en `calibrationFile` (o el archivo no existe). No aplica en la demo | `frase de control sin calibrar: «<frase>»` |

**Archivo de calibración.** Se valida con zod: `{ "version": 1, "approved": [ { "phrase": string, "intent": "process"|"save"|"discard"|"confirmSwitch", "approvedAt": ISO-8601 } ] }`. La comparación usa `normalizePhrase` (§7.4).

**Salida de `config validate`:**
- una línea por hallazgo, `error <ruta>: <mensaje>` o `aviso <ruta>: <mensaje>`;
- una línea final, `configuración válida (N avisos)` o `configuración inválida (N errores)`.

**Nunca imprimas el valor de un secreto sospechoso.** Con `--json`, la salida es `{ ok, errors[], warnings[] }`.

**Códigos de salida:**
- 0: válida, aunque tenga avisos sin `--strict`.
- 1: inválida, incluido un YAML con errores de sintaxis.
- 2: archivo inexistente o ilegible (`no se pudo leer <archivo>`) o argumentos incorrectos.

### 7.2 Nombre de invocación (`invocation-name.ts`)

Las reglas se evalúan en este orden y se devuelve el primer error. Cita A1 y A2 de `docs/PLAN.md` §14 en un comentario.

1. Sin mayúsculas: `el nombre de invocación debe ir en minúsculas`.
2. Sin dígitos: `el nombre de invocación no puede contener dígitos; escríbelos con letras`.
3. Solo letras (incluidas á, é, í, ó, ú, ü y ñ) y espacios simples: `el nombre de invocación solo admite letras y espacios`.
4. Al menos dos palabras: `el nombre de invocación debe tener al menos dos palabras`.
5. Sin palabras reservadas (`alexa`, `amazon`, `echo`, `computer`, `skill`, `app`): `el nombre de invocación no puede contener la palabra reservada «<p>»`.
6. Sin palabras de lanzamiento: `el nombre de invocación no puede contener la palabra de lanzamiento «<p>»`. Lista conservadora propia:
   > abre, abrir, inicia, iniciar, empieza, empezar, comienza, comenzar, pregunta, preguntar, pide, pedir, dile, decir, usa, usar, habla, hablar, ejecuta, ejecutar, carga, cargar
7. Si tiene exactamente dos palabras, ninguna puede ser artículo o preposición: `en un nombre de dos palabras ninguna puede ser artículo o preposición («<p>»)`. Lista:
   > el, la, los, las, lo, un, una, unos, unas, al, del, a, ante, bajo, con, contra, de, desde, durante, en, entre, hacia, hasta, mediante, para, por, según, sin, sobre, tras

### 7.3 Guardia de secretos (`secrets-guard.ts`)

Recorre el YAML ya parseado (objetos y arreglos, a cualquier profundidad) **antes** del esquema.

**Claves.** Coincidencia sin distinguir mayúsculas:

```
/(token|secret|password|passwd|api_?key|private_?key|client_?secret|refresh)/i
```

Si el valor es una cadena que no empieza por `secret://`, es R4.

**Valores.** Cualquier cadena que coincida con alguno de estos patrones es R5:

```
^gh[pousr]_  ^github_pat_  ^sk-  ^AIza  ^GOCSPX-  ^xox[abpr]-  ^ya29\.  ^1//  -----BEGIN
amzn1\.ask\.skill\.(?!00000000-0000-0000-0000-000000000000)
```

El patrón del ID de skill no se aplica a la clave `alexa.skillId`, que es su lugar previsto; en cualquier otra clave sigue siendo R5.

### 7.4 `normalizePhrase` (`phrases.ts`)

Pasa a minúsculas, quita las tildes con NFD (pero **conserva la ñ**), elimina la puntuación (`¿?¡!.,;:"'`) y colapsa los espacios. Ejemplos:
- `¡Sí, guárdalo!` → `si guardalo`
- `Listo,   procesa.` → `listo procesa`
- `año` → `año`

### 7.5 `jarvis doctor`

**Solo lectura y sin red.** Una línea por comprobación, `ok|aviso|error <comprobación>: <detalle>`:

| Comprobación | Resultado |
|---|---|
| Node | major 24 = `ok`; otro = `error` |
| pnpm | ≥ 10 = `ok`; si no, `aviso` |
| git | presente = `ok`; ausente = `error` |
| gitleaks | Binario en `.tools/` con la versión de `tools.lock.json` y suma correcta = `ok`; ausente = `aviso` con «ejecuta pnpm tools:fetch»; suma distinta = `error`. Un gitleaks global se ignora |
| hooks | `.git/hooks/pre-commit` y `pre-push` de lefthook presentes = `ok`; si no, `aviso` |
| configuración | Con `--file <ruta>`, o si existe `jarvis.config.yaml` en la raíz, la valida igual que `config validate` y resume |

- **Código de salida:** 1 si hay algún `error`; 0 en otro caso.
- **Pruebas:** la ejecución de comandos externos se inyecta, así que se prueba sin depender de lo instalado.

### 7.6 Hooks (`lefthook.yml`)

- **pre-commit:** `node scripts/tools/gitleaks.mjs git --pre-commit --staged --redact --config .gitleaks.toml`.
  - Si el binario de `.tools/` falta o su suma no coincide, el hook **falla cerrado** con el mensaje `gitleaks no disponible: ejecuta pnpm tools:fetch`. No descarga nada por su cuenta.
- **pre-push:** `node scripts/hooks/pre-push-guard.mjs`.
  - Lee por stdin las líneas `<ref local> <sha local> <ref remota> <sha remota>`. Las refs que no son `refs/heads/main` pasan.
  - Para `refs/heads/main` solo hay **una excepción**, la creación inicial. Se admite si se cumplen las cuatro condiciones:
    1. el SHA remoto son 40 ceros (la rama no existe en el remoto);
    2. el SHA local no son ceros (no es un borrado);
    3. el commit no tiene padres (`git rev-list --parents -n 1 <sha>` devuelve un solo SHA);
    4. su árbol es el árbol vacío (`git rev-parse <sha>^{tree}` = `4b825dc642cb6eb9a060e54bf8d69288fbee4904`).
    Entonces sale con 0 y el mensaje `creación inicial de main permitida: commit raíz vacío`.
  - Todo lo demás hacia `main` sale con 1 y `push directo a main bloqueado: abre un PR`. Eso incluye actualizar, *force push*, borrar y crear `main` con contenido o con historia.
  - Si un comando de git falla, el hook bloquea (falla cerrado).
  - La excepción no añade contenido a `main`. Por eso no debilita el control, y después de P-1 el ruleset de GitHub lo refuerza en el servidor.

### 7.7 `.gitleaks.toml`

- `[extend] useDefault = true`.
- Reglas propias:
  - `jarvis-alexa-skill-id`: `amzn1\.ask\.skill\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`, con una lista permitida para el UUID de ceros.
  - `jarvis-tailnet-host`: `[a-z0-9-]+\.[a-z0-9-]+\.ts\.net`.
  - `jarvis-workers-host`: `[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev`.
- Si `docs/PLAN.md` dispara alguna regla, **no lo modifiques**. Agrega una entrada de lista permitida tan precisa como sea posible (archivo y regex) y explícala en el informe.

### 7.8 CI (`.github/workflows/ci.yml`) y Dependabot

**Disparadores y ajustes generales:**
- `pull_request` y `push` a `main`.
- `permissions: contents: read` a nivel del workflow; ningún job lo amplía.
- `concurrency` por ref con `cancel-in-progress`.

**Jobs:**

| Job | Pasos |
|---|---|
| `verify` (ubuntu-latest) | `actions/checkout` con `persist-credentials: false`; `pnpm/action-setup`; `actions/setup-node` con `node-version-file: .nvmrc` y caché de pnpm; `pnpm install --frozen-lockfile`; `node scripts/tools/fetch-tool.mjs gitleaks`; `pnpm verify`; `pnpm test:coverage` |
| `secrets` | checkout con `fetch-depth: 0`; `actions/setup-node`; `node scripts/tools/fetch-tool.mjs gitleaks`; `node scripts/tools/gitleaks.mjs git --redact --config .gitleaks.toml`. Mismo binario y misma suma que en la laptop |
| `deps` | `node scripts/tools/fetch-tool.mjs osv-scanner`; OSV-Scanner sobre `pnpm-lock.yaml` con la sintaxis de la versión fijada (anótala en el informe) |

**Fijación de acciones:**
- Toda `uses:` va fijada a un SHA de 40 caracteres, con la versión en un comentario.
- Obtén los SHA con `git ls-remote https://github.com/<org>/<acción> refs/tags/<versión>`. Si la etiqueta es anotada, usa la línea `^{}`.

**Prohibido:** `pull_request_target`, `secrets.*` y escribir en el repo.

**Dependabot:** `npm` y `github-actions`, semanal, con las actualizaciones agrupadas.

**Prueba de política (`test/ci-policy.test.ts`).** Parsea el workflow con `yaml` y comprueba:
- `permissions` a nivel del workflow es exactamente `{ contents: read }`, y ningún job declara `write`;
- toda `uses:` termina en `@` seguido de 40 caracteres hexadecimales;
- el texto no contiene `secrets.` ni `pull_request_target`;
- existen los jobs `verify`, `secrets` y `deps`;
- todo checkout lleva `persist-credentials: false`;
- `verify` prepara y verifica Gitleaks después de instalar dependencias y antes de ejecutar las pruebas.

### 7.9 Documentación y plantillas

| Archivo | Contenido |
|---|---|
| `README.md` | Qué es Jarvis, estado (M0), requisitos, comandos de desarrollo, enlace al plan. Sin datos personales |
| `CONTRIBUTING.md` | Resumen de §10 del plan: issue → rama → PR, Conventional Commits en español, `pnpm verify` por commit, integración con *merge commit* tras `git rebase -x` |
| `SECURITY.md` | Reportes por *private vulnerability reporting* de GitHub (sin correo). Alcance. «No publiques detalles en issues». Solo pruebas defensivas |
| `.github/pull_request_template.md` | La lista de verificación de §10.1 del plan |
| `.github/ISSUE_TEMPLATE/` | `tarea.yml` (alcance, fuera de alcance, aceptación); `bug.yml`; `seguridad.yml` (redirige a reporte privado); `config.yml` con `blank_issues_enabled: false` |
| `docs/THREAT_MODEL.md` v0 | Tabla T1–T20 del plan §8.3, con la columna «Estado» (`planificada` o `implementada en PR-1`); detalle de las de este PR: T9 (cadena de suministro) y T10 (secretos en el repo) |
| `docs/adr/0001-stack.md` | Decisión de stack del plan (S-1) |
| `docs/adr/0002-modos-y-proveedores.md` | Modos local y nube, y proveedores (§1 y §6.1 del plan) |
| `docs/adr/0003-puerta-de-verificacion-ia.md` | §6.1.1 del plan |
| `docs/adr/0004-epocas-de-ejecucion.md` | §5.4.1 del plan |
| `docs/fuentes.md` | Tabla con ID, URL, «verificado: 2026-12-08» y la marca † copiadas de §14 del plan. No vuelvas a verificar |
| `docs/setup/desarrollo.md` | Prerrequisitos de §3, comandos de §10, cómo funcionan los hooks |
| `docs/setup/publicar-repo.md` | El paso humano P-1 del plan §12, con el ruleset de §10.3 y la alternativa de §10.4 |
| `LICENSE` | El texto de Apache-2.0, literal |

Los ADR siguen el formato contexto / decisión / consecuencias / estado (`aceptada`).

`docs/setup/desarrollo.md` explica `pnpm tools:fetch`, qué hacen los hooks y por qué está prohibido `--no-verify`. `docs/setup/publicar-repo.md` reproduce los pasos de P-1 del plan §12: repo sin inicializar, push de `main` con el commit raíz vacío y ruleset inmediato.

### 7.10 Gitleaks local y reproducible (sin instalación global)

**`tools.lock.json`** (versionado). Por herramienta (`gitleaks`, `osv-scanner`) contiene:
- la versión exacta;
- por plataforma (`win32-x64`, `linux-x64`, `darwin-arm64`, `darwin-x64`):
  - `url`: el archivo de la release oficial en `github.com/<org>/<repo>/releases/download/…`;
  - `format`: `archive` para un paquete comprimido o `binary` para un ejecutable publicado directamente;
  - `archiveSha256`: el SHA-256 del archivo publicado, **copiado del archivo de sumas oficial** de esa release;
  - `executable`: ruta del ejecutable dentro del paquete o nombre local del binario suelto;
  - `executableSha256`: el SHA-256 **del ejecutable que se instalará**. Para `binary`, debe ser igual al del archivo publicado.

Usa la última versión estable de gitleaks 8.x (≥ 8.19). No calcules `archiveSha256` confiando solo en el archivo descargado; si no existe un archivo de sumas oficial, detente (§12). Para cada plataforma del lockfile, descarga en un directorio temporal fuera del repo, verifica la suma oficial y calcula `executableSha256` sobre el ejecutable extraído si el formato es `archive`. Para `binary`, registra la misma suma oficial en ambos campos. El informe muestra los dos valores por plataforma.

**`scripts/tools/fetch-tool.mjs <herramienta>`.** Solo módulos de Node, sin dependencias:
1. Lee el lockfile y la entrada de la plataforma actual; si no hay, sale con 1: `plataforma no soportada: <p>`.
2. **Caché.** Solo se reutiliza `.tools/<herramienta>/<versión>/` si el SHA-256 del **ejecutable**, calculado en ese momento, coincide con `executableSha256`. Que existan el archivo descargado o un marcador no cuenta. Si no coincide, borra ese directorio y sigue en el paso 3.
3. Descarga con `fetch` a un archivo temporal dentro de `.tools/` y calcula su SHA-256. **Si no coincide con `archiveSha256`, borra el archivo** y sale con 1: `suma SHA-256 incorrecta para <herramienta> <versión>`.
4. Para `archive`, extrae con `tar -xf` a un directorio temporal. Para `binary`, coloca allí el ejecutable ya verificado directamente, sin usar `tar`. Calcula el SHA-256 del ejecutable que se instalará. Si no coincide con `executableSha256`, limpia los temporales y sale con 1: `suma SHA-256 del ejecutable incorrecta para <herramienta> <versión>`. Si coincide, mueve el directorio de forma atómica a `.tools/<herramienta>/<versión>/` y limpia la descarga temporal. La instalación solo conserva el ejecutable y los archivos necesarios para su uso, sin el paquete descargado ni marcadores de integridad.
5. La URL debe empezar por `https://github.com/` y el host final de las redirecciones debe ser de GitHub. Si no, aborta.

**`scripts/tools/gitleaks.mjs <args…>`.** Antes de **cada** ejecución:
1. Resuelve la ruta del ejecutable desde el lockfile.
2. Comprueba que esa ruta está dentro de `.tools/`, que es un archivo regular y que no es un enlace simbólico.
3. Lee el archivo completo y calcula su SHA-256.
4. Lo compara con `executableSha256` del lockfile versionado. Nunca lo compara con un valor guardado dentro de `.tools/`.
5. Solo si coincide, ejecuta **esa misma ruta** con `spawn` (arreglo de argumentos, sin shell) y devuelve su código de salida.

Si falta el ejecutable, está fuera de `.tools/`, es un enlace o la suma no coincide, sale con 2 y `gitleaks no disponible: ejecuta pnpm tools:fetch`, sin ejecutar nada. Un gitleaks en el `PATH` nunca se usa.

**Diseño para probar.** `fetch`, la plataforma y `spawn` se inyectan, así que las pruebas unitarias no usan la red.

**Pruebas de esta sección** (en `fetch-tool.test.ts`; se suman a las de §9):
- **Binario alterado con todo lo demás intacto.** Se descarga y extrae bien; luego se modifica un byte del ejecutable extraído, dejando intactos el lockfile y cualquier archivo descargado o marcador que una implementación hubiera dejado. Resultado: `gitleaks.mjs` sale con 2 y el espía de `spawn` registra 0 llamadas.
- **Ejecutable sustituido** por otro archivo con el mismo nombre y tamaño: mismo resultado.
- **Ejecutable reemplazado por un enlace simbólico** al original (si la plataforma lo permite; si no, la prueba se omite con su motivo): mismo resultado.
- **Caché con el ejecutable alterado:** `fetch-tool.mjs` no lo reutiliza, vuelve a descargar y deja el ejecutable con la suma correcta.
- **Archivo descargado correcto pero ejecutable extraído distinto** de `executableSha256` (archivo simulado): sale con 1 y no queda nada en `.tools/`.
- **Después de una instalación correcta** no queda en `.tools/` ningún archivo descargado.

## 8. Commits (en este orden; cada uno pasa su `verify`)

`verify` crece con los commits. En cada commit debe existir y pasar:

| # | Mensaje | `verify` incluye |
|---|---|---|
| 1 | `chore: inicializa workspace pnpm con TypeScript estricto` | `typecheck` |
| 2 | `chore: agrega lint, formato y pruebas` | `format:check`, `lint`, `typecheck`, `test`, `build` |
| 3 | `feat(config): esquema de instalación con zona, idioma, modo y claves estrictas` | igual |
| 4 | `feat(config): validación del nombre de invocación de Alexa` | igual |
| 5 | `feat(config): guardia de secretos, vías de IA bloqueadas, reglas por modo y modo estricto` | igual |
| 6 | `feat(cli): comandos config validate y doctor con configuraciones de ejemplo` | + `jarvis config validate --file config/jarvis.config.example.yaml` y `… --strict --file config/demo.config.yaml` |
| 7 | `ci: herramientas fijadas con SHA-256, workflow con permisos mínimos y prueba de política` | igual (incluye `fetch-tool.test.ts` y `ci-policy.test.ts`) |
| 8 | `chore(sec): hooks con excepción de creación de main, reglas de gitleaks, SECURITY.md, plantillas y dependabot` | igual (incluye `pre-push-guard.test.ts` y `gitleaks-rules.test.ts`) |
| 9 | `docs: README, contribución, ADR, modelo de amenazas v0, fuentes, guías y plan` | igual |

La revisión añadió dos commits sobre esa base: `3bc0a88` para R1 y `c4b2904` para preparar Gitleaks en el job `verify`. Los ajustes documentales de revisión pueden quedar en un commit separado.

## 9. Pruebas obligatorias

**`packages/config`** (cobertura ≥ 90 % de líneas y ramas):

| Caso | Esperado |
|---|---|
| `asistente jarvis`, `mi asistente jarvis` | válido |
| `jarvis` | «al menos dos palabras» |
| `abre jarvis` | «palabra de lanzamiento «abre»» |
| `el jarvis` | «artículo o preposición («el»)» |
| `alexa jarvis` | «palabra reservada «alexa»» |
| `Asistente Jarvis` | «minúsculas» |
| `asistente 2` | «dígitos» |
| `asistente-jarvis` | «solo admite letras y espacios» |
| Zonas `America/Guayaquil`, `America/New_York` | válidas |
| Zonas `GMT-5`, `America/Guayakil` | `zona horaria inválida: …` |
| Idioma `en-US` | `idioma no soportado: en-US (soportados: es-US)` |
| `githubToken: <ghp_ generado>` en cualquier nivel | R4; **la salida no contiene el token** |
| `notas: <sk-… generado>` | R5; la salida no lo contiene |
| `clientSecret: secret://google/cliente` | sin error de secreto (falla luego como clave desconocida, R12) |
| `providers.anthropic.enabled: true` | R6 |
| `model: fable` | R7 |
| demo con `calendar.backend: google` | R8 |
| `testing.faultInjection: [after_insert]` en local | R9 |
| `mode: cloud` | R10 |
| `funnelPort: 443`; `inboxPort` igual a `gatewayPort` | R11 |
| `enabeld: false` (error de escritura) | R12 |
| `pathPrefix: ../fuera` | R13 |
| `jobsPerDayPerProvider: 0` | R14 |
| Ejemplo sin `calibration.json` | válido con W1, W2 y W3; con `--strict`, inválido |
| Ejemplo con `calibration.json` temporal que aprueba las 4 frases y con `skillId` e `id` no de ejemplo (generados en la prueba) | válido con `--strict` y 0 avisos |
| `normalizePhrase` | los tres ejemplos de §7.4 |

**`apps/cli`.** Las pruebas lanzan la CLI real como proceso, con la ruta citada:
- Los códigos de salida 0, 1 y 2, incluido el archivo inexistente.
- `--json` produce JSON válido.
- `doctor` con dependencias inyectadas: Node 22 da `error` y código 1; sin gitleaks da `aviso` y código 0.

**Raíz:**
- `ci-policy.test.ts`: §7.8.
- `pre-push-guard.test.ts`. Crea repos git temporales y lanza el hook con stdin construido:

  | Caso | Código y mensaje |
  |---|---|
  | Crear `main` (SHA remoto en ceros) con un commit raíz vacío (`git commit --allow-empty` en un repo nuevo) | 0, `creación inicial de main permitida: commit raíz vacío` |
  | Crear `main` con un commit raíz **con archivos** | 1, `push directo a main bloqueado: abre un PR` |
  | Crear `main` con un commit vacío **que tiene padre** | 1, igual |
  | Actualizar `main` (SHA remoto distinto de ceros), incluido el mismo commit raíz vacío | 1, igual |
  | Borrar `main` (SHA local en ceros) | 1, igual |
  | Varias líneas, una de ellas hacia `main` no admitida | 1 |
  | SHA local inexistente en el repo (git falla) | 1, falla cerrado |
  | `refs/heads/feat/x` | 0 |
  | stdin vacío | 0 |

- `fetch-tool.test.ts`. Con `fetch` y la plataforma inyectados, sin red:
  - un paquete con suma correcta extrae el ejecutable y comprueba `executableSha256`, sin dejar el paquete descargado ni un marcador `.sha256`;
  - un binario suelto con suma correcta se instala sin llamar a `tar`, con el mismo `executableSha256` y sin dejar otra copia ni marcador;
  - una suma incorrecta sale con 1, con el mensaje de §7.10, y no deja nada en `.tools/` (ni el temporal);
  - una plataforma sin entrada sale con 1;
  - una URL que no es de GitHub, o que redirige fuera de GitHub, aborta;
  - si ya está en caché con la suma correcta, `fetch` no se llama;
  - `gitleaks.mjs` con el binario alterado después de la descarga sale con 2 y no lo ejecuta.
- `gitleaks-rules.test.ts`. Usa el binario de `.tools/`; si no se ha descargado, `describe.skipIf` lo omite con el motivo en la salida. En un directorio temporal genera muestras de cada regla propia y del UUID de ceros: `gitleaks dir` detecta las primeras e ignora la segunda. En la comprobación final (§10) **no** puede quedar omitida.

**Fixtures.** Las de `test/fixtures/` solo contienen casos **sin** secretos:
- `zona-invalida.yaml`
- `invocacion-una-palabra.yaml`
- `idioma-invalido.yaml`
- `proveedor-habilitado.yaml`
- `demo-con-integracion.yaml`
- `clave-desconocida.yaml`
- `funnel-puerto-443.yaml`

Los casos con secretos se generan en archivos temporales.

## 10. Comprobación final (ejecútala completa y copia los resultados en el informe)

```powershell
git status --porcelain                                    # vacío
pnpm install --frozen-lockfile; pnpm tools:fetch          # descarga y verifica gitleaks en .tools/
pnpm verify                                               # código 0
pnpm test:coverage                                        # umbrales cumplidos; gitleaks-rules NO omitida
Get-Command gitleaks -ErrorAction SilentlyContinue        # sin resultado: no hay instalación global

pnpm jarvis config validate --file config/jarvis.config.example.yaml; $LASTEXITCODE
#  → 0, con 3 avisos o más y "configuración válida (N avisos)"
pnpm jarvis config validate --strict --file config/jarvis.config.example.yaml; $LASTEXITCODE
#  → 1
pnpm jarvis config validate --strict --file config/demo.config.yaml; $LASTEXITCODE
#  → 0, "configuración válida (0 avisos)"
pnpm jarvis config validate --file packages/config/test/fixtures/zona-invalida.yaml; $LASTEXITCODE
#  → 1, "zona horaria inválida: America/Guayakil"
pnpm jarvis config validate --file packages/config/test/fixtures/invocacion-una-palabra.yaml; $LASTEXITCODE
#  → 1, "el nombre de invocación debe tener al menos dos palabras"
pnpm jarvis config validate --file packages/config/test/fixtures/proveedor-habilitado.yaml; $LASTEXITCODE
#  → 1, "la vía de IA anthropic no puede habilitarse: …"
pnpm jarvis config validate --file no-existe.yaml; $LASTEXITCODE
#  → 2
pnpm jarvis doctor; $LASTEXITCODE                         # → 0, sin líneas "error"

# Cada commit pasa por sí solo (instala en cada paso):
git rebase -x "pnpm install --frozen-lockfile && pnpm verify" main    # sin conflictos ni cambios
git log --oneline --reverse main..HEAD                    # 9 commits base, 2 correcciones y ajuste documental si está confirmado

# Secretos e higiene:
pnpm secrets:scan; $LASTEXITCODE                                      # → 0
git grep -n -I -E "C:\\Users|@gmail\.com|@outlook\.com|@hotmail\.com" -- . ':!docs/PLAN.md' ':!docs/encargos/PR-1.md'
#  → sin resultados
git remote -v                                             # vacío

# Hook pre-commit (en una rama temporal desechable):
git switch -c tmp/prueba-hook
node -e "const c='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';let s='ghp_';for(let i=0;i<36;i++)s+=c[require('crypto').randomInt(62)];require('fs').writeFileSync('fuga-prueba.txt',s)"
git add fuga-prueba.txt; git commit -m "prueba"; $LASTEXITCODE       # → distinto de 0 (bloqueado)
git reset -q fuga-prueba.txt; Remove-Item fuga-prueba.txt
git switch chore/1-base-repo; git branch -D tmp/prueba-hook

# Hook pre-push contra repos bare temporales FUERA del proyecto (sin agregar remotos ni --no-verify).
# a) Creación inicial de main con el commit raíz vacío: permitida; después, cualquier push a main se bloquea.
$bare = Join-Path $env:TEMP "jarvis-remoto-prueba.git"; git init --bare -q $bare
git push $bare main:refs/heads/main; $LASTEXITCODE                   # → 0, "creación inicial de main permitida"
git push $bare HEAD:refs/heads/main; $LASTEXITCODE                   # → 1, "push directo a main bloqueado"
git push $bare --delete main; $LASTEXITCODE                          # → 1, bloqueado
git push $bare HEAD:refs/heads/prueba; $LASTEXITCODE                 # → 0
# b) Crear main con contenido en un remoto vacío: bloqueado.
$bare2 = Join-Path $env:TEMP "jarvis-remoto-prueba-2.git"; git init --bare -q $bare2
git push $bare2 HEAD:refs/heads/main; $LASTEXITCODE                  # → 1, "push directo a main bloqueado"
Remove-Item -Recurse -Force $bare, $bare2
```

## 11. Criterios de aceptación

- [ ] Los prerrequisitos de §3 se comprobaron y el repo se creó como indica §4.
- [ ] `git log --oneline --reverse main..HEAD` muestra los 9 commits base seguidos por las dos correcciones de §8 y cualquier ajuste documental de revisión, con Conventional Commits en español.
- [ ] `git rebase -x "pnpm install --frozen-lockfile && pnpm verify" main` termina sin errores: cada commit compila y pasa sus pruebas.
- [ ] Todas las pruebas de §9 existen y pasan. La cobertura de `packages/config` es ≥ 90 % de líneas y ramas.
- [ ] Cada comando de §10 da el resultado indicado.
- [ ] gitleaks no encuentra nada en el historial. No hay datos personales ni literales con forma de secreto.
- [ ] El workflow pasa `ci-policy.test.ts`: permisos mínimos, acciones fijadas por SHA, sin secretos ni `pull_request_target`.
- [ ] Ninguna vía de IA puede habilitarse. `mode: cloud` se rechaza. La demo no admite integraciones reales.
- [ ] Ningún error ni aviso imprime el valor de un secreto sospechoso.
- [ ] El hook `pre-push` solo admite crear `main` con el commit raíz vacío. Todo lo demás hacia `main` se bloquea, también cuando un comando de git falla. No se usó `--no-verify` en ningún momento.
- [ ] Gitleaks se ejecuta desde `.tools/` con la versión y la suma de `tools.lock.json`, sin instalación global. Una suma incorrecta impide ejecutarlo. Hook, `pnpm secrets:scan` y CI usan el mismo binario.
- [ ] El informe incluye el inventario de herramientas opcionales de §14 y ninguna fue necesaria para pasar §10.
- [ ] Solo se usaron las dependencias de §5, con versiones exactas, y `pnpm-lock.yaml` está versionado.
- [ ] Los cambios a `docs/PLAN.md` y `docs/encargos/PR-1.md` corresponden a las correcciones autorizadas durante la implementación y a la actualización documental de la revisión. Comprueba el diff de los dos archivos.
- [ ] Sin remotos, sin push a servidores, sin cuentas creadas, sin software del sistema instalado.
- [ ] La revisión humana queda pendiente: el agente no integra.

## 12. Cuándo detenerte y preguntar (no improvises)

- Falta un prerrequisito de §3, o `git config user.name` o `user.email` están vacíos.
- Ya existe `.git` en la carpeta.
- Algo requiere una cuenta, un token, un remoto, software del sistema o una dependencia fuera de §5.
- Una regla de este encargo contradice otra, o el plan contradice el encargo de forma que cambia el resultado.
- Una prueba de §9 no puede pasar sin cambiar el alcance.
- No puedes obtener un SHA o una suma de verificación oficial. **No inventes valores.**
- Un hook bloquea algo que crees legítimo: no lo saltes; detente y explica.
- Una herramienta opcional de Claude Code pide habilitarse, instalarse o ampliar permisos.

## 13. Informe final (en tu respuesta, no en el repo)

1. Rama y salida de `git log --oneline main..HEAD`.
2. El resultado de cada comando de §10, con los códigos de salida.
3. La cobertura por paquete.
4. Las versiones exactas: Node, pnpm, gitleaks y OSV-Scanner (de `tools.lock.json`) y cada dependencia.
5. Los SHA de acciones y las sumas usadas, con su origen.
6. Las desviaciones del encargo y su motivo, incluidas las listas permitidas de gitleaks.
7. El texto propuesto para la descripción del PR #1: alcance, fuera de alcance, cómo probar y la lista de §11 marcada. El humano lo usará en P-1.
8. El inventario de §14: lo activo al empezar, lo que usaste y para qué, y lo que recomendarías habilitar, con sus hooks y permisos revisados.

## 14. Herramientas opcionales de Claude Code (plan §10.6)

Son ayudas, no requisitos. La ruta reproducible es git local, `pnpm` y los comandos de §10: cualquier persona debe poder repetir este PR sin ellas.

1. **Al empezar, haz inventario de lo que está realmente activo** en tu sesión, no de lo instalado ni de lo que recuerdes: skills listadas, plugins (`/plugin`), servidores MCP y su estado (`/mcp`), hooks (`/hooks`) y permisos (`/permissions`). Anótalo para el informe.
2. **Karpathy Guidelines:** si está activa, úsala como guía de trabajo (pensar antes de escribir, simplicidad, cambios quirúrgicos, objetivos verificables). Si no está, aplica esos mismos principios mediante las reglas de este encargo. No la instales.
3. **Útiles para este PR, si ya están activas:** `security-review` y `code-review` sobre el diff local (`main..chore/1-base-repo`) antes de entregar. Sus hallazgos se corrigen dentro del alcance o se anotan en el informe.
4. **No uses** el plugin o MCP de GitHub (no hay remoto y no se crean repos ni PRs) ni conectores de Google, correo o almacenamiento. Calendar, el repo de resultados y los proveedores de IA serán integraciones **de Jarvis**, con sus propias autorizaciones, en PRs posteriores.
5. **No habilites ni instales nada.** Si algo merece habilitarse, recomiéndalo en el informe tras revisar su origen, sus hooks (qué ejecutan y cuándo) y sus permisos. Descártalo si aprueba comandos automáticamente, envía contenido fuera o toca credenciales.
