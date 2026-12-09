# ADR-0002 · Modos de despliegue y proveedores de IA

**Estado:** aceptada

## Contexto

Se quiere un modo local sin puertos abiertos y un modo nube de costo mínimo, sin cargos adicionales de
IA (plan §1 y §6.1).

## Decisión

- Núcleo propio con puertos y adaptadores, y el mismo esquema SQL en ambos modos.
- Modo local: la laptop atiende; Alexa llega por un puente sin almacenamiento y la bandeja solo por la
  red privada.
- Modo nube: Workers, D1 y Access. La IA por suscripción no se ejecuta en la nube.
- IA mediante las vías oficiales de cada suscripción. Sin claves API de pago, sin créditos y sin cambio
  automático de proveedor o de cuenta.
- Todas las vías empiezan deshabilitadas ([ADR-0003](0003-puerta-de-verificacion-ia.md)).
- El flujo básico (captura guiada, calendario, aprobaciones) funciona sin ninguna IA.

## Consecuencias

- `mode: cloud` se rechaza hasta PR-15.
- Con la laptop apagada no hay IA por suscripción.
- La configuración tiene hoy una sola entrada `openai`. Las dos vías de OpenAI del plan §6.1.2 (A2a y
  A2b) necesitarán entradas separadas antes de que cualquiera pueda habilitarse.
