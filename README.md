# Jarvis

Asistente personal de voz para Amazon Echo (es-US): dictar encargos por partes, registrar entregas en
Google Calendar y, de forma opcional y verificada, usar la IA de tus propias suscripciones. Cada
persona instala el suyo con sus propias cuentas.

## Estado

**M1 · Núcleo sin cuentas (en curso).** Existen la validación de la configuración, el borrador por
partes, las épocas de ejecución, el almacenamiento cifrado y un simulador de terminal con un ejecutor
de prueba. Todavía **no** hay Alexa, Calendar ni IA, y ninguna vía de IA puede habilitarse.

## Requisitos

- Node.js 24
- pnpm 10.34.9 (sin instalación global: ver [desarrollo](docs/setup/desarrollo.md))
- git y `tar`
- No hace falta instalar Gitleaks: el proyecto lo descarga y verifica en `.tools/`.

## Primeros pasos

```sh
pnpm install
pnpm tools:fetch
pnpm verify
pnpm jarvis config validate --file config/jarvis.config.example.yaml
pnpm jarvis doctor
pnpm jarvis simulate
```

El simulador se explica en [la guía](docs/setup/simulador.md). Para probar con un Echo real (Amazon y
Tailscale), sigue [esta guía](docs/setup/echo-real.md).
Para guardar en Google Calendar desde el Echo, sigue [esta guía](docs/setup/google-calendar.md).

| Comando                                                   | Qué hace                               |
| --------------------------------------------------------- | -------------------------------------- |
| `pnpm verify`                                             | Formato, lint, tipos, pruebas y build  |
| `pnpm test:coverage`                                      | Pruebas con umbrales de cobertura      |
| `pnpm secrets:scan`                                       | Gitleaks sobre el historial            |
| `pnpm jarvis config validate [--strict][--json]`          | Valida una configuración (`--file`)    |
| `pnpm jarvis doctor`                                      | Revisa el entorno, en solo lectura     |
| `pnpm jarvis simulate [--script <archivo>]`               | Probar el diálogo en la terminal       |
| `pnpm jarvis calendar list [--db <ruta>] [--file <ruta>]` | Listar el calendario simulado          |
| `pnpm jarvis skill render [--file][--out]`                | Generar el modelo de la skill es-US    |
| `pnpm jarvis gateway --db <ruta> [--file]`                | Gateway operativo (exige `--strict`)   |
| `pnpm jarvis pair [status                                 | revoke --id] --db`                     | Emparejar, listar o revocar un Echo |
| `pnpm jarvis calibrate start                              | report`                                | Calibrar las frases en el Echo      |
| `pnpm jarvis status --db <ruta> [--file]`                 | Contar identidades, trabajos y eventos |
| `pnpm jarvis keys init --backend dpapi`                   | Crear la clave maestra en Windows      |

Códigos de salida de `config validate`: 0 válida, 1 inválida, 2 archivo ilegible o argumentos
incorrectos. `simulate`, `calendar list` y `keys init` usan 0 bien, 1 clave o almacenamiento no disponible, 2 argumentos
incorrectos o guion ilegible.

Para tu configuración, copia `config/jarvis.config.example.yaml` como `jarvis.config.yaml`. Ese archivo
no se versiona y no debe contener secretos.

## Documentación

- [Plan técnico, de seguridad y de desarrollo](docs/PLAN.md)
- [Modelo de amenazas](docs/THREAT_MODEL.md) · [Fuentes](docs/fuentes.md) · [Decisiones](docs/adr)
- [Cómo contribuir](CONTRIBUTING.md) · [Seguridad](SECURITY.md)

Licencia [Apache-2.0](LICENSE).
