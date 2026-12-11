# ADR-0009 · Selección de proveedor y cola de trabajos de IA simulada (PR-6)

**Estado:** aceptada

## Contexto

El [encargo de PR-6](../encargos/PR-6.md) sustituye la selección automática del proveedor ficticio por
una elección explícita del borrador y completa el motor de trabajos (plan §4.2–§4.4, §5.4–§5.4.1, §8.9).
Todo funciona con una IA **simulada**: sin red, sin cuentas y sin ninguna vía real. Las repreguntas, las
respuestas del modelo, los resúmenes y los tipos de encargo son del PR-7; el runner aislado, del PR-8.

## Decisiones

1. **Nada se elige por su cuenta.** Un borrador nuevo nace sin proveedor. «Listo, procesa» sin una
   elección pregunta «¿Con cuál lo hago?» mostrando solo las vías **habilitadas**, aunque haya una sola.
   Sin ninguna habilitada dice «Ninguna IA está habilitada» y conserva el borrador.
2. **Una mención no es una elección.** El plan (§4.4) detecta «con / usando / en + proveedor», pero un
   nombre dentro de un dictado («el informe compara a claude y a gemini», «la reunión es con Claudia»)
   es contenido. La regla, cerrada y por **palabras completas** (nunca por prefijos):
   - **Turno completo.** Todo el turno es «\[introducción\] \[nombre\]»: «con claude», «usa gemini»,
     «usando chat g p t», «hazlo con codex», «prefiero usar claude». Es una orden de proveedor y cambia la
     elección. El nombre **solo** («claude») cuenta únicamente justo después de preguntar «¿con cuál?».
   - **Dentro de un dictado.** La frase **empieza o termina** con «con / usando / utilizando / usa /
     utiliza / usar / en» y el nombre («haz un plan para la mudanza con gemini»). Una mención en medio de
     la frase no elige. El plan §4.4 pone este caso como ejemplo («Anotado; lo haré con Gemini…»).
   - **Dos proveedores en el mismo dictado** son una mención ambigua: se pide aclaración, se conserva el
     fragmento y no se cambia nada. Un dictado que nombra a un proveedor distinto del ya elegido tampoco
     lo cambia: solo una orden de turno completo lo hace.
   - Los alias son los que Alexa suele transcribir («chat gpt», «chat g p t», «codex» → ChatGPT). Su
     calibración con el Echo (§4.7) es del PR que habilite una vía real.
   - **Por qué es seguro equivocarse.** Una elección solo puede elegir: la dice Jarvis en voz alta con
     el perfil y exige después otra pregunta «¿algo más?» y un «listo, procesa». Un falso positivo en el
     dictado se corrige con «con claude» y nunca envía nada.
3. **Una vía mencionada pero deshabilitada** («con gemini» sin Gemini) responde «Gemini no está
   habilitado. ¿Lo hago con Claude o lo dejo pendiente?», conserva el borrador y no cambia la elección.
   «Déjalo pendiente» equivale a «cancela»: cierra la escucha y conserva el borrador.
4. **Perfil.** Se usa el primero de `profiles` de la vía. El cambio de cuenta (§6.3) no se implementa
   aquí: ninguna vía real puede habilitarse hasta el PR-8.
5. **La IA simulada es la única vía activable.** `testing.fakeAi: { enabled, delaySec }` en la
   configuración la habilita; está apagada por omisión y no hace falta en la configuración operativa.
   Se presenta siempre como «IA simulada» (id `fake`, perfil `demo`) y la configuración de ejemplo
   arranca con todas las vías deshabilitadas. `config/demo.config.yaml` la habilita. La regla de
   `enabled: true` en las vías reales no cambia: se rechaza hasta el PR-8.
6. **Escenarios.** `borrador-basico` y `entrega-ambigua` cambian de expectativa por el comportamiento de
   PR-6: el encabezado y los nombres (la IA es «IA simulada», no «Proveedor ficticio»), el texto de
   envío («Enviado a IA simulada…») y un paso nuevo, «con ia simulada», antes de cada «listo, procesa».
   El resto del diálogo no cambia.
7. **A qué queda ligada la autorización.** Después de elegir, Jarvis dice la vía y el perfil y vuelve a
   preguntar «¿algo más?». Esa pregunta lleva la **versión** del borrador, la **sesión**, la **época**, la
   vía y el perfil (`providerKey`) y vale 5 minutos. Solo un «listo, procesa» que la encuentra intacta crea
   el trabajo, que fija versión, vía y perfil en la clave de idempotencia. Un cambio de elección es un
   cambio de versión y deja atrás la pregunta anterior. Un pedido que espera confirmación se cancela si se
   cambia de vía (se avisa); un pedido ya enviado no cambia de vía.
8. **Una vía que se deshabilita antes de ejecutar.** El pedido queda en `requiere_confirmacion` con el
   código `proveedor_deshabilitado`: es un estado explícito que se anuncia al abrir la sesión y se repite
   al retomarlo. No se añadió un estado nuevo: el plan fija la lista de estados del trabajo (§4.3) y así
   el esquema SQL no cambia. Se comprueba al tomar el trabajo (antes de consumir la autorización) y en el
   mantenimiento cada 5 s. Nunca se envía a otra vía, aunque haya otra habilitada. Si la vía se vuelve a
   habilitar, «continúa» lee vía, perfil y el inicio del texto y «listo, procesa» reutiliza el mismo
   trabajo y la misma clave.
9. **Perfil.** Recuperar o reintentar conserva el perfil del pedido; un perfil que ya no está en la
   lista cuenta como una vía deshabilitada.
