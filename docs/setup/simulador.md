# Simulador del diálogo

`jarvis simulate` prueba el diálogo de Jarvis escribiendo en la terminal. Todo es ficticio: no usa red,
cuentas, Alexa ni IA. Un **ejecutor de prueba** recibe los trabajos autorizados y solo registra que
llegaron, y un **calendario simulado** recibe los eventos que apruebes guardar.

## Probarlo

```powershell
pnpm install                        # la primera vez; ver desarrollo.md si no tienes pnpm
pnpm jarvis simulate
```

Escribe como si hablaras. Con el proveedor ficticio ya elegido, esta conversación crea un trabajo:

```
> organizar una mudanza pequeña
Jarvis: Anotado. ¿Hay algo más que quieras agregar?
> listo, procesa
Jarvis: Recibido; el envío a IA llegará en una versión posterior.
```

`/ayuda` lista los controles y `/salir` termina. Usa `/salir` en lugar de Ctrl+C: con `pnpm` en Windows,
Ctrl+C puede preguntar «¿Desea terminar el trabajo por lotes?».

## Qué decir

| Frase                                           | Efecto                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| cualquier texto                                 | Se guarda como un fragmento y Jarvis pregunta «¿hay algo más?»           |
| `borra lo último`                               | Marca el último fragmento como borrado                                   |
| `corrige lo último`                             | El texto siguiente lo reemplaza                                          |
| `¿qué entendiste?`                              | Lee los fragmentos vigentes, hasta 600 caracteres                        |
| `continúa`                                      | Retoma el borrador, o lee un pedido sin enviar y pregunta «¿lo envío?»   |
| `cancela`                                       | Cierra la escucha y conserva el borrador                                 |
| `descarta el borrador` y luego `sí, descártalo` | Descarta; sin la segunda frase no pasa nada                              |
| `listo, procesa`                                | Crea el trabajo, solo si «¿hay algo más?» sigue vigente para esa versión |
| `reintenta` y luego `listo, procesa`            | Prepara y envía otro intento de un pedido que no se completó             |

### Eventos del calendario

Tres frases abren una captura guiada: `agrega una entrega`, `agrega una prueba` y `agrega un bloque de estudio`.
Jarvis pregunta lo que falte (título, fecha, hora, duración), aclara lo ambiguo, **lee** el evento completo
y solo entonces acepta `sí, guárdalo`.

```
> agrega una entrega
Jarvis: ¿Cuál es el título?
> informe mensual
Jarvis: ¿Para cuándo vence?
> el próximo martes a las 8
Jarvis: ¿Te refieres al martes 15 o al martes 22 de diciembre?
> el 22
Jarvis: ¿A las 8 de la mañana o de la noche?
> de la noche
Jarvis: Entrega «informe mensual»: vence el martes 22 de diciembre de 2026 a las 20:00, hora de Guayaquil, en el calendario simulado «Jarvis Pruebas». Para guardarla di «sí, guárdalo».
> sí, guárdalo
Jarvis: Guardada.
```

En el simulador, «hoy» es el lunes 14 de diciembre de 2026, a las 10:00, hora de Guayaquil.

| Frase                                                                         | Efecto                                                                                          |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `sí, guárdalo`                                                                | Guarda lo que Jarvis acaba de leer (5 min, misma sesión y época). Repetirla no crea otro evento |
| `cambia el título`, `cambia la fecha`, `cambia la hora`, `cambia la duración` | Vuelve a preguntar esa parte del último elemento y exige una lectura nueva                      |
| `¿qué entendiste?`, `continúa`                                                | Lee lo que está listo y nombra lo que falta; el elemento a medias se retoma                     |
| `cancela`                                                                     | Cierra la escucha y conserva el evento a medias                                                 |
| `descarta la entrega` (o la prueba, el bloque) y luego `sí, descártalo`       | Descarta el evento a medias                                                                     |

