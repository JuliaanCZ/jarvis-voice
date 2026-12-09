# Modelo de amenazas (v0)

Copia de la tabla del plan §8.3 con el estado a la fecha de PR-1. Las referencias `§`, `[H-n]` y `D-n`
son de [PLAN.md](PLAN.md). Se actualiza cuando un PR cambia un límite de confianza.

| ID  | Amenaza                                                              | Componente             | Mitigación                                                                                                                                                                                              | Control verificable                      | Estado               |
| --- | -------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------- |
| T1  | Alguien cerca del Echo dicta o confirma (suplantación)               | Voz                    | La voz solo autoriza llamadas a la IA y crear eventos en el calendario dedicado; lo sensible va al teléfono. `personId` opcional (D-6), topes diarios y auditoría                                       | SEC-CONF-*, SEC-USE-03                   | planificada          |
| T2  | Un audio de TV o radio dice «listo, procesa»                         | Voz                    | Requiere sesión abierta, «¿algo más?» vigente y frase exacta calibrada                                                                                                                                  | SEC-CONF-02/06                           | planificada          |
| T3  | Solicitudes de Alexa falsificadas o repetidas                        | gateway, Worker alexa  | Firma y tiempo de 150 s como máximo [H-5], ID de la skill, lista permitida de usuarios, caché de `requestId`                                                                                            | SEC-ID-01..04                            | planificada          |
| T4  | Puente comprometido                                                  | bridge                 | Mínimo, sin dependencias ni bindings; la laptop verifica la firma de Alexa de extremo a extremo; cuenta con 2FA; despliegue solo desde la laptop. _Riesgo aceptado:_ ve las transcripciones en tránsito | SEC-BR-01/02                             | planificada          |
| T5  | Ataques desde internet al endpoint de Funnel                         | gateway                | Solo `POST /alexa`, 64 KB como máximo, HMAC verificado antes de analizar, límite de tasa; la bandeja no está publicada                                                                                  | SEC-RA-01/04                             | planificada          |
| T6  | Robo del teléfono                                                    | Bandeja                | Passkey ligada al bloqueo de pantalla; revocar el dispositivo en Tailscale; sesiones de 12 h                                                                                                            | SEC-RA-02, runbook                       | planificada          |
| T7  | Robo de la laptop                                                    | Datos y secretos       | Cifrado de disco, campos cifrados con clave DPAPI, revocación de tokens (§8.5)                                                                                                                          | `doctor`, runbook                        | planificada          |
| T8  | Inyección de instrucciones o salida maliciosa del modelo             | Núcleo y runner        | §6.6 y runner aislado (§6.5)                                                                                                                                                                            | SEC-LLM-01..04, SEC-ISO-01               | planificada          |
| T9  | Cadena de suministro (npm o los CLI)                                 | Todo                   | Lockfile, versiones exactas, OSV-Scanner, Dependabot, acciones fijadas por SHA, mínimas dependencias en el puente                                                                                       | CI                                       | implementada en PR-1 |
| T10 | Secretos o IDs reales filtrados en el repo o en los registros        | Repo y registros       | gitleaks con reglas propias (`amzn1.ask.skill`, `*.ts.net`, `workers.dev`), prueba canario en los registros, configuración sin secretos                                                                 | SEC-SEC-01, SEC-LOG-01                   | implementada en PR-1 |
| T11 | Manipulación, reutilización o CSRF de aprobaciones                   | Bandeja                | Hash, un solo uso atómico, TTL, reto ligado al contenido, comprobación de `Origin`, cookies `SameSite=Strict`                                                                                           | SEC-APR-01..05                           | planificada          |
| T12 | Ejecución duplicada o carreras                                       | Outbox                 | Claves únicas con intento, IDs deterministas, `jv_dedupe`, _fencing_ de leases, reconciliación                                                                                                          | SEC-RET-01..07, SEC-CONF-01/08           | planificada          |
| T13 | Escalada de consumo o facturación                                    | IA                     | §6.4                                                                                                                                                                                                    | SEC-USE-01..05                           | planificada          |
| T14 | Fuga entre instalaciones                                             | Todo                   | Cuentas, proyectos, skill, tailnet y claves propios; `installation_id` en cada clave                                                                                                                    | SEC-TEN-01                               | planificada          |
| T15 | Agotar las cuotas gratuitas (denegación de servicio)                 | Puente y nube          | Rechazo barato antes de reenviar; límite de tasa; un exceso falla sin costo [H-27]                                                                                                                      | Prueba de carga ligera                   | planificada          |
| T16 | Errores de fecha o zona                                              | Núcleo                 | Resolutor determinista, preguntas ante ambigüedad, lectura exacta, pruebas con zonas que cambian de horario                                                                                             | Tabla de más de 120 casos                | planificada          |
| T17 | Exposición del repo de resultados                                    | GitHub                 | Se verifica `private` antes de escribir; token de un solo repo                                                                                                                                          | SEC-GH-01                                | planificada          |
| T18 | Abuso del cambio de cuenta o del proveedor                           | IA                     | Cambio explícito y confirmado; sin cambio automático                                                                                                                                                    | SEC-USE-02/05                            | planificada          |
| T19 | Ejecución de una orden antigua tras una desconexión o una suspensión | Worker, outbox, runner | Épocas de ejecución (también del runner remoto), confirmación nueva antes de enviar a la IA, cola de 15 min, solicitudes tardías sin efecto, puente sin reintentos                                      | SEC-RET-04/05/08, SEC-CONF-07, SEC-BR-03 | planificada          |
| T20 | Habilitar una vía de suscripción no verificada                       | IA                     | Puerta de verificación firmada (§6.1.1)                                                                                                                                                                 | SEC-USE-06                               | planificada          |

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

Pendiente: la prueba canario de los registros (SEC-LOG-01) llega cuando existan registros (PR-2).
Los hooks locales se pueden saltar; el control del servidor (CI y ruleset) empieza al publicar.
