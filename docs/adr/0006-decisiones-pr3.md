# ADR-0006 · Decisiones de PR-3

**Estado:** aceptado

## Contexto

El [encargo de PR-3](../encargos/PR-3.md) añade la captura guiada de eventos, el calendario simulado y
la cola de acciones. Hay puntos del plan que admiten más de una lectura, y algunas piezas necesitan
una decisión de diseño que no estaba escrita.

## Decisiones

1. **La lectura se consume al confirmar.** «Sí, guárdalo» comprueba la lectura exacta (versión, huella
   de la lista, sesión, época y 5 minutos) y, en la **misma transacción**, crea la propuesta, su
   aprobación de un solo uso y la acción pendiente. Una confirmación repetida, aunque llegue a la vez,
   ve la captura ya cerrada y responde «Eso ya quedó guardado», sin crear nada.
2. **La aprobación se consume al reclamar la acción**, no al llamar al calendario. La transacción que
   marca la acción `en_vuelo` evalúa `puedeEjecutar()` y consume la aprobación; la llamada al calendario
   va fuera de ella y su resultado se registra en otra. Una caída entre las dos deja la acción
   `en_vuelo`, y la reconciliación la resuelve mirando el calendario, nunca repitiendo a ciegas.
3. **Reintentos con la aprobación ya consumida.** Cada aprobación da **tres intentos en total**, el
   primero incluido (no «tres reintentos»): `attempts` cuenta cada reclamo y vuelve a 0 con una
   aprobación nueva. Entre un intento y el siguiente hay una espera exponencial (1 s tras el primero,
   2 s tras el segundo). Tras el tercero, la acción queda `incierta` sin más intentos y la
   reconciliación decide qué pasó. Un reintento no necesita otra aprobación, pero solo ocurre mientras
   la misma aprobación siga vigente **y** en la misma época, y siempre empieza consultando el
   calendario por el ID. Si no se cumple, la acción pasa por la reconciliación y, si el evento no
   existe, a `requiere_aprobacion`.
   **La autorización se vuelve a comprobar justo antes de escribir.** La consulta al calendario es
   asíncrona y puede tardar, así que después de ella (y de cualquier otra espera) la cola lee de nuevo
   el reloj y la época, inmediatamente antes de `insert`. Si la época cambió, o la aprobación perdió
   vigencia, la acción pasa a `requiere_aprobacion` (`cambio_de_epoca` o `vencida`) y no se llama al
   calendario: hace falta otra confirmación sobre la misma propuesta, la misma acción y el mismo ID.
4. **ID de evento:** `jv` + base32hex de los 160 primeros bits de `HMAC(clave de instalación, id de
propuesta)` (34 caracteres, alfabeto `0-9a-v` en minúsculas). Una propuesta tiene **una sola
   acción** y un solo ID durante toda su vida: la reaprobación reutiliza la acción.
5. **La reconciliación solo lee.** Al empezar el procesamiento verifica las acciones pendientes de otra
   época y las `en_vuelo` o `incierta` de otra época o sin reintentos restantes. Mismo `jv_hash`: `hecha`.
   Cancelado: `cancelada_por_usuario`, nunca se recrea. No existe: `requiere_aprobacion`. ID de otro
   contenido: `fallida`. Si el calendario no responde, no se concluye nada. El estado solo cambia si
   nadie lo cambió mientras se consultaba.
6. **Reaprobación por voz.** Al abrir la sesión, Jarvis vuelve a leer lo que no llegó al calendario
   (como elementos «fijos» de una captura: su contenido no se edita) y no guarda nada solo. Solo un
   «sí, guárdalo» en esa sesión y época crea una aprobación nueva sobre la misma propuesta. Descartar
   lo ofrecido deja la acción `fallida` con el código `descartada` y no se vuelve a ofrecer.
7. **Duplicados semánticos antes de la lectura.** `jv_dedupe` es un HMAC de tipo, título normalizado e
   inicio en UTC. La consulta al calendario es asíncrona y los turnos son transacciones síncronas, así
   que el turno lanza `NeedsLookup`, se deshace, se consulta fuera de la transacción y se repite. Si la
   consulta falla, se sigue con lo que Jarvis ya conoce.
8. **Retención.** Capturas abiertas: 72 h sin actividad (pierden sus elementos); cerradas o
   descartadas: 24 h y se borran. Propuestas: el contenido se retira a los 30 días y se conserva el
   hash. Aprobaciones: se borran a los 30 días (por eso `actions.approval_id` no es una clave foránea).
9. **Esquema.** Dos migraciones nuevas sin tocar `0001_init.sql`: `0002_captura.sql` (capturas,
   propuestas, aprobaciones y `audit_log.proposal_id`) y `0003_acciones.sql` (acciones). Una base del
   PR-2 se abre conservando sus borradores; hay pruebas desde la versión 1 y desde la 2. El contenido
   dictado (títulos y expresiones de fecha) vive solo cifrado, con AAD de instalación, tabla, columna
   e ID.
10. **Calendario simulado compartido entre procesos.** Con `--db <ruta>`, el estado se guarda en
    `<ruta>.calendario`, cifrado con la misma clave, y lo comparten `simulate` y `calendar list`. Sin
    `--db` vive solo en la memoria del proceso. No hay bloqueo: se espera un solo escritor a la vez, lo
    que basta para una demostración y no se debe usar en otro contexto.
11. **Las inyecciones de fallos** (`after_insert`, `timeout`, `network_down`) solo existen en
    `calendar-fake`, y el simulador las expone con `/calendario-falla`. La configuración de
    producción no puede activarlas.

## Consecuencias

- El núcleo conoce el calendario solo por `CalendarPort`; Google (PR-5) tendrá que pasar la misma
  batería de contrato (`core/test/calendar-contract.ts`).
- «Una confirmación vieja no produce escrituras al reconectar» es una propiedad estructural: la
  reconciliación no escribe y la cola exige época y vigencia al reclamar y otra vez justo antes de
  escribir.
- Una aprobación consumida y una acción `incierta` conviven: la acción es la que sabe si hay que
  insistir, y la aprobación solo prueba que alguien autorizó ese contenido.
- Eliminar o editar eventos (PR-10) necesitará el `etag` aprobado; el puerto ya lo devuelve.
- El almacenamiento compartido del simulador no es un modelo de concurrencia.