Un elemento incompleto no impide guardar los completos. Si la lectura vence (5 min), cambia la sesión o
empieza otra época, `sí, guárdalo` no guarda: Jarvis vuelve a leer. Si una acción aprobada no llegó al
calendario (por ejemplo, tras un reinicio), al abrir la sesión Jarvis la lee de nuevo y espera tu
`sí, guárdalo`; el evento conserva su identificador y no se duplica. Un evento que borras de tu
calendario no se vuelve a crear.

«Sí», «no» y «listo» solos no autorizan nada, y una frase de control dentro de un texto más largo es
texto.

## Controles del simulador

| Control                        | Para qué sirve                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `/inicio`                      | Abrir Jarvis (sesión nueva): avisa de lo pendiente                                                                                        |
| `/silencio`                    | No decir nada: termina el turno de escucha                                                                                                |
| `/estado`                      | Borradores, trabajos y acciones del calendario, sin contenido                                                                             |
| `/calendario`                  | Listar los eventos del calendario simulado                                                                                                |
| `/calendario-falla <tipo>`     | El siguiente guardado falla: `after_insert` (se crea y la respuesta se pierde), `timeout` o `red` (sin conexión hasta `/calendario-sano`) |
| `/calendario-sano`             | Quitar los fallos del calendario simulado                                                                                                 |
| `/calendario-borra <n>`        | La persona borra el evento `n` desde su calendario                                                                                        |
| `/proveedor ficticio\|ninguno` | Elegir el proveedor del escenario                                                                                                         |
| `/pausar` y `/reanudar`        | Dejar en cola los trabajos y los guardados del calendario, y volver a ejecutarlos                                                         |
| `/fallar`                      | Hacer fallar el siguiente envío, para probar `reintenta`                                                                                  |
| `/reiniciar`                   | Reiniciar el proceso: época nueva                                                                                                         |
| `/suspender`                   | Suspender el equipo 31 s: época nueva                                                                                                     |
| `/desconectar`                 | Perder la red dos veces: época nueva                                                                                                      |
| `/avanzar 20m`                 | Dejar pasar el tiempo (`s`, `m` o `h`) con el proceso encendido                                                                           |
| `/tarde <frase>`               | La frase llega con 7 s de retraso y no hace nada                                                                                          |
| `/repetir`                     | Repetir la última solicitud con el mismo ID                                                                                               |

Para ver las épocas, escribe en este orden (pausar primero: si no, el trabajo se ejecuta al instante):

1. `/pausar`
2. `organizar algo`
3. `listo, procesa` (el trabajo queda en cola; `/estado` lo muestra como `en_cola`)
4. `/reiniciar` y `/inicio` (Jarvis avisa de que el pedido no se envió)
5. `continúa`, que lee el pedido y pregunta «¿lo envío?»
6. `listo, procesa` y `/reanudar`: se envía el mismo trabajo, una sola vez

Si en el paso 5 dices `listo, procesa` sin `continúa`, Jarvis solo lee el pedido: la pregunta vigente
tiene que existir para esta época.

## El guion de demostración

```powershell
pnpm exec vitest run apps/cli/test/simulate.test.ts
```

Ejecuta los guiones de `test/e2e/escenarios/` y exige que la salida sea idéntica a su archivo
`.esperado.txt`: `borrador-basico` (el borrador por partes) y `entrega-ambigua` (la entrega del martes 15 o 22,
«sí, guárdalo» repetido, un guardado que se pierde tras crearse, un reinicio antes de guardar y un evento
borrado). Para ver esa salida:

```powershell
pnpm --silent jarvis simulate --script test/e2e/escenarios/borrador-basico.txt
pnpm --silent jarvis simulate --script test/e2e/escenarios/entrega-ambigua.txt
```

Sin `--silent`, `pnpm` añade líneas de encabezado. No redirijas la salida con `>` en Windows
PowerShell 5.1: la guarda en UTF-16 y compararla con el archivo esperado fallaría aunque el contenido
sea igual.

## Listar el calendario desde otro proceso

