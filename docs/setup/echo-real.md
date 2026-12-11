# Probar Jarvis en un Echo real (es-US)

Esta guía lleva de una instalación vacía a la prueba de aceptación con tu Echo: crear la skill de
desarrollo en Amazon, publicar el gateway con Tailscale Funnel, emparejar el Echo, calibrar las frases y
recorrer el guion. Todo usa el **calendario simulado** y, para los pedidos de IA, una **IA simulada** que
solo existe si la habilitas en una instalación de prueba (paso 8): no hay Google ni IA real.

Qué haces tú y qué hace el repositorio:

| Lo haces tú (cuentas y dispositivos)         | Lo hace el repositorio                           |
| -------------------------------------------- | ------------------------------------------------ |
| Iniciar sesión en Amazon y crear la skill    | Genera el modelo de interacción (`skill render`) |
| Iniciar sesión en Tailscale y activar Funnel | Gateway local, verificaciones y emparejamiento   |
| Hablarle al Echo y anotar lo que pasa        | Calibración, informe y registros sin texto       |

> **Datos que se quedan en tu equipo.** El ID de la skill, el nombre de tu equipo en la tailnet
> (`<equipo>.<tailnet>.ts.net`), `calibration.json`, capturas de las consolas y cualquier credencial
> **no se suben nunca** a Git. Los ejemplos de esta guía son genéricos. `jarvis.config.yaml`,
> `calibration.json` y `data/` están en `.gitignore`, y gitleaks bloquea un ID de skill o un nombre
> `*.ts.net` en un commit.

## 0. Antes de empezar

- Windows con este repositorio listo: `pnpm install`, `pnpm tools:fetch` y `pnpm verify` en verde.
- Una cuenta de **Amazon** con la que entrar en <https://developer.amazon.com/alexa/console/ask>. El Echo
  debe estar registrado en **esa misma cuenta**: una skill en desarrollo solo aparece en los dispositivos
  de la cuenta que la creó.
- El Echo con el idioma **Español (Estados Unidos)**: en la app de Alexa, Dispositivos → Echo y Alexa →
  tu Echo → Configuración → Idioma.
- Tailscale instalado e iniciado en este equipo (`tailscale version` responde).
- El gateway necesita **salida a Internet por HTTPS** hacia `s3.amazonaws.com`: el verificador oficial de
  firmas descarga de ahí la cadena de certificados de Amazon la primera vez.
- El reloj de Windows sincronizado: una desviación de más de unos segundos hace que se rechacen
  solicitudes por la ventana de tiempo.

## 1. Configuración local y clave maestra

```powershell
Copy-Item config/jarvis.config.example.yaml jarvis.config.yaml
pnpm jarvis keys init --backend dpapi        # crea la clave maestra de Windows (una sola vez)
New-Item -ItemType Directory -Force data | Out-Null
```

Genera un identificador de instalación propio (no el de ejemplo) y pégalo en `installation.id`:

```powershell
node -e "const c=require('node:crypto');const a='abcdefghijklmnopqrstuvwxyz234567';let s='jv-';for(const b of c.randomBytes(26))s+=a[b%32];console.log(s)"
```

Edita `jarvis.config.yaml`:

| Clave                   | Valor                                                                            |
| ----------------------- | -------------------------------------------------------------------------------- |
| `installation.id`       | el que acabas de generar                                                         |
| `installation.mode`     | `local` (el gateway rechaza `demo`)                                              |
| `installation.timezone` | tu zona, p. ej. `America/Guayaquil`                                              |
| `alexa.invocationName`  | `asistente jarvis` (la frase de la demostración: «Alexa, abre asistente jarvis») |
| `alexa.skillId`         | lo pondrás en el paso 2.6                                                        |
| `calendar.backend`      | `fake`                                                                           |
| `remote.funnelPort`     | `8443`                                                                           |

`pnpm jarvis config validate --file jarvis.config.yaml` mostrará avisos hasta que pongas el `skillId` y
calibres las frases: es lo esperado. El gateway operativo no arranca mientras haya avisos (`--strict`).

## 2. Crear la skill de desarrollo en Amazon

1. Entra en la consola de desarrollo de Alexa → **Create Skill**.
2. **Skill name**: el que quieras (solo lo ves tú). **Primary locale**: **Spanish (US)**.
3. **Choose a type of experience**: _Other_. **Choose a model**: _Custom_. **Hosting services**:
   _Provision your own_. → **Create Skill** → plantilla **Start from scratch** → **Continue with template**.
