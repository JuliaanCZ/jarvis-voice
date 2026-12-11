# Modelo de amenazas (v0)

Copia de la tabla del plan §8.3 con el estado a la fecha de PR-2. Las referencias `§`, `[H-n]` y `D-n`
son de [PLAN.md](PLAN.md). Se actualiza cuando un PR cambia un límite de confianza.

| ID  | Amenaza                                                              | Componente             | Mitigación                                                                                                                                                                                              | Control verificable                      | Estado                      |
| --- | -------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------- |
| T1  | Alguien cerca del Echo dicta o confirma (suplantación)               | Voz                    | La voz solo autoriza llamadas a la IA y crear eventos en el calendario dedicado; lo sensible va al teléfono. `personId` opcional (D-6), topes diarios y auditoría                                       | SEC-CONF-*, SEC-USE-03                   | parcial en PR-2             |
| T2  | Un audio de TV o radio dice «listo, procesa»                         | Voz                    | Requiere sesión abierta, «¿algo más?» vigente y frase exacta calibrada                                                                                                                                  | SEC-CONF-02/06                           | parcial en PR-2             |
| T3  | Solicitudes de Alexa falsificadas o repetidas                        | gateway, Worker alexa  | Firma y tiempo de 150 s como máximo [H-5], ID de la skill, lista permitida de usuarios, caché de `requestId`                                                                                            | SEC-ID-01..04                            | parcial en PR-4             |
| T4  | Puente comprometido                                                  | bridge                 | Mínimo, sin dependencias ni bindings; la laptop verifica la firma de Alexa de extremo a extremo; cuenta con 2FA; despliegue solo desde la laptop. _Riesgo aceptado:_ ve las transcripciones en tránsito | SEC-BR-01/02                             | planificada                 |
| T5  | Ataques desde internet al endpoint de Funnel                         | gateway                | Solo `POST /alexa`, 64 KB como máximo, HMAC verificado antes de analizar, límite de tasa; la bandeja no está publicada                                                                                  | SEC-RA-01/04                             | planificada                 |
| T6  | Robo del teléfono                                                    | Bandeja                | Passkey ligada al bloqueo de pantalla; revocar el dispositivo en Tailscale; sesiones de 12 h                                                                                                            | SEC-RA-02, runbook                       | planificada                 |
| T7  | Robo de la laptop                                                    | Datos y secretos       | Cifrado de disco, campos cifrados con clave DPAPI, revocación de tokens (§8.5)                                                                                                                          | `doctor`, runbook                        | parcial en PR-2             |
| T8  | Inyección de instrucciones o salida maliciosa del modelo             | Núcleo y runner        | §6.6 y runner aislado (§6.5)                                                                                                                                                                            | SEC-LLM-01..04, SEC-ISO-01               | planificada                 |
| T9  | Cadena de suministro (npm o los CLI)                                 | Todo                   | Lockfile, versiones exactas, OSV-Scanner, Dependabot, acciones fijadas por SHA, mínimas dependencias en el puente                                                                                       | CI                                       | implementada en PR-1        |
| T10 | Secretos o IDs reales filtrados en el repo o en los registros        | Repo y registros       | gitleaks con reglas propias (`amzn1.ask.skill`, `*.ts.net`, `workers.dev`), prueba canario en los registros, configuración sin secretos                                                                 | SEC-SEC-01, SEC-LOG-01                   | implementada en PR-1 y PR-2 |
| T11 | Manipulación, reutilización o CSRF de aprobaciones                   | Bandeja                | Hash, un solo uso atómico, TTL, reto ligado al contenido, comprobación de `Origin`, cookies `SameSite=Strict`                                                                                           | SEC-APR-01..05                           | planificada                 |
| T12 | Ejecución duplicada o carreras                                       | Outbox                 | Claves únicas con intento, IDs deterministas, `jv_dedupe`, _fencing_ de leases, reconciliación                                                                                                          | SEC-RET-01..07, SEC-CONF-01/08           | parcial en PR-2 y PR-6      |
| T13 | Escalada de consumo o facturación                                    | IA                     | §6.4                                                                                                                                                                                                    | SEC-USE-01..05                           | planificada                 |
| T14 | Fuga entre instalaciones                                             | Todo                   | Cuentas, proyectos, skill, tailnet y claves propios; `installation_id` en cada clave                                                                                                                    | SEC-TEN-01                               | parcial en PR-2             |
| T15 | Agotar las cuotas gratuitas (denegación de servicio)                 | Puente y nube          | Rechazo barato antes de reenviar; límite de tasa; un exceso falla sin costo [H-27]                                                                                                                      | Prueba de carga ligera                   | planificada                 |
| T16 | Errores de fecha o zona                                              | Núcleo                 | Resolutor determinista, preguntas ante ambigüedad, lectura exacta, pruebas con zonas que cambian de horario                                                                                             | Tabla de más de 120 casos                | planificada                 |
| T17 | Exposición del repo de resultados                                    | GitHub                 | Se verifica `private` antes de escribir; token de un solo repo                                                                                                                                          | SEC-GH-01                                | planificada                 |
| T18 | Abuso del cambio de cuenta o del proveedor                           | IA                     | Cambio explícito y confirmado; sin cambio automático                                                                                                                                                    | SEC-USE-02/05                            | planificada                 |
| T19 | Ejecución de una orden antigua tras una desconexión o una suspensión | Worker, outbox, runner | Épocas de ejecución (también del runner remoto), confirmación nueva antes de enviar a la IA, cola de 15 min, solicitudes tardías sin efecto, puente sin reintentos                                      | SEC-RET-04/05/08, SEC-CONF-07, SEC-BR-03 | parcial en PR-2 y PR-6      |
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
- Falta, en otros PRs: la calibración de frases y la verificación de Alexa (PR-4), el puente
  (SEC-BR-03, PR-13) y el runner remoto de la nube (SEC-RET-08 con 45 s sin latido, PR-16). Guardar
  en el calendario llegó en PR-3 (sección siguiente).
