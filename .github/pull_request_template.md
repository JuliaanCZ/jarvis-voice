## Alcance

Issue: #

Qué cambia y qué queda fuera:

## Cómo probarlo

## Lista de verificación

- [ ] El cambio se limita al alcance del issue.
- [ ] `pnpm verify` pasa en cada commit (`git rebase -x "pnpm verify" origin/main`).
- [ ] Se añadieron las pruebas de seguridad (SEC) que correspondan.
- [ ] Gitleaks no encuentra nada (`pnpm secrets:scan`).
- [ ] Los registros no contienen contenido dictado, tokens ni identificadores.
- [ ] Documentación y ADR actualizados; `docs/THREAT_MODEL.md` si cambia un límite de confianza.
- [ ] Evidencia de las pruebas manuales, sin datos personales.
- [ ] Leí el diff completo antes de integrar.
