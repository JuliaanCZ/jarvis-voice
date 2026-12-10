# Encargo PR-5 · Google Calendar desde el Echo

## 1. Objetivo y alcance

Parte de `main` con el PR-4 integrado (`e4a4956`) y crea `feat/5-google-calendar`. Sigue `PLAN.md` §5.1, §5.4–§5.4.1, §8.9 y el bloque PR-5 de §13. El hito termina cuando una entrega, una prueba y un bloque de estudio dictados desde el Echo aparecen en el calendario secundario «Jarvis Pruebas» después de la confirmación por voz.

Mantén el calendario simulado como opción para las instalaciones y pruebas que lo usan. Al seleccionar Google, las acciones se ligan al calendario exacto que creó Jarvis. El cambio de backend o de autorización no migra eventos de la demo, no cambia el destino de acciones pendientes y no permite guardados silenciosos en el simulado. Quedan fuera la edición y eliminación de eventos, la bandeja, los proveedores de IA y el modo nube.

## 2. Bloques de implementación

1. **Adaptador.** Implementa `packages/calendar-google` detrás de `CalendarPort`. Usa el ID de evento determinista del outbox, `etag`, estados confirmados y cancelados, búsqueda paginada y `extendedProperties.private` para las huellas de Jarvis. Conserva fechas, zonas, colores, disponibilidad y recordatorios ya definidos. Distingue ausencia confirmada, evento cancelado, conflicto y fallo de red o respuesta incierta. Comprueba los códigos y estados documentados por Google antes de mapearlos. Si una lectura no permite determinar si se escribió, conserva la incertidumbre.
2. **OAuth de escritorio.** Implementa `jarvis google login` con el navegador del sistema, PKCE `S256`, `state` de un solo uso, caducidad y callback temporal en un puerto dinámico de `127.0.0.1`. Solicita exclusivamente `https://www.googleapis.com/auth/calendar.app.created` y comprueba el ámbito concedido antes de guardar el acceso. El callback no usa Funnel. Usa un cliente OAuth de escritorio de la instalación. Si Google devuelve un error que exige autorización nueva, detén la integración y presenta ese estado.
3. **Persistencia y destino.** Protege el token de actualización con el almacenamiento cifrado y la clave local existente. Excluye las credenciales del cliente, tokens, códigos de autorización, URLs de callback completas y texto dictado de los registros y del repositorio. Guarda el ID del calendario secundario por instalación y reutilízalo. Comprueba que sigue accesible con el ámbito mínimo. Evita duplicar el calendario ante logins concurrentes o un resultado incierto al crearlo. Si se pierde el resultado de la creación o cambia la identidad autorizada, pide una resolución explícita antes de crear otro calendario o asociar uno existente.
4. **CLI y gateway.** Implementa `jarvis google status` y `jarvis google revoke`, y amplía `doctor` para detectar acceso ausente o revocado y advertir de la expiración del modo Testing. `revoke` deshabilita el acceso local y gestiona la revocación de Google, con estados claros si falla la red. Conserva el calendario y los eventos. Con `calendar.backend: google`, el gateway y `calendar list` deben usar el destino vinculado. No aceptes un ID de calendario arbitrario desde voz y no uses el calendario principal. Conserva las verificaciones del PR-4 de firma, identidad, calibración y antigüedad de la solicitud.
5. **Tiempo, reconciliación y documentación.** Limita la operación de Calendar en la respuesta de Alexa a 2,5 s. La renovación del token, las consultas y otros intentos de red no deben dar permiso para escribir tras un cambio de época o una aprobación vencida. Una escritura con resultado incierto se reconcilia con el mismo ID antes de cualquier nuevo intento. Si el evento existe y coincide, se registra como hecho. Si se confirma que no ocurrió y la autorización ya no vale, exige otra confirmación sobre el mismo evento. Un evento cancelado no se recrea automáticamente. Escribe la guía de Google para una cuenta personal, con **Personal** como opción documentada y **External / Testing** si no está disponible. Deja el comportamiento real observado en un ADR cuando el plan requiera una precisión.

## 3. Pruebas automatizadas

- Ejecuta las pruebas de contrato de `CalendarPort` contra el adaptador con transporte simulado. Cubre paginación, cancelación, conflictos, errores inciertos, pérdida de respuesta después de insertar y renovación de credenciales sin duplicar una escritura.
- Comprueba que la URL OAuth tiene exactamente un ámbito, que el callback acepta solo el `state` válido en la ventana activa, que los tokens se guardan cifrados y que los registros omiten credenciales y frases canario. Cubre revocación, expiración y cambios de destino con acciones pendientes.
- Prueba con reloj y transporte controlados que el límite de 2,5 s deja la acción incierta cuando corresponde, que un cambio de época impide cualquier escritura usando el permiso anterior y que la reaprobación usa la misma propuesta y el mismo ID.
- Conserva la demo sin red del PR-2 y PR-3 y la aceptación sintética del PR-4. Divide el trabajo en commits por bloque. Ejecuta `pnpm verify`, `pnpm test:coverage` y `pnpm secrets:scan`. Mantén `verify`, `verify-windows`, `secrets` y `deps`.

## 4. Prueba manual con el Echo y Google Calendar

1. Una vez lista la integración, la persona propietaria crea el proyecto y el cliente OAuth en Google, autoriza mediante `jarvis google login` y verifica que aparece el calendario secundario. La guía debe mostrar los comandos exactos y dónde guardar el archivo de cliente local. La suite automática usa credenciales y respuestas sintéticas.
2. Configura Google en la instalación local. Desde el Echo, guarda una entrega, una prueba y un bloque de estudio de ejemplo. Confirma que aparecen solo en «Jarvis Pruebas», con fecha, zona, duración y recordatorios esperados. Repite «sí, guárdalo» y verifica que una misma propuesta no aparece dos veces.
3. Comprueba la reconciliación tras una pérdida de conexión durante un guardado. Según lo que Google recibió, el resultado debe ser «guardado» o una nueva confirmación con el mismo ID. Usa la prueba controlada para las ventanas de tiempo que no se puedan reproducir de forma fiable con el Echo.
4. Ejecuta `jarvis google revoke`. Verifica que Jarvis informa la pérdida de acceso y que los eventos siguen visibles en Google Calendar. Anota qué casos se probaron realmente y cuáles quedaron pendientes.

Entrega la rama local, la lista de commits, las comprobaciones y la guía para la persona propietaria. Termina en PR-5.

## Referencias oficiales

- [Ámbitos de Google Calendar](https://developers.google.com/workspace/calendar/api/auth)
- [OAuth de escritorio y callback local](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Audiencia Personal y estado Testing](https://support.google.com/cloud/answer/15549945)
- [Calendarios secundarios y autorización para crearlos](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/insert)
