# ADR-0001 · Stack

**Estado:** aceptada

## Contexto

El mismo núcleo debe correr en una laptop con Node.js y en Cloudflare Workers, y otras personas deben
poder instalarlo (supuesto S-1 del plan).

## Decisión

- TypeScript estricto sobre Node.js 24, en un workspace de pnpm 10.
- zod para validar y `yaml` para la configuración; Vitest, ESLint y Prettier.
- Previstos para PR posteriores: Hono, Luxon, fast-check, los verificadores del SDK de Alexa,
  better-sqlite3, `@simplewebauthn/server` y `@napi-rs/keyring`.
- TypeScript 6.0 y no 7: `typescript-eslint` no admite TypeScript 7. Los tipos de Node siguen a la
  versión 24.

## Consecuencias

- Las versiones son exactas y el lockfile se versiona.
- Subir a TypeScript 7 espera a que `typescript-eslint` lo admita; Dependabot ignora esos saltos.
- Los paquetes se ejecutan desde el código fuente en desarrollo (condición `jarvis-source`) y desde
  `dist/` tras compilar.