4. Genera el modelo y pégalo:

   ```powershell
   pnpm jarvis skill render --file jarvis.config.yaml --out data/es-US.json
   ```

   En **Build → Interaction Model → JSON Editor** pega el contenido de `data/es-US.json`, pulsa
   **Save Model** y luego **Build Model**. Debe terminar sin errores. (El invocation name del archivo es
   el de tu configuración; no lo cambies en la consola.)

5. En **Build → Endpoint** elige **HTTPS**. Deja el campo **Default Region** vacío por ahora: la URL
   llega en el paso 3. Como tipo de certificado, **«My development endpoint has a certificate from a
   trusted certificate authority»** (Funnel usa un certificado público).
6. Copia el **Skill ID** (`amzn1.ask.skill.…`, visible en la página de Endpoint o en la lista de skills →
   _View Skill ID_) y ponlo en `alexa.skillId` de `jarvis.config.yaml`. Ese ID es solo tuyo.
7. En la pestaña **Test**, pon **Skill testing is enabled in** en **Development**.

## 3. Publicar el gateway con Tailscale Funnel

El gateway escucha **solo** en `127.0.0.1:7001` y solo atiende `POST /alexa`. Funnel lo hace llegar a
Internet por HTTPS.

1. En la consola de administración de Tailscale (<https://login.tailscale.com/admin>):
   - **DNS** → activa _MagicDNS_ y _HTTPS Certificates_.
   - Comprueba que Funnel está permitido para este equipo (la primera ejecución de `tailscale funnel`
     imprime un enlace para habilitarlo si falta).
   - Los certificados `*.ts.net` aparecen en registros públicos de transparencia: si el nombre del equipo
     te identifica, cámbialo antes (Machines → Edit machine name).
2. Arranca primero **el modo de calibración** (paso 4) o el gateway operativo (paso 6); Funnel solo reenvía
   a un puerto que ya escucha.
3. Publica el puerto, limitado a la ruta de Alexa:

   ```powershell
   tailscale funnel --bg --https=443 --set-path=/alexa http://127.0.0.1:7001/alexa
   tailscale funnel status
   ```

   `funnel status` debe mostrar `https://<equipo>.<tailnet>.ts.net/alexa` apuntando a
   `http://127.0.0.1:7001/alexa`. Si tu versión de Tailscale rechaza `--set-path`, publica el puerto
   completo (`tailscale funnel --bg --https=443 http://127.0.0.1:7001`) y apóyate en el gateway, que
   rechaza todo lo que no sea `POST /alexa`.

4. **Comprueba desde fuera** (otra red, o el teléfono con el Wi‑Fi apagado, o `curl.exe` desde un equipo
   ajeno), y anota el resultado:

   ```powershell
   curl.exe -i -X POST https://<equipo>.<tailnet>.ts.net/alexa -d "{}"   # esperado: 400
   curl.exe -i          https://<equipo>.<tailnet>.ts.net/alexa           # esperado: 405 o 404
   curl.exe -i          https://<equipo>.<tailnet>.ts.net/                # esperado: 404
   curl.exe -i          https://<equipo>.<tailnet>.ts.net/otra            # esperado: 404
   ```

   El primero debe llegar al gateway (verás `gateway: 400 firma` en su terminal). Para los otros, mira si
   aparece una línea `gateway: 404 ruta` o `gateway: 405 metodo`: si **no** aparece, Funnel ya filtró la
   ruta; si aparece, la filtró el gateway. En ambos casos solo `POST /alexa` es operativa. **Anota qué
   observaste**: la documentación de Tailscale no dice qué responde Funnel a una ruta que no coincide.

5. En Amazon, **Build → Endpoint → Default Region**: `https://<equipo>.<tailnet>.ts.net/alexa` →
   **Save Endpoint**.

> La prueba directa del PR-4 usa el puerto HTTPS 443 que documenta Amazon. `remote.funnelPort` conserva
> el 8443 previsto para el despliegue posterior. El comando de Tailscale configura por separado el puerto
> público de esta prueba.

### Apagar Funnel

```powershell
tailscale funnel --https=443 --set-path=/alexa off
tailscale funnel status
```

Apágalo al terminar cada sesión de prueba. Con Funnel apagado el Echo no llega al gateway.

## 4. Emparejar el Echo

El gateway solo atiende a identidades emparejadas. Quien no lo está solo puede intentar emparejar.

1. Si no lo tienes ya en marcha desde el paso 3, arranca el modo de calibración (que mantiene las mismas
   verificaciones) en una terminal:

   ```powershell
   pnpm jarvis calibrate start --db data/jarvis.db --file jarvis.config.yaml
   ```

2. En **otra** terminal abre la ventana de emparejamiento:

   ```powershell
   pnpm jarvis pair --db data/jarvis.db --file jarvis.config.yaml
   ```

   Muestra un código de 4 dígitos, de un solo uso, que **caduca en 5 minutos** y admite **5 intentos**
   fallidos.

3. En el Echo: «**Alexa, abre asistente jarvis**». Jarvis responde que todavía no está emparejado y pide el
   código. Dilo dígito por dígito: «cuatro, ocho, dos, uno». Debe responder «Listo. Este dispositivo quedó
   emparejado con Jarvis.» y `jarvis pair` imprime `Emparejado: identidad … (Alexa entregó personId: sí|no)`.
   **Anota si dice `sí` o `no`** (decisión D-6).
4. Comprueba y, si hace falta, revoca:

   ```powershell
   pnpm jarvis pair status --db data/jarvis.db --file jarvis.config.yaml
   pnpm jarvis pair revoke --id <identidad> --db data/jarvis.db --file jarvis.config.yaml
   ```

   Una identidad revocada ya no abre nada. Para **volver a emparejarla**, repite el paso 2: el mismo
   dispositivo recupera su identificador. Un código incorrecto, vencido o ya usado no autoriza nada, y a
   los cinco errores la ventana se cierra y hay que abrir otra.

## 5. Calibrar las frases (plan §4.7)

Con `calibrate start` en marcha (15 minutos como máximo; al terminar, vuelve a lanzarlo y sigue donde lo
dejaste, porque las muestras se guardan en `calibration.json`):

1. Elige qué probar en la terminal y habla al Echo. Cada frase que digas dentro de la sesión abierta queda
   medida, y Jarvis te repite lo que recibió («Recibí Dictar con el texto: …»). En la terminal verás
   `muestra N […]: Alexa entregó «…» → bien | MAL`.

   | En la terminal                                                  | Qué haces en el Echo                                                   |
   | --------------------------------------------------------------- | ---------------------------------------------------------------------- |
   | `/probar process 1m`                                            | Diez veces «listo procesa» a **1 metro**                               |
   | `/probar process 3m`                                            | Diez veces «listo procesa» a **3 metros**                              |
   | `/probar process cercana listo`                                 | Una vez «listo». Repite con `procesa`, `lista` y `listo para procesar` |
   | `/probar process dictado la caja dice listo procesa en la tapa` | Dices esa frase, en medio de un dictado. Hazlo 3 veces                 |

   Haz lo mismo con `save` (`si guardalo`), `discard` (`si descartalo`) y `confirmSwitch` (`si cambia`).
   Las «parecidas» de esas tres son cada palabra suelta y el orden inverso (`si`, `guardalo`,
   `guardalo si`). `/ayuda` lista los controles, `/estado` muestra lo elegido y `/informe` lo que falta.

2. Una frase se aprueba con **10 de 10** a 1 m y a 3 m (cuentan las últimas diez pruebas), con **0
   activaciones** con las frases parecidas y con **0 activaciones** dentro de un dictado.
3. `/salir` termina y muestra el informe. También puedes verlo sin abrir nada:

   ```powershell
   pnpm jarvis calibrate report --file jarvis.config.yaml
   ```

Si una frase no llega a 10/10, cámbiala en `alexa.phrases` (no la fuerces) y vuelve a calibrarla.

> **En el modo de calibración Jarvis no hace nada más**: no guarda eventos, no crea trabajos y no hay
> calendario. Solo empareja y mide. Es temporal (15 minutos) y se separa del modo operativo por diseño
> (ADR-0007).

## 6. De la calibración al gateway operativo

Cuando el informe diga «4 de 4 frases cumplen §4.7»:

```powershell
pnpm jarvis config validate --strict --file jarvis.config.yaml     # debe decir «configuración válida (0 avisos)»
pnpm jarvis gateway --db data/jarvis.db --file jarvis.config.yaml
```

El gateway operativo valida con `--strict` al arrancar y **no arranca** si queda una frase sin calibrar,
si el `skillId` es el de ejemplo, si el modo es `demo` o si falta `--db`. Detén `calibrate` antes de
arrancarlo (usan el mismo puerto). Los eventos que apruebes se guardan en el calendario simulado, que
puedes consultar con:

```powershell
pnpm jarvis calendar list --db data/jarvis.db --file jarvis.config.yaml
pnpm jarvis status --db data/jarvis.db --file jarvis.config.yaml    # cuenta identidades, trabajos y eventos
```

Los registros del gateway son una línea por solicitud con un estado y un motivo (`gateway: 200 atendida`,
`gateway: 400 firma`, `gateway: 400 tiempo`, `gateway: 400 skill_ajena`, `gateway: 429 tasa`…). Nunca
traen lo que dictaste, cuerpos, cabeceras ni códigos de emparejamiento.

## 7. Guion de aceptación en el Echo

Con el gateway operativo y Funnel activos:

1. **Emparejar y reiniciar.** (Ya hecho en el paso 4.) Detén el gateway con Ctrl+C, vuelve a arrancarlo y di
   «Alexa, abre asistente jarvis»: responde «Hola. ¿Qué necesitas?» sin pedir código.
2. **Dictado por partes, silencio y retomar.** Di «agrega una entrega», luego «informe de laboratorio» y
   «el 22 de diciembre a las 8 de la noche». Quédate callado hasta que Alexa cierre la sesión. Ábrela de
   nuevo («Alexa, abre asistente jarvis») y di «qué entendiste»: Jarvis lee los fragmentos que ya tenía.
3. **Las frases de control no se confunden.** Dicta «sí», «listo» y «la caja dice listo procesa en la
   tapa»: no deben crear ningún trabajo. Con la IA simulada habilitada (paso 8) y elegida con «con IA
   simulada», di **dos veces** «listo, procesa»: solo hay **un** envío. Sin ella, Jarvis dice «Ninguna IA está
   habilitada» y no envía nada. Compruébalo (solo cuenta, no muestra lo dicho; puede ejecutarse con el gateway en marcha):

   ```powershell
   pnpm jarvis status --db data/jarvis.db --file jarvis.config.yaml     # «trabajos: 1 (…)»
   ```

4. **Guardar en el calendario simulado.** Dicta una entrega de ejemplo, escucha la lectura y di «sí,
   guárdalo». Repítelo: un solo evento (`jarvis status` dice «eventos en el calendario simulado … : 1» y
   `calendar list` lo muestra).
5. **Calibración.** 10 de 10 a 1 m y a 3 m, sin activaciones con frases parecidas ni dentro de un dictado
   (paso 5). Anota el `personId`: si Alexa lo entregó en es-US (D-6).

### Resultado de la prueba física del PR-4

- El Echo en `es-US` se emparejó y conservó el acceso al reiniciar el gateway. En ese emparejamiento
  Alexa no entregó `personId`.
- El Echo recuperó el dictado tras el cierre de sesión por silencio. Repetir «listo, procesa» tras un
  envío completado dejó un solo trabajo ficticio nuevo.
- Las cuatro frases de control aprobaron la calibración a 1 m, a 3 m, con frases parecidas y con dictado.
- Se guardó una entrega tras leer el título y el vencimiento. Alexa transcribió «agrega 1 entrega», caso
  cubierto por la prueba del gateway tras corregir el intérprete.
- La conexión directa con Amazon funcionó por el puerto HTTPS 443. El endpoint público devolvió 404 a
  `GET /` y `GET /otra`, y 405 a `GET /alexa`. Queda pendiente comprobar el puerto 8443.

## 8. Pedidos de IA con la IA simulada (PR-6)

Todavía no hay ninguna IA real: el PR-6 prueba con el Echo **la selección del proveedor, la cola y la
confirmación nueva** contra una «IA simulada» que no sale de tu equipo, no usa cuentas ni red y no guarda
lo que dictas (solo cuenta caracteres). Está apagada por omisión; para una **instalación de prueba**
añádela a tu `jarvis.config.yaml` (el archivo no se versiona) y reinicia el gateway:

```yaml
testing: { faultInjection: [], fakeAi: { enabled: true, delaySec: 60 } }
```

`delaySec` es lo que tarda un envío en **terminar una vez que empezó** (0 a 600 s); no retrasa su salida. Con eso el gateway avisa al arrancar:
`AVISO: la IA simulada está habilitada (testing.fakeAi)…`. Quita la línea cuando termines: sin ella el
gateway dice «Ninguna IA está habilitada» y no envía nada. Las vías reales (Claude, ChatGPT, Gemini)
siguen rechazadas hasta el PR-8: la validación no deja habilitarlas.

Recorre este diálogo (di cada frase tras «Alexa, abre asistente jarvis» o con la sesión abierta):

1. **La IA se elige, no se supone.** Di «organizar una mudanza pequeña» y «listo, procesa». Jarvis
   pregunta «¿Lo hago con IA simulada?» aunque sea la única. Di «con Claude»: Jarvis dice que Claude no
   está habilitado y deja el envío bloqueado: otro «listo, procesa» solo vuelve a preguntar «¿con cuál?»
   hasta que elijas. Dicta «la reunión es con Claudia el viernes»: es texto, no una
   elección.
2. **Elegir no envía.** Di «con IA simulada» (hay que volver a elegir tras una aclaración): Jarvis dice la IA y la cuenta «demo» y vuelve a preguntar
   «¿hay algo más?». Solo el siguiente «listo, procesa» envía: «Enviado a IA simulada».
3. **Alexa no espera a la IA.** Pregunta enseguida «¿cómo va mi pedido?»: «está en curso». Pasados los
   60 s, otra vez: «ya terminó». Dos «listo, procesa» seguidos solo crean un trabajo.
4. **Una desconexión antes del envío.** `delaySec` retrasa el **resultado** de un trabajo que ya empezó: el
   primer pedido sale al instante y tarda 60 s en terminar, así que reiniciar durante ese tiempo no
   prueba «antes del envío» sino un envío en curso (paso 5). Para probar el reinicio **antes** de enviar
   hace falta un segundo pedido que espere en cola detrás del primero (la cola es serial):
   1. Dicta el pedido A, elige «con IA simulada» y di «listo, procesa». Empieza al instante.
   2. Sin esperar, dicta el pedido B, elige la IA y di «listo, procesa». B queda **en cola**: «¿cómo va mi
      pedido?» dice «está en cola, todavía no empezó».
   3. Antes de que A cumpla sus 60 s, **detén el gateway** (Ctrl+C) y vuelve a arrancarlo.
   4. Abre la skill: Jarvis avisa de que el pedido B no se envió. «Continúa» lee la IA, la cuenta y el
      inicio del texto y pregunta «¿lo envío?». Hasta tu «listo, procesa» no sale nada, y entonces sale
      **una vez** (el mismo trabajo). `jarvis status` muestra A como interrumpido (el reinicio lo
      cortó) y B como pendiente o hecho.

   Si prefieres no depender de los tiempos, el simulador lo hace exacto: `/pausar`, `/desconectar`,
   `/reanudar` (guion `trabajos-ia`).

5. **Un envío que pudo haber salido.** Con **un solo** pedido en curso, detén el gateway antes de los 60 s y
   vuelve a arrancarlo: el pedido queda «interrumpido», Jarvis lo dice al abrir, «listo, procesa» no lo
   reenvía y hay que decir «reintenta» y confirmar.
6. **Contar sin ver el texto.** `jarvis status` muestra los trabajos por estado; no muestra lo dictado:

   ```powershell
   pnpm jarvis status --db data/jarvis.db --file jarvis.config.yaml     # «trabajos: 2 (hecho 2)»
   ```

El mismo recorrido se puede repetir sin Echo con el simulador (`docs/setup/simulador.md`).

### Resultado de la prueba física del PR-6

- Desde el Echo en `es-US` se comprobó el diálogo de selección de la IA simulada, el rechazo de una
  vía deshabilitada y el envío tras elegir y confirmar. El estado local registró un solo trabajo
  simulado completado en su primer intento.
- El reinicio con un trabajo en cola y el bloqueo de la reconfirmación mientras falta aclarar el
  proveedor se verificaron en el simulador y en pruebas automatizadas.

## Qué mirar cuando algo falla

| Síntoma                                      | Causa probable                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| La consola de Amazon no guarda el endpoint   | Funnel apagado o el gateway no escucha; puerto 443 frente a 8443 (ver arriba)       |
| El Echo dice «hubo un problema con la skill» | `gateway: 400 …` en su terminal indica el motivo; sin líneas, la solicitud no llegó |
| `gateway: 400 firma`                         | El gateway no alcanza `s3.amazonaws.com`, o la solicitud no es de Alexa             |
| `gateway: 400 tiempo`                        | El reloj de Windows está desviado                                                   |
| `gateway: 400 skill_ajena`                   | `alexa.skillId` no es el de tu skill                                                |
| El Echo dice que no está emparejado          | Falta emparejar, la identidad se revocó o la ventana venció (`pair status`)         |
| `jarvis gateway` no arranca                  | Faltan frases por calibrar, `skillId` de ejemplo, `mode: demo` o falta `--db`       |
| `gateway: 429 tasa`                          | Más de 60 solicitudes en un minuto; espera un minuto                                |