- Solo se probó contra el almacén real de Windows a mano (ver [el simulador](setup/simulador.md)).

## PR-3 · Captura guiada, calendario simulado y cola de acciones (parcial)

Implementado con datos ficticios, sin Alexa, red ni cuentas. El calendario es simulado; Google llega con
PR-5. Cada control tiene su prueba automática.

| Control                   | Qué hace                                                                                                                                                                                                       | Pruebas                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Lectura exacta            | «Sí, guárdalo» solo vale para la lista que Jarvis leyó: misma versión, sesión y época, de menos de 5 min. Sin lectura, vencida, de otra sesión o época, o con el contenido cambiado, no guarda y vuelve a leer | SEC-CONF-04, SEC-CONF-05 (`capture-turn.test.ts`, `confirm.test.ts`) |
| Una sola confirmación     | La lectura se consume en la transacción que crea la propuesta, la aprobación y la acción; repetirla, aun a la vez, deja una propuesta, una aprobación y un evento                                              | `capture-turn.test.ts`, `outbox.test.ts`                             |
| Entrada tardía            | «Sí, guárdalo» con más de 6 s no hace nada                                                                                                                                                                     | SEC-CONF-07                                                          |
| Sin IA                    | La captura no usa ningún puerto de IA: el espía del ejecutor registra 0 llamadas                                                                                                                               | `capture-turn.test.ts`, guion `entrega-ambigua`                      |
| Fechas deterministas      | Luxon con la zona de la instalación; la expresión original se conserva, no se deduce una hora ausente y toda ambigüedad (día, franja, hora inexistente o repetida) la resuelve la persona                      | `time.table.test.ts` (más de 120 casos)                              |
| ID de evento determinista | `jv` + base32hex de un HMAC de la propuesta con la clave de la instalación: sin la clave no se puede calcular ni adivinar el de otra propuesta                                                                 | `outbox.test.ts` (vectores de RFC 4648)                              |
| Aprobación de un solo uso | `puedeEjecutar()` exige misma época, vigencia y que no se haya consumido, y se evalúa en la transacción que marca la acción `en_vuelo`                                                                         | SEC-RET-04                                                           |
| Reintentos acotados       | Hasta 3, con espera exponencial, solo con la misma aprobación vigente y en la misma época, y siempre miran antes el calendario                                                                                 | SEC-RET-01                                                           |
| Reconciliación            | Tras una época nueva o un resultado desconocido se consulta el calendario sin escribir: hecha, cancelada por la persona, de otro contenido o inexistente (pide otra aprobación)                                | SEC-RET-01, SEC-RET-02, SEC-RET-04                                   |
| Evento borrado            | Un evento `cancelled` nunca se recrea; la reaprobación reutiliza la misma propuesta, la misma acción y el mismo ID                                                                                             | SEC-RET-07                                                           |
| Duplicados semánticos     | `jv_dedupe` se busca antes de leer, en lo que Jarvis ya propuso y en el calendario                                                                                                                             | SEC-RET-07                                                           |
| Cifrado y registros       | Títulos, expresiones de fecha y la carga de la propuesta solo existen cifrados; la auditoría guarda propuesta y código, nunca texto                                                                            | SEC-LOG-01 (`sqlite.test.ts`, `capture-turn.test.ts`)                |
| Migraciones               | `0002` y `0003` no tocan tablas anteriores; una base del PR-2 conserva sus borradores                                                                                                                          | `sqlite.test.ts`                                                     |

