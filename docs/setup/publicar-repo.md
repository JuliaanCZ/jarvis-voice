# Publicar el repositorio (paso humano P-1)

Lo hace una persona, después de revisar PR-1. No es parte de ningún PR.

## Pasos

1. Revisa PR-1 en tu equipo con su informe. Ejecuta `pnpm install` y `pnpm tools:fetch`.
2. Crea en GitHub el repositorio público **sin inicializar** (sin README, licencia ni `.gitignore`),
   para que `main` no exista.
3. Publica `main`, que solo tiene el commit raíz vacío:

   ```sh
   git remote add origin <url>
   git push origin main
   ```

   El hook lo admite e imprime «creación inicial de main permitida». **Nunca uses `--no-verify`.**

4. Inmediatamente, configura el repositorio:
   - Solo _merge commit_ (deshabilita _squash_ y _rebase merge_).
   - El ruleset de abajo.
   - _Private vulnerability reporting_ y alertas de Dependabot.
5. `git push origin chore/1-base-repo`, abre el PR #1, comprueba que el CI pasa e intégralo con un
   _merge commit_.
6. Añade `CODEOWNERS` con tu usuario en un PR pequeño y decide si el agente tendrá su propia cuenta.

## Ruleset de `main` (repositorio público)

- Prohíbe borrarla y los _force push_.
- Exige PR.
- Exige los checks `verify`, `secrets` y `deps` al día. GitHub solo deja elegirlos después de que se
  hayan ejecutado una vez: añádelos cuando corra el CI del PR #1, antes de integrarlo.
- Exige resolver las conversaciones.
- Si el agente usa su propia cuenta, exige además una aprobación.

## Si el repositorio es privado en GitHub Free

La protección de ramas no está disponible. Los controles prácticos son:

1. El hook `pre-push` (ya incluido).
2. Un workflow `main-guard` que compruebe que cada push a `main` es el _merge_ de un PR en verde.
3. Una revisión semanal: `git log --first-parent --no-merges main` debe salir vacío (salvo el commit
   raíz).
4. Solo la persona propietaria integra.

Los puntos 2 y 3 **no existen todavía**: si eliges un repositorio privado, hay que añadirlos en un PR.
