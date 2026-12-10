# Guardar en Google Calendar desde el Echo

Esta guía lleva de cero a guardar una entrega, una prueba y un bloque de estudio en el calendario
secundario **«Jarvis Pruebas»** de tu cuenta de Google, dictándolos al Echo. Parte de la guía del
[Echo real](echo-real.md): el gateway, el emparejamiento y la calibración ya deben funcionar con el
calendario simulado.

La suite automática usa un Google **simulado**. La prueba con el Echo y una cuenta real se resume
en [Qué anotar de la prueba](#7-qué-anotar-de-la-prueba). Los nombres y el orden de los menús pueden
variar en la consola de Google.

Qué hace Jarvis y qué haces tú:

| Lo haces tú                                    | Lo hace el repositorio                                  |
| ---------------------------------------------- | ------------------------------------------------------- |
| Crear el proyecto y el cliente OAuth en Google | Pide **un solo permiso** (`calendar.app.created`)       |
| Guardar el archivo de cliente fuera de Git     | Lo valida, nunca lo copia, registra ni muestra          |
| Autorizar en tu navegador una vez              | Guarda el acceso **cifrado** y crea «Jarvis Pruebas»    |
| Hablarle al Echo y comprobar tu calendario     | Confirma por voz, no duplica y reconcilia tras un corte |

Con ese permiso Jarvis **solo ve los calendarios que él mismo creó**: nunca tu calendario principal ni
otros. Por eso tampoco puede listar tus calendarios (ver [ADR-0008](../adr/0008-decisiones-pr5.md)).

## 1. Crear el proyecto y el cliente OAuth

Todo en <https://console.cloud.google.com/> con la cuenta de Google cuyo calendario usarás.

1. **Proyecto nuevo** (selector de proyectos → Proyecto nuevo), por ejemplo «Jarvis personal».
2. **Habilitar la API**: APIs y servicios → Biblioteca → «Google Calendar API» → Habilitar.
3. **Pantalla de consentimiento / Google Auth Platform** → Comenzar:
   - Nombre de la aplicación: «Jarvis»; correo de asistencia: el tuyo.
   - **Público (Audience): elige «Personal» si la consola lo ofrece.** Es la opción pensada para una
     app que solo usa su dueño: según la documentación de Google no tiene el límite de 7 días para el
     token de actualización ni exige verificación. Solo funciona con la cuenta que creó el proyecto, y
     **no se puede cambiar después** de elegirla.
   - **Si «Personal» no aparece** (depende de la cuenta): elige **Externo** y deja la aplicación en
     **Prueba (Testing)**, y añade tu cuenta como **usuario de prueba**. En ese modo Google hace
     caducar el acceso **cada 7 días**: tendrás que repetir `jarvis google login`. Ponlo en la
     configuración (`audience: testing`, paso 3) y `jarvis doctor` te avisará un día antes.
4. **Permisos (Scopes / Acceso a los datos)**: añade `https://www.googleapis.com/auth/calendar.app.created`
   y **ninguno más**. Jarvis rechaza una concesión con otros permisos y no guarda nada.
5. **Clientes → Crear cliente → Tipo de aplicación: «Aplicación de escritorio»**. Cualquier otro tipo
   (web, Android…) no sirve: Jarvis lo rechaza.
6. **Descargar JSON** del cliente.

## 2. Guardar el archivo de cliente (fuera de Git)

Guárdalo como **`data/google-client.json`**, junto a tu `jarvis.config.yaml` (la ruta es relativa a ese
archivo). `data/`, `google-client*.json` y `client_secret*.json` están en `.gitignore`, y gitleaks
bloquea un `GOCSPX-…` o un ID de cliente en un commit.

```powershell
# El archivo descargado se llama client_secret_<id>.apps.googleusercontent.com.json
Move-Item "$HOME\Downloads\client_secret_*.json" .\data\google-client.json
```

Si prefieres otra ruta, `calendar.google.clientFile` en la configuración. Jarvis solo lee el archivo:
no lo copia ni lo muestra, y no envía el secreto a ningún servidor que no sea el de Google.

> En una app de escritorio, Google dice que ese «secreto» no es confidencial en sentido estricto; aun así
> se trata como una credencial y no entra al repositorio.

## 3. Configurar la instalación

En tu `jarvis.config.yaml` (el de `mode: local`; el modo demo no admite Google):

```yaml
calendar:
  backend: google
  name: Jarvis Pruebas
  reminders: { entrega: [1440, 120] }
  google: { clientFile: data/google-client.json, audience: personal } # o testing
```

Comprueba con `pnpm jarvis config validate --file jarvis.config.yaml`. Cambiar `backend` **no migra
nada**: lo aprobado para un calendario se queda en él (ver el paso 8).

## 4. Autorizar a Jarvis

```powershell
pnpm jarvis google login --db data/jarvis.db --file jarvis.config.yaml
```

- Se abre tu navegador (si no, el comando imprime la dirección). Entra, elige **tu** cuenta y acepta
  **un solo permiso** (Google muestra su propio texto; es el de los calendarios que crea esta aplicación). Si la pantalla pide
  algo más, **cancela** y revisa el paso 1.4.
- Jarvis escucha **solo en `127.0.0.1`**, en un puerto libre y durante 5 minutos, y acepta una sola
  respuesta con su `state`. No usa Tailscale Funnel.
- Al terminar: «Creé el calendario «Jarvis Pruebas» y lo vinculé». Abre Google Calendar (web): debe
  aparecer **«Jarvis Pruebas»** en «Mis calendarios» (un calendario nuevo, vacío).

Comprobaciones, sin red salvo que lo pidas:

```powershell
pnpm jarvis google status --db data/jarvis.db --file jarvis.config.yaml              # estado local
pnpm jarvis google status --db data/jarvis.db --file jarvis.config.yaml --verificar  # pregunta a Google
pnpm jarvis doctor --db data/jarvis.db --file jarvis.config.yaml
```

### Si el login dice «creación incierta»

Si se cortó la conexión justo al crear el calendario, Jarvis **no sabe si existe** y, con el permiso
mínimo, no puede buscarlo. No crea otro por su cuenta: te pide elegir.

- Mira en Google Calendar si hay un «Jarvis Pruebas» (Configuración del calendario → «ID del
  calendario», termina en `@group.calendar.google.com`) y ejecuta
  `jarvis google login … --asociar <ID>`. Jarvis solo lo acepta si lo creó él (lleva un marcador
  `[jv:…]` en la descripción).
- Si no existe, o prefieres empezar de cero: `jarvis google login … --crear-nuevo`.

También pide resolución si autorizas con **otra cuenta** o el calendario vinculado ya no se ve.

## 5. Arrancar el gateway y probar desde el Echo

```powershell
pnpm jarvis gateway --db data/jarvis.db --file jarvis.config.yaml
```

Al arrancar, el gateway comprueba el calendario (5 s como máximo) y, si Google no está disponible,
**lo dice** y no guarda nada. Con tu Echo (la skill de la guía del Echo real):

1. «Alexa, abre asistente jarvis» → «agrega 1 entrega» → título → fecha y hora (Jarvis lo lee de vuelta)
   → **«sí, guárdalo»** → «Guardada.». Haz lo mismo con «agrega una prueba» y «agrega un bloque de estudio».
2. En Google Calendar, solo en **«Jarvis Pruebas»**: título con prefijo (`[Entrega]…`), fecha, zona
   (`America/Guayaquil` u otra de tu configuración), duración y recordatorios de 1 día y 2 horas antes
   en las entregas. Una entrega ocupa un evento de 30 minutos que termina en el vencimiento y figura
   como disponible. Las pruebas y los bloques de estudio figuran como ocupados.
3. **Repite «sí, guárdalo»**: responde «Eso ya quedó guardado» y no hay un segundo evento. Dictar de
   nuevo lo mismo en otra sesión: «Ya tienes esa entrega guardada» (o esa prueba, o ese bloque de estudio).
4. `pnpm jarvis calendar list --db data/jarvis.db --file jarvis.config.yaml` lista lo mismo desde
   la terminal (solo «Jarvis Pruebas»; no admite otro calendario).

Si Google tarda más de **2,5 s**, Jarvis no te hace esperar: responde «Lo anoté, pero todavía no está
confirmado… no lo repitas». Nunca dice «Guardada» sin confirmación.

## 6. Pérdida de conexión durante un guardado

Apagar la conexión de la laptop antes de confirmar también interrumpe Funnel, así que Alexa no puede
entregar el «sí, guárdalo» al gateway. Para verificar una escritura incierta, usa las pruebas de
`apps/cli/test/google-limits.test.ts` con el transporte simulado. El resultado esperado es el siguiente:

- Si Google recibió la escritura, Jarvis encuentra el evento con el mismo ID y registra el guardado.
- Si la escritura no ocurrió, solo reintenta con la aprobación vigente y en la misma época. Si necesita
  otra confirmación, vuelve a leer la misma propuesta y conserva el ID.
- Si Google devuelve el evento como cancelado, Jarvis conserva ese estado y no lo recrea.

## 7. Qué anotar de la prueba

Anota en el PR qué probaste de verdad y qué no. Para este PR, lo que solo puede confirmar Google real:

- [ ] «Personal» disponible en tu consola, o hubo que usar Externo/Testing.
- [ ] El login pide exactamente un permiso y crea «Jarvis Pruebas».
- [ ] Una entrega, una prueba y un estudio aparecen solo ahí, con fecha, zona, duración y recordatorios.
- [ ] Repetir «sí, guárdalo» no duplica.
- [ ] Un evento borrado a mano responde como cancelado (`status: cancelled`) y no se recrea.
- [ ] Corte de red: resultado «guardado» o nueva confirmación con el mismo ID.
- [ ] `revoke` (paso 9) y los eventos siguen visibles.
- [ ] Si usaste Testing: el acceso caduca a los 7 días y `doctor` lo avisó.

### Resultado de la prueba real del PR-5

- Se configuró un proyecto en modo Personal y Jarvis creó el calendario secundario.
- Desde el Echo se guardaron una entrega, una prueba y un bloque de estudio. Google mostró los
  recordatorios de la entrega. Su API confirmó la entrega como disponible y devolvió la disponibilidad
  predeterminada (ocupado) para la prueba y el estudio.
- Repetir la confirmación de la entrega produjo el aviso de que ya estaba guardada.
- Se revocó el acceso con el gateway abierto. El siguiente guardado se rechazó y los eventos se
  conservaron. Se volvió a autorizar y Google confirmó el acceso al calendario vinculado.
- Quedan sin observar contra Google real el corte durante una escritura y la respuesta al consultar
  un evento borrado. La suite simulada cubre la reconciliación y la decisión ante una cancelación.

## 8. Cambiar de calendario o de acceso con acciones abiertas

Lo aprobado y aún no guardado queda ligado al calendario para el que se aprobó. Si vuelves a
`backend: fake`, cambias de calendario (`--crear-nuevo`) o pierdes el acceso, esas acciones **no se
mueven ni se escriben en otro sitio**. `jarvis google status` cuenta las que quedaron «para otro
calendario». Dictar de nuevo lo que necesites en el calendario actual.

## 9. Revocar

```powershell
pnpm jarvis google revoke --db data/jarvis.db --file jarvis.config.yaml
```

Deshabilita el acceso **en tu equipo primero** y luego pide a Google revocarlo. Si no hay red, el acceso
local ya quedó deshabilitado y el comando lo dice: repítelo con conexión o quita «Jarvis» en
<https://myaccount.google.com/permissions>. **El calendario «Jarvis Pruebas» y sus eventos no se
borran.** Para volver a vincular: `jarvis google login`.

**Con el gateway en marcha** no hace falta reiniciarlo: antes de cada solicitud lee el estado cifrado, y
en cuanto `revoke` lo deshabilita deja de usar el token (también el de acceso que tuviera en memoria) y
no envía nada a Google, ni escrituras ni lecturas, aunque Google no haya confirmado la revocación. Lo
dictado después responde que no puede guardar en tu calendario. Si vuelves a autorizar con
`jarvis google login`, el mismo gateway reanuda el servicio; si arrancó ya detenido, hay que reiniciarlo.

## Problemas frecuentes

| Mensaje                                                    | Qué hacer                                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| «No encuentro el archivo de cliente OAuth»                 | Paso 2: ruta de `calendar.google.clientFile`, relativa al archivo de configuración |
| «debe ser de tipo Aplicación de escritorio»                | Crea otro cliente (paso 1.5); un cliente «Web» no sirve                            |
| Google muestra «Acceso bloqueado» / `client_user_mismatch` | Cuenta distinta de la del proyecto (Personal) o no añadida como usuario de prueba  |
| «Google no devolvió el permiso de larga duración»          | Quita «Jarvis» en myaccount.google.com/permissions y repite `login`                |
| «requiere autorizar de nuevo» (`doctor`, `status`)         | Testing caducó (7 días) o revocaste: `jarvis google login`                         |
| «Google Calendar no está disponible (…)» al arrancar       | Mira `jarvis google status`; el motivo viene entre paréntesis                      |

## Referencias

- [Ámbitos de Google Calendar](https://developers.google.com/workspace/calendar/api/auth)
- [OAuth de escritorio y callback local](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Audiencia Personal y estado Testing](https://support.google.com/cloud/answer/15549945)
- [Calendarios secundarios](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/insert)