10. **Cola serial.** Se reutiliza la toma atómica y el `lease_token`: `#claim` no toma un trabajo si hay
    otro `ejecutando` en la cola local (de cualquier persona), consume la autorización en la misma
    transacción y solo entonces entrega la solicitud al ejecutor. Por eso varios despachos a la vez
    nunca duplican un envío. Un resultado que llega con otro lease, después de una interrupción o de un
    cambio de época se descarta y queda anotado como `resultado_tardio`.
11. **Alexa no espera al ejecutor.** El gateway lanza `despachar` sin esperarlo; el turno solo espera al
    calendario (con su plazo de 2,5 s). `settled()` espera lo ya lanzado (pruebas). Un fallo del
    almacenamiento en ese despacho no tumba el proceso: el mantenimiento de 5 s lo reintenta.
12. **«¿Cómo va mi pedido?»** es una orden de turno completo, **solo lectura**: informa el estado del
    último pedido de la persona que pregunta (en cola, en curso, terminado, fallido, sin cupo,
    interrumpido, esperando confirmación, detenido por vía deshabilitada, cancelado). No revela el texto
    dictado y, como no cambia nada, se atiende aunque llegue con más de 6 s de retraso. Leer el resumen
    del resultado es del PR-7.
13. **IA simulada.** `@jarvis/ai-fake` simula la demora, el final (`hecho`, `fallido`, `cupo_agotado`),
    la excepción y la ejecución colgada (una desconexión a mitad de un envío). Hace de espía: guarda
    quién, qué clave, qué intento y cuántos caracteres, nunca el texto. En el gateway la demora usa el
    tiempo real (`testing.fakeAi.delaySec`); en el simulador usa el tiempo simulado (`/demora`), de modo
    que los guiones son reproducibles. Con `testing.fakeAi` activo el gateway avisa al arrancar.
14. **Validez de un pedido sin enviar.** No se añadió lógica nueva al motor de épocas (PR-2): el bloque 4
    la fija con pruebas sobre un proveedor elegido. Un reinicio, una suspensión de más de 30 s, dos fallos
    de red en 60 s o 15 min en cola dejan el pedido en `requiere_confirmacion`; al abrir la sesión se
    anuncia sin leer el texto; «continúa» lee proveedor, perfil y el inicio (600 caracteres como máximo)
    y pregunta «¿Lo envío?»; solo el «listo, procesa» siguiente lo autoriza, sobre el mismo trabajo y la
    misma clave. Si el borrador cambia antes, el trabajo viejo se cancela y el nuevo pide su propia
    autorización. Un envío que pudo haber salido queda `interrumpido`: «listo, procesa» no lo reenvía; hace
    falta «reintenta» (intento nuevo, clave nueva, mismo perfil) y una confirmación nueva. El resultado del
    envío anterior, cuando llega, se descarta y se anota.
15. **Simulador y guía.** El simulador usa el mismo ejecutor y el mismo despacho sin esperar que el
    gateway (`/demora`, `/colgar`, `/liberar`); la demora corre con el tiempo simulado, así que el guion
    `trabajos-ia` es reproducible bit a bit y los dos guiones anteriores no cambian de salida con la demora 0. Cada ejecución es una línea «ejecutor de prueba: solicitud N …» y `/estado` cuenta los envíos.
    Desde el Echo se recorre el mismo diálogo en una instalación de prueba con
    `testing.fakeAi: { enabled: true, delaySec: 60 }` (`docs/setup/echo-real.md`, paso 8; la demora retrasa el
    resultado de un trabajo ya empezado, no su salida); sin esa clave
    el gateway no ofrece ninguna IA y lo dice.
16. **Aclarar el proveedor bloquea el envío.** Cuando una mención deshabilitada, ambigua o contradictoria
    obliga a aclarar, el borrador abierto suelta su elección anterior (`provider: null`, versión nueva) y
    pregunta «¿con cuál?». Como la pregunta puede vencer, cambiar de sesión o ser sustituida por un
    fragmento nuevo, el bloqueo no depende de ella: sin elección, «listo, procesa» solo vuelve a preguntar.
    Solo una elección explícita («con …») y una confirmación posterior crean el trabajo.

17. **La aclaración también bloquea un pedido que espera confirmación.** Un pedido en
    `requiere_confirmacion` conserva su proveedor (es el mismo trabajo y la misma clave), así que no se
    puede soltar la elección como en un borrador abierto. En su lugar queda marcado con el código
    `proveedor_sin_aclarar`, que sobrevive a la pregunta, a la sesión y a la época. Mientras esté, ni
    «continúa» ni «¿qué entendiste?» ni «listo, procesa» ni «reintenta» lo leen, lo confirman o lo
    sustituyen: solo preguntan «¿con cuál?». «Con IA simulada» (la misma vía) quita la marca, lee el
    pedido y pregunta «¿lo envío?»; el «listo, procesa» siguiente lo envía una vez, con el mismo trabajo y
    la misma clave. Elegir otra vía habilitada cancela el pedido y pide una confirmación propia. Al abrir
    la skill y en «¿cómo va mi pedido?» se dice que espera la aclaración.

## Consecuencias

- Los guiones anteriores incorporan un paso explícito de elección; a cambio, ningún trabajo puede existir
  sin una elección que la persona oyó en voz alta.
- Una vía real se añadirá en el PR-8 solo con su puerta de verificación; el catálogo y la selección ya no
  cambian.
- El ejecutor real del PR-7 y el runner del PR-8 reutilizan el puerto `Executor`, la toma atómica y las
  reglas de épocas tal como están.
