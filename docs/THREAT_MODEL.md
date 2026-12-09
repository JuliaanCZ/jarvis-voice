# Modelo de amenazas (v0)

Copia de la tabla del plan §8.3 con el estado a la fecha de PR-2. Las referencias `§`, `[H-n]` y `D-n`
son de [PLAN.md](PLAN.md). Se actualiza cuando un PR cambia un límite de confianza.

| ID  | Amenaza                                                              | Componente             | Mitigación                                                                                                                                                                                              | Control verificable                      | Estado                      |
| --- | -------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------- |
| T1  | Alguien cerca del Echo dicta o confirma (suplantación)               | Voz                    | La voz solo autoriza llamadas a la IA y crear eventos en el calendario dedicado; lo sensible va al teléfono. `personId` opcional (D-6), topes diarios y auditoría                                       | SEC-CONF-*, SEC-USE-03                   | parcial en PR-2             |
| T2  | Un audio de TV o radio dice «listo, procesa»                         | Voz                    | Requiere sesión abierta, «¿algo más?» vigente y frase exacta calibrada                                                                                                                                  | SEC-CONF-02/06                           | parcial en PR-2             |
| T3  | Solicitudes de Alexa falsificadas o repetidas                        | gateway, Worker alexa  | Firma y tiempo de 150 s como máximo [H-5], ID de la skill, lista permitida de usuarios, caché de `requestId`                                                                                            | SEC-ID-01..04                            | planificada                 |
| T4  | Puente comprometido                                                  | bridge                 | Mínimo, sin dependencias ni bindings; la laptop verifica la firma de Alexa de extremo a extremo; cuenta con 2FA; despliegue solo desde la laptop. _Riesgo aceptado:_ ve las transcripciones en tránsito | SEC-BR-01/02                             | planificada                 |
| T5  | Ataques desde internet al endpoint de Funnel                         | gateway                | Solo `POST /alexa`, 64 KB como máximo, HMAC verificado antes de analizar, límite de tasa; la bandeja no está publicada                                                                                  | SEC-RA-01/04                             | planificada                 |
| T6  | Robo del teléfono                                                    | Bandeja                | Passkey ligada al bloqueo de pantalla; revocar el dispositivo en Tailscale; sesiones de 12 h                                                                                                            | SEC-RA-02, runbook                       | planificada                 |
| T7  | Robo de la laptop                                                    | Datos y secretos       | Cifrado de disco, campos cifrados con clave DPAPI, revocación de tokens (§8.5)                                                                                                                          | `doctor`, runbook                        | parcial en PR-2             |
| T8  | Inyección de instrucciones o salida maliciosa del modelo             | Núcleo y runner        | §6.6 y runner aislado (§6.5)                                                                                                                                                                            | SEC-LLM-01..04, SEC-ISO-01               | planificada                 |
| T9  | Cadena de suministro (npm o los CLI)                                 | Todo                   | Lockfile, versiones exactas, OSV-Scanner, Dependabot, acciones fijadas por SHA, mínimas dependencias en el puente                                                                                       | CI                                       | implementada en PR-1        |
| T10 | Secretos o IDs reales filtrados en el repo o en los registros        | Repo y registros       | gitleaks con reglas propias (`amzn1.ask.skill`, `*.ts.net`, `workers.dev`), prueba canario en los registros, configuración sin secretos                                                                 | SEC-SEC-01, SEC-LOG-01                   | implementada en PR-1 y PR-2 |
| T11 | Manipulación, reutilización o CSRF de aprobaciones                   | Bandeja                | Hash, un solo uso atómico, TTL, reto ligado al contenido, comprobación de `Origin`, cookies `SameSite=Strict`                                                                                           | SEC-APR-01..05                           | planificada                 |
| T12 | Ejecución duplicada o carreras                                       | Outbox                 | Claves únicas con intento, IDs deterministas, `jv_dedupe`, _fencing_ de leases, reconciliación                                                                                                          | SEC-RET-01..07, SEC-CONF-01/08           | parcial en PR-2             |
| T13 | Escalada de consumo o facturación                                    | IA                     | §6.4                                                                                                                                                                                                    | SEC-USE-01..05                           | planificada                 |
| T14 | Fuga entre instalaciones                                             | Todo                   | Cuentas, proyectos, skill, tailnet y claves propios; `installation_id` en cada clave                                                                                                                    | SEC-TEN-01                               | parcial en PR-2             |
| T15 | Agotar las cuotas gratuitas (denegación de servicio)                 | Puente y nube          | Rechazo barato antes de reenviar; límite de tasa; un exceso falla sin costo [H-27]                                                                                                                      | Prueba de carga ligera                   | planificada                 |
| T16 | Errores de fecha o zona                                              | Núcleo                 | Resolutor determinista, preguntas ante ambigüedad, lectura exacta, pruebas con zonas que cambian de horario                                                                                             | Tabla de más de 120 casos                | planificada                 |
| T17 | Exposición del repo de resultados                                    | GitHub                 | Se verifica `private` antes de escribir; token de un solo repo                                                                                                                                          | SEC-GH-01                                | planificada                 |
| T18 | Abuso del cambio de cuenta o del proveedor                           | IA                     | Cambio explícito y confirmado; sin cambio automático                                                                                                                                                    | SEC-USE-02/05                            | planificada                 |
| T19 | Ejecución de una orden antigua tras una desconexión o una suspensión | Worker, outbox, runner | Épocas de ejecución (también del runner remoto), confirmación nueva antes de enviar a la IA, cola de 15 min, solicitudes tardías sin efecto, puente sin reintentos                                      | SEC-RET-04/05/08, SEC-CONF-07, SEC-BR-03 | parcial en PR-2             |
| T20 | Habilitar una vía de suscripción no verificada                       | IA                     | Puerta de verificación firmada (§6.1.1)                                                                                                                                                                 | SEC-USE-06                               | planificada                 |

