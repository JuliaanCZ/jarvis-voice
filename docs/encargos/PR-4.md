# Encargo PR-4 · Echo real en español de Estados Unidos

## 1. Objetivo y alcance

Parte de `main` con el PR-3 integrado (`30f2f96`) y crea `feat/4-echo-real`. El hito termina cuando una persona puede abrir la skill de desarrollo desde un Echo en `es-US`, dictar por partes, retomar tras un silencio y guardar por voz un evento en el calendario simulado.

Usa la API de turnos y las reglas de autorización del núcleo. El adaptador traduce solicitudes y respuestas. El calendario del PR-3 permanece simulado y los trabajos de IA usan un ejecutor ficticio si se demuestra su envío. Google Calendar real corresponde al PR-5. Los proveedores de IA, la bandeja de Android, el puente Cloudflare y el modo nube quedan para sus PR respectivos.

## 2. Bloques de implementación

1. **Modelo de interacción.** Implementa `jarvis skill render` para generar un modelo `es-US` reproducible. Usa un solo slot `AMAZON.SearchQuery` por intent, con frases portadoras en los ejemplos de invocación y elicitación para continuar el dictado. Reutiliza la clasificación de texto del núcleo para las frases de control. Traduce la apertura, el dictado, la ayuda, la cancelación y el fin de sesión. Comprueba el escape de SSML y que el borrador se conserva al cerrar la sesión. La frase inicial de la demo es «Alexa, abre asistente Jarvis», sujeta a que la consola acepte ese nombre.
2. **Verificación y gateway.** Usa los verificadores oficiales de `ask-sdk-express-adapter` sobre el cuerpo original. Separa la ventana de autenticidad de Amazon de 150 segundos de la regla de Jarvis de 6 segundos para solicitudes con efecto. Verifica firma y tiempo, valida el ID de la skill y la identidad emparejada antes de invocar el núcleo. Evita efectos repetidos ante el mismo `requestId`, incluso si dos copias llegan a la vez. El gateway escucha en `127.0.0.1:7001`, solo acepta `POST /alexa`, limita el cuerpo a 64 KB y aplica límite de tasa. Evita registrar texto dictado, cuerpos, cabeceras sensibles y códigos de emparejamiento.
3. **Emparejamiento.** Implementa `jarvis pair` con una ventana explícita, código de cuatro dígitos de un solo uso y caducidad de cinco minutos. Durante esa ventana, una identidad desconocida puede completar únicamente el emparejamiento tras verificar la firma y el ID de skill. Limita los intentos, guarda la identidad permitida mediante su huella y documenta cómo revocarla y volver a emparejar. Comprueba que un código incorrecto, vencido o ya consumido no autoriza nada.
4. **Calibración y arranque.** Implementa `jarvis calibrate` según el plan. El gateway operativo exige configuración válida con `--strict`. Resuelve el arranque inicial mediante un modo explícito y temporal que mantiene las verificaciones de identidad y permite únicamente emparejar y medir frases. En ese modo las frases no pueden guardar eventos ni crear trabajos. Conserva los resultados en el `calibration.json` local e ignorado por Git. Documenta la transición al arranque operativo y registra en un ADR cómo se separan ambos modos.
5. **Instalación y prueba humana.** Escribe una guía para crear la skill de desarrollo, configurar su endpoint HTTPS con Tailscale Funnel hacia `127.0.0.1:7001` y comprobar desde fuera que la única ruta operativa es `POST /alexa`. Incluye la forma de apagar Funnel. Si la versión instalada no permite limitar la ruta en el proxy, documenta lo observado y verifica que el gateway rechaza el resto. Usa ejemplos genéricos. La persona propietaria hará el inicio de sesión, habilitará el endpoint y realizará las pruebas con el Echo. Mantén en local los IDs reales, la URL del equipo, los resultados privados de calibración y las credenciales.

## 3. Verificación automatizada

- Ejecuta `SEC-ID-01..04`, `SEC-CONF-07` y las regresiones de frases de control completas con datos sintéticos, sin cuentas ni red. Comprueba las fronteras de 150 y 6 segundos, y verifica que una solicitud rechazada no cambia el estado. La validación simulada de firma debe quedar limitada a las pruebas.
- Cubre tamaño del cuerpo, ruta y método, límite de tasa, SSML, ausencia de texto dictado en registros, emparejamiento y modo de calibración sin efectos. Conserva los guiones del PR-2 y PR-3.
- Divide los bloques en commits que puedan verificarse por separado. Ejecuta `pnpm verify`, `pnpm test:coverage` y `pnpm secrets:scan`. Conserva los cuatro checks `verify`, `verify-windows`, `secrets` y `deps`.

## 4. Guion de aceptación en el Echo

1. Abre la skill desde el Echo, empareja el usuario y comprueba que la identidad emparejada sigue reconocida al reiniciar el gateway.
2. Dicta un borrador en varias partes. Deja que la sesión termine por silencio, vuelve a abrir la skill y retómalo. Comprueba que los fragmentos previos se conservan.
3. Con el ejecutor ficticio, confirma un pedido y repite «listo, procesa». Debe haber un solo envío ficticio. Prueba también «sí», «listo» y la frase de control dentro de un dictado. Ninguna de esas entradas autoriza por sí sola.
4. Agrega una entrega de ejemplo y responde a las aclaraciones de fecha y hora. Confirma la lectura exacta con «sí, guárdalo». Comprueba en el calendario simulado que existe un solo evento aunque se repita la confirmación.
5. Completa la calibración de las frases del plan. Cada frase debe lograr 10/10 a 1 m y 10/10 a 3 m, sin activaciones con frases parecidas ni dentro de un dictado. Registra si Alexa entrega `personId` en `es-US` y documenta el resultado de D-6 antes de exigirlo. Deja como pendientes explícitos los casos que no hayan podido probarse físicamente.

Entrega la rama local para revisión, el orden de los commits, las comprobaciones ejecutadas y los pasos exactos para la prueba humana. Termina en PR-4.

## Referencias oficiales

- [Alexa Skills Kit: servicio web y validación de solicitudes](https://www.developer.amazon.com/en-US/docs/alexa/custom-skills/host-a-custom-skill-as-a-web-service.html)
- [Alexa Skills Kit: tipos de slots](https://www.developer.amazon.com/en-IN/docs/alexa/custom-skills/slot-type-reference.html)
- [Tailscale Funnel: referencia del comando](https://tailscale.com/docs/reference/tailscale-cli/funnel)
