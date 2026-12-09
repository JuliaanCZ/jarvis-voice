# Jarvis

Asistente personal de voz para Amazon Echo (es-US): dictar encargos por partes, registrar entregas en
Google Calendar y, de forma opcional y verificada, usar la IA de tus propias suscripciones. Cada
persona instala el suyo con sus propias cuentas.

## Estado

**M0 · Fundaciones.** Por ahora solo existen la validación de la configuración, dos comandos de la CLI
y la línea base de seguridad. Todavía **no** hay Alexa, almacenamiento, Calendar ni IA, y ninguna vía
de IA puede habilitarse.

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
```

| Comando                                          | Qué hace                              |
| ------------------------------------------------ | ------------------------------------- |
| `pnpm verify`                                    | Formato, lint, tipos, pruebas y build |
| `pnpm test:coverage`                             | Pruebas con umbrales de cobertura     |
| `pnpm secrets:scan`                              | Gitleaks sobre el historial           |
| `pnpm jarvis config validate [--strict][--json]` | Valida una configuración (`--file`)   |
| `pnpm jarvis doctor`                             | Revisa el entorno, en solo lectura    |

Códigos de salida de `config validate`: 0 válida, 1 inválida, 2 archivo ilegible o argumentos
incorrectos.

Para tu configuración, copia `config/jarvis.config.example.yaml` como `jarvis.config.yaml`. Ese archivo
no se versiona y no debe contener secretos.

## Documentación

- [Plan técnico, de seguridad y de desarrollo](docs/PLAN.md)
- [Modelo de amenazas](docs/THREAT_MODEL.md) · [Fuentes](docs/fuentes.md) · [Decisiones](docs/adr)
- [Cómo contribuir](CONTRIBUTING.md) · [Seguridad](SECURITY.md)

Licencia [Apache-2.0](LICENSE).
