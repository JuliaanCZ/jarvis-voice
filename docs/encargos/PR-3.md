# Encargo PR‑3 · Captura guiada y calendario simulado

## 1. Objetivo y límites

Parte de `main` con el PR‑2 integrado y trabaja en `feat/3-captura-guiada`. Sigue las secciones 4.5, 4.6, 5.4, 5.4.1, 8.9 y el bloque PR‑3 de [PLAN.md](../PLAN.md). Al terminar, una persona debe poder registrar una entrega, una prueba o un bloque de estudio desde el simulador y ver el resultado en un calendario ficticio.

Reutiliza la API de turnos, el reloj y las épocas del PR‑2. Este PR funciona con datos ficticios y sin cuentas. Alexa, Google Calendar real, edición y borrado de eventos, bandeja e IA quedan para sus bloques respectivos. Mantén el flujo de borradores del PR‑2 y su guion de demostración.

## 2. Demostración que debe quedar lista

Usa un reloj fijo en el **lunes 14 de diciembre de 2026** y la zona `America/Guayaquil` como dato de prueba. El diálogo debe reproducir este comportamiento:

1. «Agrega una entrega». Jarvis pregunta el título y luego el vencimiento.
2. «El próximo martes a las 8». Jarvis pregunta si es el martes **15 o 22 de diciembre** y, después, si son las **8 de la mañana o de la noche**.
3. Elige «el 22» y «de la noche». Jarvis lee el título, el tipo, la fecha exacta, las **20:00**, la zona y el calendario simulado antes de preguntar si lo guarda.
4. «Sí, guárdalo» crea un evento. Si la confirmación se repite, el listado conserva un solo evento.

Deja un guion `test/e2e/escenarios/entrega-ambigua.txt` y su salida esperada. El guion debe listar el evento desde la misma sesión de simulación. También implementa `jarvis calendar list` para el backend simulado. Documenta cómo crear y listar con el mismo almacenamiento cuando se ejecutan comandos en procesos distintos. Una segunda ejecución con un almacén en memoria vacío no comparte los eventos de la primera.

## 3. Implementación

- **Fechas.** Implementa el resolutor determinista de §4.6 con Luxon y la zona de la instalación. Usa el reloj inyectable. Conserva la expresión original para aclaraciones y deja que el usuario resuelva las fechas pasadas, los días ambiguos, las horas sin franja y las horas inexistentes o repetidas por horario de verano. No deduzcas una hora de vencimiento ausente.
- **Captura y propuesta.** Una entrega requiere título y vencimiento. Una prueba o un bloque de estudio requiere título, fecha, hora y duración. Un bloque puede vincularse a una entrega. Mantén separados los elementos incompletos de los que ya se pueden confirmar. Genera una propuesta canónica con `payload_hash` y `jv_dedupe`. Comprueba duplicados semánticos antes de ofrecer el guardado.
- **Confirmación.** «Sí, guárdalo» se aplica solo a la propuesta exacta que Jarvis leyó, durante cinco minutos y en la misma sesión y época. Una edición, un cambio de época, una respuesta tardía o una confirmación ya consumida invalidan la operación correspondiente. Liga el consumo de la autorización y el registro de la acción pendiente en una misma transacción.
- **Calendario simulado.** Implementa `CalendarPort` y `calendar-fake` con búsqueda por ID y por `jv_dedupe`, `etag`, eventos `cancelled` y conflicto `409` por ID repetido. Las inyecciones `after_insert`, `timeout` y `network_down` se limitan a la demo y las pruebas.
- **Cola de acciones y reconciliación.** Genera un ID de evento determinista en base32hex con prefijo `jv` a partir de la propuesta y una clave de la instalación. Un reintento dentro de la misma autorización vigente y época reutiliza el ID. Tras un fallo incierto o un cambio de época, consulta primero el calendario simulado. Si el evento coincide, marca la acción como hecha. Si falta, solicita otra aprobación sobre la misma propuesta e ID. Un evento cancelado nunca se recrea automáticamente. Una confirmación vieja no produce escrituras al reconectar.
- **Persistencia y límites.** Si el cambio requiere modificar el esquema, agrega una migración posterior a `0001_init.sql` y prueba que una base del PR‑2 se pueda abrir conservando sus borradores. Mantén el cifrado, el aislamiento por instalación y los registros sin texto dictado. Las pruebas del núcleo se ejecutan sin red.

## 4. Orden de commits

1. Resolutor de fechas y formateo de la lectura.
2. Tabla de al menos 120 casos con reloj fijo.
3. Tipos de evento, propuestas y confirmación de la lectura exacta.
4. Captura guiada en la API de turnos.
5. `CalendarPort` y calendario simulado con pruebas de contrato.
6. Cola de acciones e IDs deterministas.
7. Reconciliación por época y casos de fallo.
8. CLI y guion de entrega ambigua.
9. Guía de la demo, ADR si cambia una decisión y modelo de amenazas si cambia un límite de confianza.

Cada commit debe pasar `pnpm verify`. Conserva los nombres de los cuatro checks requeridos: `verify`, `verify-windows`, `secrets` y `deps`.

## 5. Pruebas de aceptación y entrega

- La tabla de fechas cubre fin de año, expresiones relativas, «próximo martes» desde cada día de la semana, horas de 1 a 11 sin franja, medianoche y cambios de horario en `America/New_York`.
- SEC-CONF-04/05 comprueba que se rechaza la confirmación sin lectura, vencida o para contenido que cambió.
- SEC-RET-01/02/04/07 comprueba un fallo tras insertar, reconciliación sin evento, cambio de época, reutilización del ID y evento cancelado. La caída de red deja la acción pendiente de una nueva aprobación cuando corresponde.
- Confirma que repetir «sí, guárdalo», incluso con solicitudes concurrentes, deja un solo evento. Un espía comprueba cero llamadas a IA.
- Ejecuta `pnpm verify`, `pnpm test:coverage` y `pnpm secrets:scan`. Reproduce el guion de entrega ambigua y vuelve a probar el del PR‑2. Registra el estado del CI en Ubuntu y Windows cuando se abra el PR.

Deja la rama local para revisión. Entrega los commits, las pruebas, los casos pendientes de verificar y el comando exacto para repetir la demo. Termina en el PR‑3.