PR-1 también rechaza cualquier `enabled: true` de una vía de IA. Es una parte de T20; la puerta de
verificación completa llega con PR-8.

## T9 · Cadena de suministro (implementada en PR-1)

- Dependencias limitadas a las del encargo, con versiones exactas y `pnpm-lock.yaml` versionado.
- Ninguna dependencia ejecuta scripts de instalación propios (`ignoredBuiltDependencies`).
- Gitleaks y OSV-Scanner fijados en `tools.lock.json`; se verifica el SHA-256 del paquete y del
  ejecutable. Las sumas de los paquetes vienen del archivo oficial de cada release.
- Acciones del CI fijadas por SHA, permisos de solo lectura y sin secretos.
- Dependabot semanal y OSV-Scanner sobre el lockfile en el CI.

Pendiente: el CI no se ha ejecutado todavía, porque el repositorio no está publicado. No se verifica
la procedencia (firmas o SLSA) de las releases: se confía en el archivo de sumas de GitHub.

## T10 · Secretos o IDs reales en el repositorio (implementada en PR-1)

- Gitleaks en `pre-commit` y en el CI, con reglas propias para IDs de skill, equipos de una tailnet
  y direcciones de Workers.
- La configuración real (`jarvis.config.yaml`, `calibration.json`) está ignorada por git.
- El validador rechaza claves y valores con forma de secreto y nunca repite su contenido.

SEC-LOG-01 se comprueba desde PR-2 en la auditoría y en los archivos de SQLite (ver más abajo).
Los hooks locales se pueden saltar; el control del servidor (CI y ruleset) empieza al publicar.

## PR-2 · Confirmaciones, épocas y almacenamiento (parcial)

Implementado, sin Alexa, red ni cuentas. Cada control tiene su prueba automática.

