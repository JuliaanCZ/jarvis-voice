# ADR-0003 · Puerta de verificación antes de habilitar una vía de IA

**Estado:** aceptada

## Contexto

Parte de las condiciones de las suscripciones se leyó mediante resúmenes. Habilitar una vía sobre un
hecho no confirmado puede incumplir sus términos o generar cargos (plan §6.1.1).

## Decisión

Cada vía pasa su propia puerta, firmada por la persona:

1. `docs/verificaciones/<vía>.md` con citas textuales, URL y fecha: si el uso está permitido, qué pasa
   al agotar la cuota y cómo se apaga todo cobro, dónde viven las credenciales y qué datos retiene el
   proveedor.
2. Observaciones locales sin gastar cupo.
3. Resultado `viable`, `no viable` o `dudoso`. `dudoso` cuenta como `no viable`.
4. La configuración solo admite `enabled: true` con ese registro vigente (menos de 90 días) y la misma
   versión fijada.

## Consecuencias

- Hasta PR-8, cualquier `enabled: true` se rechaza.
- Si ninguna vía pasa, el producto sigue funcionando sin IA.
