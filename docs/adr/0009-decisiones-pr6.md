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