### Límites de confianza nuevos

- **Calendario.** El núcleo solo conoce `CalendarPort`; lo que devuelva el calendario se trata como
  dato no confiable: un evento solo se da por hecho si su `jv_hash` coincide con el de la propuesta.
- **Calendario simulado en disco.** Con `--db` se guarda en `<base>.calendario`, cifrado con AES-256-GCM
  y la misma clave maestra, ligado a la instalación. Un archivo alterado o de otra clave no se abre.
- **Fallos inyectables.** `after_insert`, `timeout` y `network_down` solo existen en `calendar-fake` y se
  activan desde el simulador o desde las pruebas; ninguna configuración puede activarlos.

### Riesgos aceptados y pendientes

- El calendario simulado en disco no tiene bloqueo entre procesos: dos escritores a la vez pueden
  pisarse. Es una herramienta de demostración.
- La salida de `jarvis calendar list` y del simulador muestra los títulos en la terminal, que es su
  función; no se guardan en la auditoría ni en los registros.
- Una acción que sale de la cola por `reintentos_agotados` queda `incierta` hasta que el calendario
  responda a la reconciliación; mientras tanto no se ejecuta nada.
- Falta, en otros PRs: Google Calendar real y su verificación contra el servicio (PR-5), eliminar y
  editar eventos con `etag` aprobado (PR-10), varias tareas con IA (PR-11) y las épocas del puente y
  del runner (PR-13 y PR-16).
- El CI en Ubuntu y Windows se comprueba al abrir el PR; hasta entonces solo se probó en local.

## PR-5 · Google Calendar (con Google simulado)

El código se probó **solo contra un Google simulado**; nada se observó contra Google real (ver
[ADR-0008](adr/0008-decisiones-pr5.md) y la lista de confirmaciones pendientes).

| Control                 | Qué hace                                                                                                                                                | Pruebas                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Permiso mínimo          | La URL pide solo `calendar.app.created`; otro ámbito concedido no se guarda y se revoca                                                                 | `oauth.test.ts`                           |
| OAuth de escritorio     | PKCE S256, `state` de un solo uso con ventana, callback solo en `127.0.0.1`, puerto dinámico, 5 intentos inválidos                                      | `oauth.test.ts`, `no-network.test.ts`     |
| Solo Google, solo HTTPS | El transporte rechaza otros hosts, `http`, puertos y redirecciones; es el único archivo con `fetch`                                                     | `edges.test.ts`, `no-network.test.ts`     |
| Token cifrado           | El token de actualización y el ID del calendario viven en `<base>.google` con AES-GCM; ni el archivo ni los registros contienen credenciales o canarios | `setup.test.ts`, `google.test.ts`         |
| Un solo calendario      | El adaptador atiende una lista cerrada de IDs: no `primary`, no IDs de la voz; `calendar list` y el gateway usan solo el vinculado                      | `adapter.test.ts`, `google.test.ts`       |
| Creación sin duplicar   | Bloqueo de archivo y diario previo con marcador: un resultado incierto exige `--asociar`/`--crear-nuevo`; otra cuenta no crea ni asocia                 | `setup.test.ts`                           |
| Autorización al enviar  | `beforeSend` tras renovar el token: un cambio de época o una aprobación vencida durante una renovación lenta no escriben; misma propuesta y mismo ID    | `google-limits.test.ts`, `outbox.test.ts` |
| Plazo de 2,5 s          | La escritura que no responde queda `incierta`, se reconcilia con el mismo ID y la voz nunca dice «Guardada» sin confirmación                            | `google-limits.test.ts`                   |
| Integración detenida    | `invalid_grant`, dos 401 o un calendario perdido la paran; no se abre ni se guarda captura; lo aprobado para otro destino no se mueve                   | `setup.test.ts`, `google.test.ts`         |
| Revocación              | Local primero, luego Google; sin red queda pendiente; un gateway en marcha deja de enviar nada en cuanto se deshabilita; conserva calendario y eventos  | `google-revoke.test.ts`, `google.test.ts` |
| Secretos fuera de Git   | `.gitignore` para el archivo de cliente y reglas de gitleaks para `GOCSPX-`, ID de cliente y `1//0…`                                                    | `gitleaks-rules.test.ts`                  |

