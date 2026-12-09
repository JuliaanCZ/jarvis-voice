# ADR-0007 · Decisiones de PR-4

**Estado:** aceptado

## Contexto

El [encargo de PR-4](../encargos/PR-4.md) conecta un Echo real con el núcleo: el adaptador de Alexa, el
gateway local, el emparejamiento y la calibración de frases. Esta decisión recoge lo que el plan no
fijaba o lo que la implementación obligó a precisar.

## Decisiones

1. **Dos modos de arranque, con composiciones distintas.** `jarvis gateway` es el modo operativo y
   `jarvis calibrate start` es el modo temporal de arranque. No son una bandera dentro del mismo camino:
   - El **operativo** valida la configuración con `--strict` (todas las frases de control calibradas),
     exige una base persistente y construye el núcleo completo: tiempo de ejecución, cola de acciones,
     calendario simulado y ejecutor ficticio.
   - El de **arranque** mantiene las verificaciones de identidad (firma, tiempo, ID de skill y lista de
     identidades), permite **emparejar** y **medir frases**, y dura 15 minutos. No construye el núcleo:
     el `turno` que recibe el servicio rechaza siempre y no se carga el calendario, de modo que un
     error de programación no puede crear un trabajo ni guardar un evento. Es el único modo que escribe
     `calibration.json`.
     La transición es explícita: calibrar, comprobar con `jarvis config validate --strict` y arrancar el
     gateway operativo. Mientras haya una frase sin aprobar, el operativo no arranca.
2. **El gateway no admite `mode: demo`.** La validación omite las comprobaciones de preparación (ID de
   skill, instalación propia y calibración) en modo demostración; aceptar tráfico real con esa
   configuración se saltaría justo lo que `--strict` debe garantizar. `pair` y `calibrate` tampoco la
   admiten.
3. **Dos ventanas de tiempo distintas.** La **autenticidad** de la solicitud (150 s, el máximo que
   permite Amazon) la comprueba el verificador oficial y además se rechaza una fecha futura de más de
   150 s. La regla de **6 s** para solicitudes con efecto es del núcleo y usa la marca de tiempo de la
   solicitud: una de 100 s es auténtica pero no puede crear trabajos ni guardar eventos.
4. **Orden de las comprobaciones y códigos de respuesta.** Primero las que decide el gateway sin
   confiar en la solicitud, y después las de la verificación de Alexa. Cada rechazo deja un único motivo
   enumerado en el registro, nunca el cuerpo.
   - **Gateway** (ruta y método, sin leer el cuerpo → tamaño → tasa): responde `404` si la ruta no es
     `/alexa`, `405` con `Allow: POST` si el método no es `POST`, `413` si el cuerpo pasa de 64 KB y
     `429` con `Retry-After: 60` si se agota el límite de tasa. Un fallo interno responde `500`.
   - **Verificación de Alexa** (firma → forma → tiempo → ID de skill): todo rechazo responde `400` vacío,
     con el motivo `firma`, `forma`, `tiempo` o `skill_ajena`. Solo una skill ajena deja además un
     evento de auditoría con un código enumerado.
   - **Identidad:** no es un rechazo HTTP. Una solicitud auténtica de una persona sin emparejar recibe
     `200` con la respuesta hablada de quien nunca se emparejó (ver 5), de modo que el código no revela
     el estado del emparejamiento.
   - Ningún rechazo cambia estado, salvo el evento de auditoría de la skill ajena.
5. **Emparejamiento.** Una ventana abierta por `jarvis pair`: código de 4 dígitos de un solo uso,
   5 minutos de vida y 5 intentos fallidos como máximo (al quinto la ventana se cierra y ni el código
   correcto sirve). Solo se guarda la huella con clave del código. Un código incorrecto, vencido o ya
   consumido recibe la misma respuesta que quien nunca se emparejó, para que la voz no revele el estado
   de la ventana. Un dictado que no son cuatro dígitos no gasta intentos. Volver a emparejar una
   identidad revocada la reactiva con el mismo identificador.
6. **Calibración.** Los criterios del plan §4.7 se aplican sobre las **últimas** diez pruebas por
   distancia (una mala racha seguida de diez aciertos limpios aprueba), la **última** prueba de cada
   frase parecida y las últimas tres de dictado. Las frases parecidas obligatorias son las del plan
   para «listo, procesa»; para las demás, cada palabra suelta y el orden inverso. La activación la
   decide el intérprete del núcleo, no una copia. Los nombres de proveedor quedan para PR-6, cuando
   existan en la configuración. `calibration.json` guarda el texto normalizado que Alexa entregó en
   cada prueba (así lo pide §4.7); es un archivo local ignorado por Git y la única excepción a que no
   se guarde texto hablado fuera de la base cifrada.
7. **Límite de tasa global** de 60 solicitudes por minuto, con ventana deslizante, aplicado después de
   comprobar ruta, método y tamaño. Un flujo de solicitudes dirigidas a `POST /alexa` puede agotarlo y
   dejar sin servicio al Echo hasta que pase el minuto: se acepta porque el gateway no tiene otra
   forma de distinguir una solicitud falsa antes de verificar su firma, y es mejor negar servicio que
   gastar CPU verificando sin límite.
8. **Solo se escucha en 127.0.0.1.** El único archivo con un socket de escucha es
   `packages/gateway/src/listener.ts`; la dirección está fija en el código y la prueba de no-red lo
   comprueba, junto con que ningún otro archivo escucha.
9. **El verificador oficial sale a Internet.** `SkillRequestSignatureVerifier` descarga de
   `s3.amazonaws.com` la cadena de certificados de Amazon que indica la solicitud (con las comprobaciones
   de host, ruta y puerto del propio verificador). Es la única salida del gateway y viene de la
   dependencia oficial, no del código de Jarvis: la prueba de no-red revisa solo el código propio y las
   pruebas automáticas usan una firma simulada que existe únicamente en `packages/alexa/test`.
10. **`personId` solo se mide.** El servicio registra si Alexa lo entregó (D-6), sin exigirlo ni
    comparar con él. El resultado se anota en la prueba física.

## Resultados del Echo y puntos abiertos

- **Puerto 443 frente a 8443.** La documentación de Amazon para endpoints HTTPS indica el puerto 443,
  y el plan reserva el 443 de Tailscale a Serve (la bandeja, que llega en un PR posterior) y publica
  Alexa en 8443 [H-26]. La prueba física usó el 443 y funcionó. Queda pendiente comprobar si Amazon
  acepta el puerto 8443. La configuración sigue rechazando `funnelPort: 443`.
- **Ruta en Funnel.** La documentación de Tailscale no dice qué responde Funnel a las rutas que no
  coinciden con `--set-path`. Por eso el gateway rechaza todo salvo `POST /alexa` aunque Funnel
  limitara la ruta. El endpoint público respondió 404 a `GET /` y `GET /otra`, y 405 a `GET /alexa`.
- **Calibración real.** Las cuatro frases aprobaron la calibración en un Echo en `es-US`. Alexa no
  entregó `personId` durante el emparejamiento de esa prueba.