`jarvis calendar list` lista el calendario simulado. **Cada proceso empieza con su propio calendario**: sin
`--db`, el calendario vive solo en la memoria de ese proceso y empieza vacío, así que una segunda ejecución
no ve los eventos de la primera.

```powershell
pnpm jarvis calendar list                         # sin eventos: memoria vacía, nada compartido
```

Para crear en un proceso y listar en otro, usa **la misma base** en los dos (solo Windows; necesita la clave
maestra, ver más abajo):

```powershell
pnpm jarvis simulate --db data\simulador.db      # agrega una entrega, «sí, guárdalo», /salir
pnpm jarvis calendar list --db data\simulador.db # Calendario simulado «Jarvis Pruebas»: 1 evento.
```

Con `--db`, el calendario se guarda junto a la base en `data\simulador.db.calendario`, cifrado con la misma
clave y ligado a la instalación; un archivo alterado o de otra clave se rechaza (código 1). Solo se espera un
escritor a la vez. Dentro de una misma sesión, `/calendario` lista los eventos sin salir del simulador.

## Almacenamiento persistente (solo Windows, a mano)

Por defecto el simulador usa memoria y una clave que desaparece al terminar. Para probar SQLite
cifrado con la clave de Windows:

```powershell
pnpm jarvis keys init --backend dpapi        # crea la clave en el Administrador de credenciales
pnpm jarvis doctor                           # debe mostrar: ok clave: presente en el Administrador…
pnpm jarvis simulate --db data\simulador.db
```

Escribe algo, sal con `/salir`, vuelve a ejecutar el mismo comando y di `continúa`: el borrador se
recupera. `keys init` no sobrescribe una clave existente, ni siquiera si lo ejecutas dos veces a la vez: la
creación se hace bajo un bloqueo (un archivo `jarvis-clave-maestra.lock` en tu carpeta temporal) y la
segunda ejecución espera y respeta la clave de la primera. Para olvidarla, borra la credencial
`clave-maestra.jarvis` en el Administrador de credenciales de Windows; los datos cifrados quedan
ilegibles. La carpeta `data/` no se versiona.

### Si `keys init` dice que el bloqueo sigue ahí

El bloqueo existe solo unos milisegundos mientras se crea la clave. Si otra ejecución lo tiene,
`keys init` espera hasta 10 s; pasado ese tiempo falla con «otra ejecución de keys init sigue en curso
o quedó un bloqueo abandonado» y la ruta del archivo. En ese caso **no toca ni el archivo ni la
credencial**: Jarvis no intenta recuperar un bloqueo por su cuenta, porque no puede saber con
seguridad que nadie lo esté usando. Casi siempre significa que una ejecución anterior se cerró a la
fuerza (cerraste la ventana o apagaste el equipo en ese instante). Para retirarlo:

1. Cierra todas las ejecuciones de `keys init` y comprueba que no queda ninguna. Este comando no debe
   mostrar nada:

   ```powershell
   Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -match 'keys init'
   ```

2. Borra el archivo. La ruta exacta viene en el mensaje de error; normalmente es esta:

   ```powershell
   Remove-Item "$env:TEMP\jarvis-clave-maestra.lock"
   ```

3. Vuelve a ejecutar `pnpm jarvis keys init --backend dpapi`.

Borrar el archivo no cambia la clave: solo hace falta para que dos ejecuciones no creen la clave a la
vez. No lo borres mientras haya un `keys init` en marcha: si lo hicieras, dos ejecuciones podrían
volver a crear la clave a la vez, que es lo que el bloqueo evita.

`keys init` comprueba, con `cmdkey`, que la credencial figura de verdad en el almacén de Windows y no
en uno en memoria de la librería. Si no, la retira y falla. Estas dos comprobaciones nunca se ejecutan
en el CI.

Con `JARVIS_SIN_ALMACEN_DEL_SISTEMA=1` el almacén real queda desactivado, y `--db` y
`keys init --backend dpapi` fallan con «clave maestra no disponible».
