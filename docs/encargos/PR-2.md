# Encargo PR‑2 · Borradores, almacenamiento local y simulador

## 1. Objetivo y límites

Parte de `main` con el PR‑1 integrado y trabaja en `feat/2-nucleo-borrador`. Sigue las secciones 4.3, 5.4.1, 8.7, 8.9 y el bloque PR‑2 de [PLAN.md](../PLAN.md). Al finalizar, una persona debe poder probar el diálogo escribiendo en la terminal, con datos ficticios y sin cuentas externas.

Implementa el núcleo del diálogo, las autorizaciones ligadas a una época de ejecución, el almacenamiento local y el simulador. En este bloque quedan fuera Alexa, HTTP, Tailscale, Cloudflare, Calendar, la bandeja y cualquier llamada a un proveedor de IA. El simulador usa un ejecutor de prueba que registra solicitudes sin realizar acciones externas.

## 2. Comportamiento observable

1. La primera entrada abre un borrador. El usuario puede dictar por fragmentos, borrar o corregir el último y pedir «¿qué entendiste?». La lectura se limita a 600 caracteres. Hay un borrador abierto por usuario.
2. El silencio termina el turno de escucha y conserva el borrador. «Cancela» conserva el borrador para retomarlo. Descartarlo requiere la confirmación específica «sí, descártalo».
3. Antes de procesar, Jarvis pregunta «¿hay algo más que quieras agregar?». Solo acepta la frase de control «listo, procesa» como turno completo y con la pregunta vigente para la versión actual del borrador. Una frase citada dentro de un fragmento queda como texto. «Sí» y «listo» por sí solos no autorizan.
4. Con el proveedor ficticio del simulador configurado, la confirmación crea un trabajo `noop`. El simulador informa que recibió el encargo. Elige un proveedor ficticio en la preparación del escenario. La selección de proveedores por voz se implementa en PR‑6.
5. Repetir un `requestId` o la confirmación no crea otro trabajo. La identidad del trabajo incorpora instalación, borrador, versión, proveedor, perfil e intento. «Reintenta» solo prepara otro intento desde un estado que lo permita según §4.3. La pérdida de autorización por cambio de época se recupera con una confirmación nueva del **mismo trabajo**, sin incrementar el intento. Un trabajo interrumpido que pudo ejecutarse requiere «reintenta» y una nueva confirmación.
6. Tras un reinicio, suspensión o desconexión detectada, las autorizaciones anteriores dejan de ser válidas. Al retomar, Jarvis lee proveedor, cuenta e inicio del encargo. Solo un nuevo «listo, procesa» en la época actual autoriza el envío simulado. Si cambió el contenido, la confirmación se vincula a la nueva versión. Una entrada con efecto de más de seis segundos se rechaza.

## 3. Módulos y almacenamiento

- `packages/core/draft` mantiene estados, fragmentos, versiones y comandos. La API `turno(entrada) → { respuesta, efectos }` recibe datos del usuario, sesión, solicitud y hora sin depender de Alexa ni de la terminal.
- `packages/core/runtime` concentra el reloj inyectable y `puedeEjecutar()`. La comprobación de época, vigencia y consumo se hace de forma atómica con el cambio de estado del trabajo. El simulador puede generar cambios de época sin conectarse a la red.
- `packages/security` expone `KeyProvider`, con memoria para demo y pruebas y un proveedor protegido por Windows para la laptop, cargado de forma diferida. Comprueba el respaldo real del proveedor Windows antes de usarlo y documenta la implementación elegida. Si falla o falta la clave, el almacenamiento persistente rechaza la operación. Cifra el contenido con AES‑256‑GCM, nonce nuevo por operación y AAD que vincule instalación, tabla, columna e ID.
- `packages/store-memory` y `packages/store-sqlite` comparten pruebas de contrato. La migración `0001_init.sql` cubre `principals`, `drafts`, `fragments`, `jobs`, `authorizations`, `runtime_epochs`, `seen_requests` y `audit_log`. Prueba reapertura y purga por los plazos de §8.7. La auditoría conserva metadatos y excluye el texto dictado y las claves.
- La CLI añade `jarvis simulate` interactivo o con `--script <archivo>` y `jarvis keys init --backend memory|dpapi`. La comprobación del proveedor real solo se hace manualmente en Windows. En CI usa claves de prueba y habilita `windows-latest` además de Ubuntu, manteniendo los nombres de checks requeridos o documentando la actualización necesaria en el ruleset antes del merge.

## 4. Orden de commits

1. Máquina de estados del borrador y pruebas de propiedades.
2. Intérprete, confirmaciones, idempotencia e intentos.
3. Reloj, épocas, vencimiento y `puedeEjecutar()`.
4. Proveedor de claves y cifrado autenticado.
5. Almacenamiento en memoria y contrato común.
6. SQLite, migración, persistencia y purga.
7. API de turnos y simulador con un guion demostrable.
8. Verificaciones en Windows, conservando Ubuntu.
9. Modelo de amenazas, documentación del simulador y ADR si cambia una decisión de arquitectura.

Cada commit debe dejar `pnpm verify` ejecutable. Comprueba que las dependencias nuevas son compatibles con Node 24 y quedan fijadas con el lockfile. Conserva las verificaciones del PR‑1. Registra cualquier desviación de alcance que afecte al plan antes de implementarla.

## 5. Pruebas de aceptación

| Escenario | Resultado esperado |
| --- | --- |
| Tres fragmentos, corrección, borrado y «¿qué entendiste?» | Solo se leen los fragmentos vigentes, con el límite de 600 caracteres. |
| Silencio, cancelación y reanudación | Se retoma el borrador. El descarte exige una confirmación específica. |
| Confirmación repetida, texto con una orden citada y modificación tras la pregunta | Solo una confirmación válida genera un trabajo. Un cambio exige otra confirmación. |
| Cambio de época por reinicio, suspensión o desconexión simulada | Cero envíos al reconectar. Tras la lectura y confirmación nueva, un solo envío. Comprueba el salto de reloj de 31 segundos. |
| Reutilización de un ID de solicitud, entradas tardías y solicitudes concurrentes | No se duplica el trabajo ni se ejecutan entradas vencidas. Las pruebas de propiedades comprueban como máximo un trabajo por borrador, versión e intento. |
| Almacenamiento y auditoría | El borrador se recupera al reabrir SQLite, se purga tras 72 horas de inactividad y el texto canario no aparece en los registros ni al buscarlo en los archivos que SQLite haya escrito. |

Ejecuta `pnpm verify`, `pnpm test:coverage` y `pnpm secrets:scan`. El escenario `pnpm jarvis simulate --script test/e2e/escenarios/borrador-basico.txt` debe reproducir `borrador-basico.esperado.txt`. Cubre al menos el 90 % de `core` y deja registradas las pruebas que solo pueden verificarse al abrir el PR o en una laptop Windows. Los ensayos del núcleo se ejecutan sin red.

## 6. Entrega

Deja la rama local lista para revisión con los commits, los comandos ejecutados, sus resultados y el paso exacto para reproducir la demo. La revisión humana precede a la publicación e integración. Termina en PR‑2.
