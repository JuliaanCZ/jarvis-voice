# ADR-0008 · Decisiones de PR-5

**Estado:** aceptado, con puntos **pendientes de confirmar contra Google real** (ver el final)

## Contexto

El [encargo de PR-5](../encargos/PR-5.md) conecta el calendario real. Las pruebas automáticas usan un
Google **simulado** (`packages/calendar-google/test/fake-google.ts`). La prueba física posterior
confirmó el modo Personal, el guardado de los tres tipos de evento desde el Echo, la disponibilidad y
los recordatorios de la entrega, y la revocación y reautorización del calendario vinculado. El
[resultado de la prueba real](../setup/google-calendar.md#resultado-de-la-prueba-real-del-pr-5) distingue
lo observado de lo que se comprobó en la suite simulada.

## Decisiones

1. **Un solo permiso: `calendar.app.created`.** La URL de autorización lleva exactamente ese ámbito, sin
   `include_granted_scopes`. Si Google concede otro (o ninguno), no se guarda el acceso y se revoca lo
   concedido. Con ese ámbito `calendars.insert/get`, `calendarList.get` y `events.*` funcionan;
   **`calendarList.list` no** [documentado]. Consecuencia: Jarvis no puede buscar un calendario por
   nombre. El único calendario que usa es el que creó, identificado por su ID.
2. **Creación con diario previo.** Antes de crear el calendario se anota (cifrado) un diario con un
   marcador aleatorio, que también se escribe en la descripción del calendario (`[jv:<32 hex>]`). Un
   resultado incierto (red, plazo, 5xx, límite de uso) deja el diario abierto y **bloquea** nuevas
   creaciones y el propio navegador hasta una resolución explícita: `--asociar <ID>` (solo si el
   calendario lleva el marcador del diario) o `--crear-nuevo`. Un rechazo definitivo (400/403 no de cuota)
   cierra el diario. Un cambio de cuenta o un calendario borrado detiene el login con
   `calendario_inaccesible` sin crear ni asociar nada.
3. **PKCE S256, `state` de un solo uso, callback en `127.0.0.1`.** Puerto dinámico, solo `GET /callback`
   con el `Host` esperado, 5 minutos de ventana, 5 intentos inválidos y se cierra. Solo escucha el
   código propio (la prueba de no-red lo restringe a `callback.ts`) y solo sale a `www.googleapis.com` y
   `oauth2.googleapis.com` por HTTPS, sin redirecciones (`transport.ts`).
4. **Estado cifrado.** `<base>.google` con AES-GCM y la clave local, ligado a la instalación, y escritura
   atómica con bloqueo `wx`: dos `login` a la vez crean un calendario. Contiene el token de
   actualización, el cliente con el que se concedió, el calendario y el diario. Un archivo alterado o de
   otra clave no se abre. Un token concedido con un cliente distinto del del archivo no se usa.
5. **Destino = ID del calendario.** Las propuestas guardan el ID como destino (el nombre solo se dice en
   voz). El adaptador atiende una lista cerrada de IDs: `primary` u otro ID se rechazan sin enviar nada.
   El Outbox recibe `serves(destino)`: lo que no atiende (otro calendario o la integración detenida) no
   se escribe, consulta ni cambia de estado. El turno no abre capturas ni guarda con la integración
   detenida, y no vuelve a ofrecer lo aprobado para otro destino.
6. **Escribir exige autorización vigente en el último instante.** `insert` recibe `beforeSend`, que el
   adaptador llama **después** de renovar el token y justo antes de enviar (y otra vez tras un 401). Es
   la misma comprobación de época y vigencia de PR-3 (ADR-0006 §3). Si falla, no sale nada y la acción
   pasa a `requiere_aprobacion` (`cambio_de_epoca`, `vencida`…), misma propuesta y mismo ID.
7. **Plazo de 2,5 s por turno** (consulta de duplicados + escritura), con `AbortSignal`. Pasado, nada
   nuevo empieza y la escritura en vuelo queda `incierta` (`tiempo_agotado`), con reintento tras una
   espera y reconciliación con el mismo ID. La respuesta nunca dice «Guardada» si la acción no está
   `hecha`. Cada solicitud HTTP tiene además 10 s.
8. **Errores del puerto.** `CalendarAuthError` → `requiere_aprobacion` (`google_requiere_autorizacion`),
   `CalendarRejectedError` → `fallida` (`rechazada_<motivo>`) sin repetir, `CalendarUncertainError`/red/
   plazo → `incierta`. 409 → conflicto (se mira el evento: mismo `jv_hash` es «hecha»). Cancelado nunca
   se recrea.
9. **`invalid_grant`, dos 401 seguidos o un 404 del calendario detienen la integración** y lo dejan
   anotado; no se reintenta a ciegas. `doctor` y `status` lo muestran sin red.
10. **Revocación en dos tiempos.** `revoke` deshabilita el acceso en local antes de hablar con Google; si
    no hay red, el token queda como `pendingRevocation` y repetir el comando lo reintenta. Calendario y
    eventos se conservan. `revoke` corre en otro proceso, así que un gateway ya iniciado no puede fiarse
    de lo que cargó al arrancar: el archivo de estado manda y se relee en cada comprobación de
    disponibilidad, antes y después de conseguir un token y en el último instante de una escritura. Un
    estado que no se puede leer cuenta como detenido (ante la duda, no se escribe).
11. **Archivo de cliente fuera de Git** (`data/google-client.json` por omisión). Solo tipo `installed`;
    `token_uri` debe ser el de Google. Reglas de gitleaks para `GOCSPX-…`, el ID de cliente y los tokens
    `1//0…`.

## Comportamiento documentado de Google en que se apoya

| Punto                                                                               | Fuente                                      | Cómo lo trata el código                              |
| ----------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------- |
| `calendar.app.created` no permite `calendarList.list`                               | Referencia de ámbitos de Calendar           | Nunca se llama; asociación solo por ID + marcador    |
| Audiencia «Personal» sin caducidad de 7 días; Testing sí                            | Ayuda de la consola («Manage App Audience») | `audience`; `doctor` avisa un día antes en `testing` |
| `events.insert` con un ID ya usado responde 409, también si el evento fue cancelado | Referencia de `events.insert`               | Se consulta el evento y se decide por `jv_hash`      |
| Un evento borrado se devuelve con `status: cancelled` en `events.get`               | Referencia de eventos                       | `cancelada_por_usuario`; no se recrea. **Confirmar** |
| `invalid_grant` exige autorizar de nuevo                                            | OAuth de apps nativas                       | Se detiene la integración                            |
| `403 rateLimitExceeded/userRateLimitExceeded` son reintentables                     | Guía de errores de Calendar                 | Resultado incierto, no rechazo                       |
| `calendarUsageLimitsExceeded` es una cuota no reintentable al momento               | Guía de errores de Calendar                 | `fallida` `rechazada_cuota`                          |

## Pendiente de confirmar contra Google real

Se confirma en la prueba manual (ver la [guía](../setup/google-calendar.md#7-qué-anotar-de-la-prueba)):

- La vigencia de la autorización a lo largo del tiempo. El modo Personal sí estuvo disponible.
- Que `events.get` de un evento borrado devuelva `cancelled` con este ámbito, y no 404 ni 410.
- Que un 403 `insufficientPermissions` aparezca al intentar `calendarList.list` (no se hace en el
  código; solo se documenta el límite).
- El tiempo real de `events.insert` y de la renovación del token frente al plazo de 2,5 s.
- La reconciliación de una escritura interrumpida en pleno envío a Google. Ese caso se prueba con
  transporte simulado.

Hasta entonces, cualquier diferencia observada se anota aquí y se corrige con una prueba nueva.
