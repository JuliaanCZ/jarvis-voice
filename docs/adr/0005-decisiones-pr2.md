# ADR-0005 · Decisiones previas a PR-2

**Estado:** propuesta (la acepta la revisión de PR-2)

## Contexto

El [encargo de PR-2](../encargos/PR-2.md) pide registrar, antes de implementarlas, las desviaciones que
afecten al plan. También hay puntos del plan que admiten más de una lectura.

## Decisiones

1. **SQLite con `node:sqlite`**, incluido en Node 24, en lugar de `better-sqlite3` (supuesto S-1).
   Evita un módulo nativo de terceros y conserva la regla de PR-1: ninguna dependencia ejecuta scripts
   de instalación.
2. **Transacciones con una función síncrona.** El puerto de almacenamiento devuelve una promesa, pero
   el trabajo dentro de la transacción no puede esperar nada. Así la comprobación de época, vigencia y
   consumo es atómica con el cambio de estado. D1 no ofrece transacciones interactivas: PR-14 o PR-15
   tendrán que adaptar este puerto.
3. **Regla de los 6 segundos.** Se rechaza toda entrada tardía que cambie contenido, autorice,
   descarte o prepare un reintento, no solo las confirmaciones. «Cancela» y el silencio sí se aplican,
   porque solo retiran preguntas pendientes.
4. **Cola caducada.** Un trabajo en cola con más de 15 minutos pasa a `requiere_confirmación`, igual
   que tras un cambio de época (SEC-RET-05). El estado `caducado` queda reservado.
5. **Purga del contenido enviado.** Se borra 24 horas después de que el trabajo termine. Un pedido que
   espera confirmación se trata como un borrador abierto: 72 horas sin actividad, y el trabajo queda
   `cancelado`.
6. **Clave maestra en Windows:** `@napi-rs/keyring`, como indica el plan. Comprobado en Windows 11 con
   entradas temporales: guarda una credencial genérica en el Administrador de credenciales, con
   persistencia `Enterprise`, que la librería no permite cambiar desde Node.
7. **CLI.** `simulate --db <ruta>` permite probar el almacenamiento persistente con la clave de
   Windows, y `doctor` informa si la clave está presente.
8. **CI.** Windows entra como un job aparte, `verify-windows`, para que `verify`, `secrets` y `deps`
   conserven su nombre. La regla de `main` debe exigir también `verify-windows` antes de integrar.

## Consecuencias

- `node:sqlite` es más reciente que `better-sqlite3`; las pruebas de contrato cubren lo que se usa.
- La persistencia `Enterprise` puede sincronizar la credencial en una cuenta de dominio con perfiles
  móviles.
- Cualquier programa que se ejecute con el mismo usuario de Windows puede leer la credencial.

## Añadido durante la implementación

- `JARVIS_SIN_ALMACEN_DEL_SISTEMA=1` desactiva el almacén de claves de Windows. Solo puede negar el
  acceso. Las pruebas automáticas lo activan, para que ninguna toque el Administrador de credenciales.
- Los umbrales de cobertura (90 %) se aplican a `core`, `security` y los dos almacenamientos.
- `hookTimeout` pasa a 30 s, igual que `testTimeout`: con más procesos de la CLI en paralelo, el
  `beforeAll` de las reglas de Gitleaks superaba los 10 s por defecto.
- `test/no-network.test.ts` comprueba que ningún paquete importa módulos de red.
- `keys init` crea la clave bajo un bloqueo de archivo en `%TEMP%`, sin recuperación automática: si queda uno abandonado, falla sin tocar nada y la persona lo borra a mano (ver la guía del simulador).