### Límites de confianza nuevos

- **Google es no confiable:** un evento solo se da por hecho si su `jv_hash` coincide; las respuestas
  ilegibles son resultados inciertos, nunca éxitos; los mensajes del servicio no entran en errores.
- **La URL de autorización** (con `state` y el desafío PKCE) se imprime en la terminal como alternativa si el
  navegador no se abre; vale una sola vez y expira a los 5 minutos.
- **El navegador del sistema** se abre con `rundll32`/`open`/`xdg-open` sin shell.

### Riesgos aceptados y pendientes

- Con el permiso mínimo no se puede recuperar un calendario cuya creación se perdió sin que la persona
  aporte su ID.
- En el modo Testing el acceso caduca a los 7 días y hay que volver a autorizar.
- El secreto de un cliente de escritorio no es confidencial para Google, pero se trata como credencial.
- Comportamiento real de Google sin observar: ver ADR-0008.
- Faltan, en otros PRs: editar y eliminar eventos con `etag` aprobado (PR-10), la IA (PR-8 en adelante) y el modo nube.

## PR-6 · Selección de proveedor y trabajos de IA simulada (parcial)

Implementado con una IA **simulada** (`testing.fakeAi`): sin red, sin cuentas y sin ninguna vía real. Sigue
sin poder habilitarse ninguna vía de IA real (se rechaza hasta el PR-8). Cada control tiene su prueba
automática; la decisión de cómo se distingue una mención de una elección está en el ADR-0009.

| Control                          | Qué hace                                                                                                                                                                                                 | Prueba                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Elección explícita               | Un borrador nace sin proveedor; «listo, procesa» sin elección pregunta entre las vías habilitadas (aunque sea una) y no envía. Sin ninguna habilitada: «Ninguna IA está habilitada»                      | `provider-selection.test.ts`, `turn.property.test.ts`           |
| Mención no es elección           | Solo un turno completo («con claude») o una frase que empieza o termina con «con/usando/usa/en» y el nombre elige; «Claudia», un nombre en medio del texto o dos proveedores no                          | `provider-selection.test.ts`                                    |
| Nunca se sustituye               | Una vía mencionada pero deshabilitada se pregunta; una vía que se deshabilita antes de ejecutar deja el pedido en `requiere_confirmacion` (`proveedor_deshabilitado`) y no pasa a otra                   | `provider-confirmation.test.ts`, `turn.property.test.ts` (T18)  |
| Confirmación ligada              | La pregunta «¿algo más?» lleva versión, sesión, época, vía y perfil; un cambio de elección la invalida y cancela el pedido que esperaba confirmación                                                     | `provider-confirmation.test.ts`, `job-validity.test.ts` (T19)   |
| Cola serial                      | Un trabajo activo por cola local, un envío por intento autorizado, `lease_token`; el resultado tardío o de un lease viejo se descarta                                                                    | `job-queue.test.ts`, `job-validity.test.ts` (T12)               |
| Alexa no espera a la IA          | El gateway lanza el envío y responde; «¿cómo va mi pedido?» solo lee el estado del pedido de quien pregunta, sin el texto dictado                                                                        | `gateway-ai.test.ts`, `job-queue.test.ts`                       |
| Confirmación nueva tras un corte | Reinicio, suspensión, dos fallos de red o 15 min en cola: 0 envíos hasta una lectura y una confirmación nuevas, luego 1 con el mismo trabajo y la misma clave; un envío que pudo salir exige «reintenta» | `job-validity.test.ts` (SEC-RET-05/06/08, SEC-CONF-01/03/07/08) |
| Sin contenido en registros       | El ejecutor simulado solo guarda quién, qué clave, qué intento y cuántos caracteres                                                                                                                      | `ai-fake/test/fake.test.ts`                                     |

### Riesgos aceptados y pendientes

- Un falso positivo en un dictado («haz un plan con gemini» cuando no se quería elegir) solo puede
  **elegir**: Jarvis lo dice en voz alta, vuelve a preguntar «¿algo más?» y envía únicamente tras otro
  «listo, procesa». Se corrige diciendo «con …» y nunca envía nada por sí solo.
- «Con claude y gemini» dicho como un turno completo se trata como un fragmento ambiguo y se pide aclaración.
- Los alias de transcripción («chat g p t», «codex») no están medidos con el Echo: se calibran cuando se
  habilite una vía real (PR-8).
- La IA simulada demuestra el motor, no el comportamiento de ningún proveedor real ni de su runner.