| Control                   | Qué hace                                                                                                                                                                          | Pruebas                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Frases exactas            | Una orden solo vale si ocupa el turno completo; «sí», «no» y «listo» nunca autorizan, aunque la configuración los incluya                                                         | SEC-CONF-02, SEC-CONF-06                            |
| Pregunta vigente          | «listo, procesa» exige «¿hay algo más?» de la misma versión, sesión y época, de menos de 5 min                                                                                    | SEC-CONF-01, SEC-CONF-03                            |
| Entradas tardías          | Una entrada que cambia algo y tiene más de 6 s no hace nada                                                                                                                       | SEC-CONF-07                                         |
| Intentos                  | «reintenta» solo desde un estado de fallo y suma un intento una sola vez                                                                                                          | SEC-CONF-08                                         |
| Sin duplicados            | Clave única por instalación, borrador, versión, proveedor, perfil e intento; `requestId` repetido sin efecto; como máximo un envío por clave                                      | SEC-CONF-01, propiedades de `turn.property.test.ts` |
| Épocas                    | Arranque, salto de reloj de más de 30 s y dos fallos de red en 60 s abren una época; lo que estaba en cola pasa a `requiere_confirmacion` y lo que se ejecutaba, a `interrumpido` | SEC-RET-04, SEC-RET-05, SEC-RET-08                  |
| Un solo punto de decisión | `puedeEjecutar()` se evalúa en la misma transacción que marca el trabajo `ejecutando` y consume la autorización                                                                   | SEC-RET-04                                          |
| Leases                    | Un resultado con un lease vencido o de otra época se descarta                                                                                                                     | SEC-RET-03, SEC-RET-06                              |
| Cifrado de campos         | AES-256-GCM, nonce nuevo por operación y AAD con instalación, tabla, columna e ID                                                                                                 | `cipher.test.ts`, `sqlite.test.ts`                  |
| Registros                 | La auditoría solo tiene metadatos: no hay campo donde quepa texto dictado, y el canario no aparece en ella ni en los archivos de SQLite                                           | SEC-LOG-01                                          |
| Aislamiento               | Toda consulta filtra por `installation_id`; otra instalación o una clave distinta no abre la base                                                                                 | SEC-TEN-01 (parcial)                                |
| Sin red                   | Ningún paquete importa módulos de red                                                                                                                                             | `test/no-network.test.ts`                           |

### Límites de confianza nuevos

- **Clave maestra.** Vive en el Administrador de credenciales de Windows y se pide con
  `@napi-rs/keyring`. Antes de usarla se comprueba con `cmdkey` que la credencial figura de verdad
  en ese almacén y no en uno simulado de la librería. Sin clave, el almacenamiento persistente no se
  abre ni crea el archivo.
- **Archivo SQLite.** Contiene el contenido dictado cifrado y metadatos en claro: identificadores
  aleatorios, estados y horas. `secure_delete` está activo, así que la purga sobrescribe el texto
  cifrado.
- **Huellas.** El `userId`, el `requestId`, la sesión y el contenido se guardan como HMAC con una
  subclave propia; sin la clave no se pueden adivinar probando candidatos.
- **`JARVIS_SIN_ALMACEN_DEL_SISTEMA=1`** desactiva el almacén real. Solo puede negar el acceso, nunca
  sustituirlo, y las pruebas automáticas lo activan.

### Riesgos aceptados y pendientes

- La credencial es genérica, con persistencia `Enterprise`, y la librería no deja cambiarlo desde Node.
  En una cuenta de dominio con perfiles móviles podría sincronizarse.
- El Administrador de credenciales no aísla programas: cualquier proceso del mismo usuario de Windows
  puede leerla. Proteger el equipo y la cuenta sigue siendo responsabilidad de la persona (T7).
- Dos `keys init` simultáneos: el almacén no permite «escribir solo si no existe», así que la creación
  va bajo un bloqueo entre procesos (archivo con `wx` en `%TEMP%`, que es de cada usuario). No hay
  recuperación automática del bloqueo: decidir que está abandonado y retirarlo no se puede hacer sin
  que dos procesos lleguen a la vez a la misma conclusión y uno borre el bloqueo recién creado por el
  otro. Si el archivo sigue ahí tras 10 s, `keys init` falla sin tocar el archivo ni la credencial, y
  la persona lo retira a mano tras cerrar todas las ejecuciones (ver
  [el simulador](setup/simulador.md)). El coste es una molestia ocasional si un cierre forzado dejó el
  archivo; a cambio, nunca entran dos ejecuciones. Si la limpieza tras un fallo no ve su propia
  clave, no borra nada. Queda sin cubrir un programa del mismo usuario que escriba la credencial sin
  usar `jarvis`, o que borre el bloqueo.
- Perder la clave deja los datos ilegibles. Es el borrado criptográfico de §8.5, y todavía no hay
  `jarvis keys rotate`.
- La hora del sistema se da por buena: quien pueda cambiarla puede alargar las vigencias.
- El ejecutor es de prueba: nada sale del proceso. La puerta de verificación de la IA (T20) llega con
  PR-8.
- Falta, en otros PRs: guardar en el calendario (SEC-CONF-04/05, SEC-RET-01/02/07, PR-3), la
  calibración de frases y la verificación de Alexa (PR-4), el puente (SEC-BR-03, PR-13) y el runner
  remoto de la nube (SEC-RET-08 con 45 s sin latido, PR-16).
- Solo se probó contra el almacén real de Windows a mano (ver [el simulador](setup/simulador.md)).
