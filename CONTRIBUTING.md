# Cómo contribuir

Resumen del flujo del plan §10.

## Reglas

- `main` siempre estable.
- Un issue, una rama, un PR. Ramas cortas con el formato `<tipo>/<issue>-<tema>`.
- Commits con _Conventional Commits_ en español.
- **Cada commit compila y pasa `pnpm verify`.**
- Una tarea a la vez. Quien programa (persona o IA) no toca nada fuera del alcance del issue.
- Nunca se usa `--no-verify` ni se desactivan los hooks.
- Sin secretos, IDs reales ni datos personales en el repositorio.

## Antes de integrar

Una persona lee el diff completo, hace las pruebas manuales que indique el PR y completa la lista de la
plantilla.

## Integración que conserva los commits

```sh
git fetch origin
git rebase origin/main
git rebase -x "pnpm verify" origin/main
git push --force-with-lease
gh pr merge <n> --merge
```

El único método de integración habilitado es el _merge commit_: _squash_ y _rebase merge_ reescriben
los commits.
