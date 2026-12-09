# ADR-0004 · Épocas de ejecución

**Estado:** aceptada

## Contexto

Al volver de un reinicio, una suspensión o una desconexión, una orden autorizada antes podría
ejecutarse cuando la persona ya no la espera (plan §5.4.1).

## Decisión

- Empieza una época nueva al arrancar, al detectar una suspensión y al perder la red.
- Cada autorización guarda su época. Un único punto decide si puede ejecutarse.
- Al empezar una época, lo que estaba en curso se verifica contra el sistema destino, y lo pendiente
  pide confirmación nueva. Un pedido a la IA nunca se envía sin ella.
- Una solicitud de voz con más de 6 s de antigüedad no produce efectos.

## Consecuencias

- Tras un corte, la persona confirma de nuevo aunque haya pasado poco tiempo.
- Nada de esto está implementado en PR-1; empieza en PR-2.
