# Jarvis: plan técnico, de seguridad y de desarrollo

> Versión 3 · 8 de diciembre de 2026 · Etapa: planificación. No se implementa, no se crean repositorios y no se despliegan servicios.
> La versión 2 incorporó la revisión previa a la aprobación de los primeros PRs (§0.1); la versión 3 añade los ajustes de §0.2.
> Convención: **[H-n]** es un hecho verificado en documentación oficial (fuentes en §14), **[S-n]** es un supuesto reversible y **[D-n]** es una decisión pendiente que no bloquea el diseño.

---

## 0. Contexto

Jarvis es un asistente personal de voz para dispositivos Amazon Echo en español de EE. UU. (es-US), con America/Guayaquil como zona de ejemplo y de pruebas. Permite dictar encargos por partes, procesarlos con la IA que elijas (ChatGPT, Claude o Gemini) mediante las suscripciones de cada instalación y sin cargos adicionales, registrar entregas y pruebas en Google Calendar y guardar resultados en GitHub con aprobación desde el teléfono. Debe funcionar en dos modos: **local**, con la laptop encendida, y **nube bajo demanda**, con un objetivo de US$3 al mes. El código debe ser replicable por otras personas con sus propias cuentas.

El proyecto parte de cero, sin código previo que reutilizar. Este documento es el entregable de esta etapa.

### 0.1 Cambios de la versión 2 (revisión previa a los primeros PRs)

| # | Problema en v1 | Corrección | Dónde |
|---|---|---|---|
| 1 | Se configuraban cuentas reales demasiado pronto. PR-1 exigía crear el repo en GitHub, un ruleset, `CODEOWNERS` y una cuenta de máquina. PR-2 exigía la cuenta de Amazon, Tailscale y el Echo. PR-3 exigía el proyecto de Google. | PR-1 a PR-3 se completan sin ninguna cuenta externa. Cada cuenta entra en el PR que la necesita: GitHub en el paso humano P-1, Amazon y Tailscale en PR-4, Google en PR-5, Cloudflare en PR-13 y las suscripciones de IA en el carril condicional. | §11–§13 |
| 2 | PR-1 exigía calibración fuera de la demo, pero la calibración llega con el Echo, así que el ejemplo nunca validaría. | Sin calibración, `config validate` avisa. Con `--strict`, que el gateway usa desde PR-4, es un error. | §3.6, PR-1 |
| 3 | `@napi-rs/keyring` en el CI de Linux necesitaría un servicio de secretos. | Puerto de clave maestra con backend en memoria para las pruebas; DPAPI solo en la laptop. | PR-2 |
| 4 | Se podían duplicar las solicitudes a la IA. La clave de idempotencia no distinguía un reintento explícito: tras `interrumpido`, un nuevo «listo, procesa» chocaba o duplicaba. Además, un resultado tardío de un lease vencido podía registrarse. | Clave con `intento`. «reintenta» solo funciona desde estados de fallo. Cada lease lleva un token de *fencing*. | §4.3, §5.4 |
| 5 | Se podían duplicar eventos. Volver a dictar la misma entrega creaba otra propuesta y, con ella, otro ID de evento. Una aprobación renovada no garantizaba reutilizar el ID. | Antes de la lectura se consulta la clave semántica `jv_dedupe`. La reaprobación reutiliza la propuesta y el ID. Un evento que borraste no se recrea. | §5.4 |
| 6 | Se podía ejecutar una orden antigua al reconectar. Un trabajo de IA en cola valía 24 h, así que al reconectar la laptop (o al recogerlo de la nube) podía ejecutarse un pedido de ayer. El outbox podía ejecutar al volver una acción con la aprobación aún vigente. No se detectaba la suspensión de Windows. | **Épocas de ejecución**: cada autorización queda ligada a la época en que se dio, y un cambio de época obliga a verificar y a pedir una confirmación nueva. La cola de IA dura 15 min. Una solicitud de Alexa con efecto que llega con más de 6 s no hace nada. El puente nunca reintenta. | §5.4.1, S-10, §7.3 |
| 7 | Se confiaba en integraciones de suscripción no verificadas. Las vías con hechos † (leídos mediante resumen) se podían habilitar solo con D-1, y M3 exigía un encargo real. | **Puerta de verificación** por vía, con un registro textual que firmas tú; la configuración rechaza `enabled: true` sin ese registro. Los adaptadores reales forman un carril condicional que no bloquea el MVP. Si ninguna vía pasa, el MVP cierra con el proveedor simulado. | §6.1.1, §11, §13 |

### 0.2 Cambios de la versión 3

| # | Problema en v2 | Corrección | Dónde |
|---|---|---|---|
| 8 | El hook `pre-push` bloqueaba todo push a `main`, así que la creación inicial de `main` en P-1 solo era posible con `--no-verify`, lo que debilitaba el control. | El hook admite una única excepción comprobable: **crear** `main` en el remoto (SHA remoto en ceros) con un commit raíz sin padres y con el árbol vacío. Cualquier actualización, borrado, *force push* o creación con contenido sigue bloqueada, y `--no-verify` queda prohibido. El ruleset se activa justo después. | §10.4, P-1, PR-1 |
| 9 | Gitleaks era un prerrequisito instalado de forma global, distinto en cada máquina. | Versión fijada en `tools.lock.json`, descargada de la release oficial al directorio local `.tools/` (ignorado por git) y verificada con SHA-256 antes de ejecutarse. El hook, `pnpm secrets:scan` y el CI usan el mismo binario. | §10.5, PR-1 |
| 10 | La vía de OpenAI no distinguía la autorización de una app propia del inicio de sesión en Codex. | Se consideran dos vías locales independientes: A2a («Sign in with ChatGPT» para apps propias) y A2b (Codex CLI), con verificaciones V-2a y V-2b por separado. Ambas empiezan deshabilitadas. | §6.1, §6.1.2, §6.2, §13 |
| 11 | Tras una desconexión, un pedido de IA autorizado antes podía enviarse si la reconexión llegaba dentro de los 15 min (en modo nube, si el runner volvía a tiempo). | **Todo pedido pendiente tras una desconexión exige una confirmación nueva**, sin importar el tiempo transcurrido, también en el runner remoto. Prueba SEC-RET-08. | §5.4.1, §3.3, §8.9, PR-2, PR-6, PR-16 |
| 12 | No había criterio para las herramientas opcionales de Claude Code. | Inventario de lo activo antes de cada bloque, recomendación solo de lo útil y revisión de hooks y permisos antes de habilitar algo. Las integraciones de Jarvis no se sustituyen por conectores. | §10.6 |

## 1. Decisiones principales

1. **Núcleo propio en TypeScript**, con puertos y adaptadores, portable entre Node.js (laptop) y Cloudflare Workers (nube). Ambos modos usan el mismo esquema SQL: SQLite en local y D1 en la nube.
2. **Invocación «asistente jarvis».** Alexa no admite como invocación un nombre propio de una sola palabra [H-1].
3. **Dictado por partes.** Un único canal de texto libre (`AMAZON.SearchQuery` con elicitación) y un intérprete de comandos en el servidor con frases de control calibradas en el Echo. Cada fragmento se guarda en cuanto llega.
4. **Tres autorizaciones distintas:** «listo, procesa» autoriza la llamada a la IA; «sí, guárdalo» autoriza crear eventos en el calendario dedicado; una **aprobación en el teléfono con passkey** autoriza eliminar o modificar eventos y guardar en GitHub.
5. **Modo local sin puertos abiertos.** Alexa llega a un puente Cloudflare Worker sin almacenamiento, que reenvía a Tailscale Funnel (solo `/alexa`) y de ahí a la laptop. La bandeja solo se alcanza por la tailnet (Tailscale Serve) y exige passkey.
6. **Modo nube con Workers, D1 y Cloudflare Access**, con costo esperado de US$0. La IA por suscripción no se ejecuta en la nube: los trabajos esperan a que la laptop los recoja con una conexión saliente, o usan una vía gratuita que tú habilitas de forma explícita.
7. **IA mediante los CLI oficiales sin modificar**, en una distro WSL aislada. Todas las vías empiezan deshabilitadas y solo se habilitan tras una puerta de verificación que firmas tú (§6.1.1). No hay claves API ni créditos, y nunca se pasa automáticamente a otro proveedor.
8. **Calendar con el ámbito mínimo `calendar.app.created`**, en un proyecto de Google en modo Personal [H-9][H-11].
9. **Ejecución idempotente:** IDs de evento deterministas, outbox y reconciliación al reiniciar. Las aprobaciones están ligadas a un hash, sirven una sola vez y caducan. Toda autorización pertenece a una época: después de un reinicio, una suspensión o una desconexión, nada antiguo se ejecuta sin una confirmación nueva (§5.4.1).
10. **Flujo de Git:** `main` estable, PRs pequeños y rebase local seguido de *merge commit*, que conserva los SHA y las firmas de cada commit [H-13].

---

## 2. Hechos, supuestos y decisiones pendientes

### 2.1 Hechos verificados (consultados el 2026-12-08; † = leído mediante extracción resumida; se reconfirma textualmente en la puerta de verificación de §6.1.1 antes de usarlo)

| ID | Hecho | Impacto en el diseño | Fuente |
|---|---|---|---|
| H-1 | Alexa no admite invocaciones de una palabra salvo marca propia con prueba de titularidad, ni nombres de personas o lugares solos. Tampoco las que contienen «alexa», «amazon», «echo», «computer», «skill», «app» o palabras de lanzamiento. Con dos palabras, ninguna puede ser artículo o preposición. Van en minúsculas. | «jarvis» sola no es válida; se usa «asistente jarvis» y el validador de configuración aplica estas reglas. | A1, A2 |
| H-2 | La skill tiene unos 8 s para responder y las respuestas progresivas no amplían ese plazo. `outputSpeech` admite hasta 8000 caracteres, la respuesta completa hasta 120 KB y la respuesta progresiva hasta 600 caracteres. | Nada lento ocurre dentro de la respuesta de voz; la IA es asíncrona y las lecturas tienen tope. | A3, A4 |
| H-3 | Con `shouldEndSession=false`, el micrófono queda abierto unos segundos; el reprompt da una segunda oportunidad y después la sesión termina (por ejemplo, con `EXCEEDED_MAX_REPROMPTS`). Si la skill cierra la sesión, no recibe `SessionEndedRequest`. | Si te quedas en silencio, el borrador queda pendiente; nada depende de la sesión. | A5 |
| H-4 | `AMAZON.SearchQuery` está disponible en es-US. Sus enunciados requieren frase portadora, excepto los de elicitación de slot. Solo se admite uno por intent y no se combina con otros slots en el mismo enunciado. | Todo el texto libre (fragmentos, títulos, fechas, respuestas) entra por un solo slot y el servidor decide qué significa. | A6 |
| H-5 | Un endpoint HTTPS propio debe verificar la firma (`SignatureCertChainUrl`, `Signature-256`) y una marca de tiempo con tolerancia de 150 s como máximo. Los SDK oficiales incluyen verificadores. | La laptop y el Worker de nube verifican cada solicitud de extremo a extremo. | A7 |
| H-6 | `userId` cambia al deshabilitar y volver a habilitar la skill, y al activar las pruebas. `personId` aparece en `context.System.person` cuando Alexa reconoce a quien habla. | Emparejamiento por código y reemparejamiento documentado; `personId` es opcional ([D-6]). | A8, A9 |
| H-7 | Una skill en etapa de desarrollo se prueba en los dispositivos de la cuenta de desarrollador sin certificación. La beta admite hasta 500 probadores. | Cada réplica usa su propia skill en desarrollo; no se publica. | A8, A10 |
| H-8 | La API de configuración del dispositivo devuelve la zona horaria en formato Olson. | Se usa solo para avisar si no coincide con la zona configurada. | A11 |
| H-9 | `calendar.app.created` permite crear calendarios secundarios y ver, crear, modificar y eliminar eventos en ellos. `calendar.events.owned` cubre todos los calendarios propios. | Jarvis solo puede tocar el calendario que él mismo creó. | G1 |
| H-10 | El cliente puede definir el ID de un evento: base32hex (a–v, 0–9), de 5 a 1024 caracteres, único por calendario. Un ID repetido devuelve 409, y Google lo recomienda para evitar duplicados tras un fallo. | Creación idempotente y verificación de acciones inciertas. | G2, G3, G4 |
| H-11 | En apps OAuth en estado «Testing», los tokens de actualización caducan a los 7 días. En **modo Personal** solo la cuenta creadora puede autorizar, no hay verificación, tope de usuarios, caducidad de 7 días ni pantalla de «app no verificada». Se elige una sola vez al crear el proyecto. | Cada instalación crea su propio proyecto Google en modo Personal. | G5, G6, G7 |
| H-12 | En GitHub Free, la protección de ramas y los rulesets solo están disponibles en repositorios públicos; en privados requieren Pro o Team. | Repo de código público ([S-7]) o, si es privado, controles prácticos (§10.4). | GH1 |
| H-13 | «Rebase and merge» crea SHA nuevos y pierde la verificación de firmas. | La integración se hace con *merge commit* tras un rebase local. | GH2 |
| H-14 | Los tokens *fine-grained* se limitan a repositorios elegidos y a permisos concretos (Contents), con caducidad configurable de hasta un año. | Token limitado al repo de resultados, con Contents RW y 90 días. | GH3 |
| H-15 | Los ejecutores estándar de Actions son gratuitos e ilimitados en repos públicos; en privados consumen una asignación mensual (US$12 en Free). | El CI no tiene costo si el repo es público. | GH4 |
| H-16 † | Codex está incluido en ChatGPT Plus iniciando sesión con la cuenta de ChatGPT, con límites por 5 horas y semanales. Al agotarse puedes agregar créditos, usar un reinicio, mejorar el plan o esperar. **Si hay créditos disponibles, se consumen automáticamente** tras agotar lo incluido. La recarga automática es opcional. | El saldo de créditos debe quedar en 0 con la recarga automática apagada; Jarvis no reintenta. | O1, O2, O5 |
| H-17 † | OpenAI recomienda clave API para automatizar. Usar una cuenta de ChatGPT en automatización es un flujo «avanzado» para automatización privada de confianza: `auth.json` se trata como contraseña, uno por ejecutor, sin compartirlo entre trabajos concurrentes y conservando el archivo refrescado. Existe `forced_login_method`. `codex exec` usa sandbox de solo lectura por defecto y admite `--ephemeral` y `--output-schema`. | Solo en local, un trabajo a la vez, perfil aislado y uso forzado de la sesión de ChatGPT. | O3, O4, O6 |
| H-18 | El OAuth de suscripción de Anthropic es para el uso ordinario de Claude Code y sus apps nativas. Anthropic no permite que terceros enruten solicitudes con credenciales de un plan en nombre de sus usuarios, pero esto no impide que el usuario use **el binario sin modificar con su propia suscripción**. `claude -p` con sesión de plan consume los límites de la suscripción. | Uso personal y local del binario oficial; nunca como servicio para otras personas. | C1, C2 |
| H-19 | Si `ANTHROPIC_API_KEY` está presente, `claude -p` la usa siempre (facturación de API). `claude setup-token` genera un token OAuth de un año para scripts. `CLAUDE_CONFIG_DIR` aísla la configuración. | El entorno del subproceso se filtra con una lista permitida; un perfil por cuenta. | C3 |
| H-20 | Los créditos de uso de Claude son opcionales (interruptor en Settings › Usage, con tope mensual y recarga automática opcional). Si están activos, el uso continúa con pago al agotar los límites. En Pro, los modelos Fable se pagan íntegramente con esos créditos. | Créditos desactivados, modelo fijado y Fable bloqueado. | C4, C5 |
| H-21 † | Claude Code ofrece `--tools`, `--disallowedTools`, `--json-schema`, `--max-turns`, `--no-session-persistence`, `--strict-mcp-config`, `--permission-prompts none` y `CLAUDE_CODE_DISABLE_AUTO_MEMORY`. `--bare` no usa la sesión de suscripción. `--fallback-model` es opcional: sin él no hay modelo de respaldo. | Ejecución sin herramientas, con salida validada y sin memoria. | C6, C7, C8 |
| H-22 | El 18 de junio de 2026, Gemini CLI fue reemplazado por Antigravity CLI para usuarios sin pago y de Google One. Google AI Plus figura como «no soportado» en Gemini CLI. | El adaptador de Gemini usa Antigravity CLI, no Gemini CLI. | GA1 |
| H-23 † | Antigravity CLI usa una cuenta personal de Google. Free y AI Plus tienen cuota semanal; Pro se recarga cada 5 horas con límite semanal. Los excedentes con créditos son solo para Pro y Ultra y se pueden desactivar («Never» o `useG1Credits`). `agy -p` sin interfaz está permitido con el CLI sin modificar. Está prohibido usarlo como proxy directo del modelo o usar sus tokens OAuth en software de terceros. | Vía local viable con condiciones; Jarvis invoca el CLI y nunca extrae tokens. | GA2–GA5 |
| H-24 | Las suscripciones de Google AI no incluyen la API: la cuota del plan aplica solo en la web de AI Studio. AI Pro incluye US$10 al mes en créditos de Cloud para claves de pago; Plus no es elegible. | No se usa la API de pago, tampoco con el plan Pro. | GA6 |
| H-25 | En el nivel gratuito de la API de Gemini, el contenido se usa para mejorar productos; hay límites por proyecto y error al excederlos. Vincular facturación pasa el proyecto a pago. | Vía opcional, deshabilitada y con consentimiento explícito ([D-2]). | GA7 |
| H-26 | Tailscale Funnel solo escucha en los puertos 443, 8443 o 10000, y un mismo puerto no puede ser Serve y Funnel a la vez. Serve añade cabeceras de identidad (`Tailscale-User-Login`) y elimina las que llegan; Funnel no las añade. Se recomienda que el servicio escuche solo en localhost. El plan Personal es gratuito para uso no comercial. | Puerto y proceso separados para Alexa (Funnel) y para la bandeja (Serve). | T1, T2, T3 |
| H-27 | Workers Free: 100 000 solicitudes al día y 10 ms de CPU por solicitud (la espera de E/S no cuenta), con 5 cron triggers. D1 Free: 5 M de filas leídas y 100 000 escritas al día, 500 MB por base y 5 GB en total. Desde el 1 de septiembre de 2026, al exceder los límites las consultas fallan y no se cobra. Access puede proteger `workers.dev`, y Zero Trust es gratuito para menos de 50 usuarios. | La nube cabe en el plan gratuito y un exceso produce errores, no cargos. | CF1–CF5 |
| H-28 | OpenJarvis es un marco de Stanford (Apache-2.0) para agentes personales locales, con motores como Ollama, vLLM o llama.cpp y APIs en la nube opcionales. | Fuera del MVP; se evaluará después solo como motor de inferencia. | OJ1 |

### 2.2 Supuestos (reversibles)

| ID | Supuesto |
|---|---|
| S-1 | Stack: TypeScript, Node.js 24 LTS, pnpm, Hono (corre en Node y en Workers), zod, Vitest con fast-check, Luxon (zonas IANA), `ask-sdk-core` y `ask-sdk-express-adapter` (verificadores), better-sqlite3, @simplewebauthn/server y @napi-rs/keyring (Credential Manager / DPAPI). |
| S-2 | Una instalación corresponde a una persona: una cuenta de Amazon y una de Google para Calendar. Al inicio hay un borrador activo por usuario. |
| S-3 | El modo local supone una laptop con Windows 11. El núcleo corre nativo en Windows, iniciado por una tarea programada al iniciar sesión (funciona con la sesión bloqueada). Los CLI de IA corren en una distro WSL2 dedicada. |
| S-4 | Nube y puente: Cloudflare Workers Free, D1 y Access. Google Cloud se usa solo como proyecto OAuth, sin facturación. No se usa AWS. |
| S-5 | Acceso privado local con Tailscale. El teléfono tiene la app de Tailscale, y su navegador guarda la passkey protegida por el bloqueo de pantalla. |
| S-6 | Jarvis crea su propio calendario: «Jarvis Pruebas» en desarrollo y «Jarvis» en uso real. No toca otros calendarios. |
| S-7 | El repo de código es público con licencia Apache-2.0 desde su publicación (P-1, tras PR-1). El repo de resultados es privado y separado. |
| S-8 | El TLS de Funnel termina en la laptop (se verifica en PR-13). Cloudflare ve en tránsito, sin almacenarlo, el JSON de Alexa que pasa por el puente. |
| S-9 | Presupuestos de tiempo: el núcleo responde en menos de 1,5 s, el puente espera 4 s a la laptop y una llamada a Calendar dentro de la respuesta de voz tiene un máximo de 2,5 s. Una solicitud de Alexa que llega con más de 6 s de antigüedad no produce efectos. |
| S-10 | Plazos por defecto: la aprobación en el teléfono caduca a los 10 min. La confirmación por voz se liga a la lectura y vale 5 min dentro de la sesión. La autorización de IA en cola caduca a los 15 min y no sobrevive a un cambio de época (§5.4.1). Borradores abiertos: 72 h. Resultados: 30 días. Auditoría: 90 días. |
| S-11 | El resumen por voz tiene 700 caracteres como máximo (unos 45 s). La lectura del borrador tiene 600 como máximo; el resto se ve en la bandeja. |
| S-12 | Límite de consumo propio: un trabajo de IA a la vez, 15 trabajos al día por proveedor como máximo, prompts de hasta 20 000 caracteres y 10 min de tiempo máximo. |
| S-13 | No se usan tarjetas (cards) de Alexa ni notificaciones proactivas, para no dejar contenido en la app Alexa. |
| S-14 | El Echo está registrado en la misma cuenta de Amazon (marketplace de EE. UU.) que la cuenta de desarrollador y está configurado en «Español (Estados Unidos)». |

### 2.3 Decisiones pendientes (no bloquean el diseño; se indica la recomendación)

| ID | Decisión | Por defecto / recomendación | Bloquea |
|---|---|---|---|
| D-1 | Habilitar cada vía de IA por suscripción (Claude Code, Codex, Antigravity) después de leer sus términos (§6.1) y aprobar su puerta de verificación (§6.1.1). | Todas deshabilitadas. Conviene empezar por Claude Code, que tiene el texto más explícito sobre el binario sin modificar. | A1–A3 |
| D-2 | Habilitar la API gratuita de Gemini, sabiendo que los datos se usan para mejorar productos [H-25]. | No. | A4 |
| D-3 | Activar Cloudflare Zero Trust Free (el alta puede pedir tarjeta) o usar solo passkey en modo nube. | Access más passkey. | PR-15 |
| D-4 | Dominio propio (unos US$10–15 al año) o `workers.dev`. | `workers.dev` en el MVP. | — |
| D-5 | Usar un calendario que ya existe (requiere `calendar.events.owned`, un ámbito más amplio) o uno creado por Jarvis. | Creado por Jarvis. | PR-5 |
| D-6 | Exigir voz reconocida (`personId`) para «sí, guárdalo» y «listo, procesa». | Medir en PR-4 si Voice ID funciona en es-US; activarlo si funciona. | — |
| D-7 | Admitir Google AI Pro en lugar de Plus: más cuota en Antigravity, con los excedentes fijados en «Never». | Opcional. | — |
| D-8 | Cuenta de máquina para el agente de código, que permite exigir revisión de otra cuenta. | Sí, si el repo es público. | Paso humano P-1 |
| D-9 | Duraciones de retención. | Las de [S-10]. | — |

---

## 3. Arquitectura

### 3.1 Componentes

| Componente | Responsabilidad | Dónde corre |
|---|---|---|
| `core` | Dominio puro sin E/S: borradores, intérprete de comandos, encargos y su catálogo, propuestas, aprobaciones, fechas, políticas y outbox. | Ambos modos |
| `alexa` | Verificación de solicitudes, emparejamiento, manejadores, respuestas con SSML escapado y topes, y generación del modelo de interacción. | Ambos modos |
| `store-sqlite` / `store-d1` / `store-memory` | Persistencia con migraciones compartidas y cifrado de campos (AES-256-GCM). | Local / nube / pruebas y demo |
| `calendar-google`, `calendar-fake` | OAuth y REST de Calendar con IDs deterministas; versión simulada con inyección de fallos. | Ambos modos |
| `github`, `github-fake` | Escritura solo-creación en el repo de resultados. | Ambos modos |
| `ai-*` | Adaptadores `claude-cli`, `codex-cli`, `antigravity-cli`, `gemini-api-free` y `fake`. | Los CLI solo en el runner local |
| `gateway` (local) | `POST /alexa` en 127.0.0.1:7001. | Laptop |
| `inbox` | PWA de la bandeja: borradores, trabajos, resultados y aprobaciones, con WebAuthn. | Laptop (127.0.0.1:7000) / Worker |
| `worker` (local) | Cola serial de IA, outbox y reconciliación al arrancar. | Laptop |
| `runner` | Script en la distro WSL `jarvis-ai` que invoca el CLI elegido con el perfil de esa cuenta. | WSL |
| `bridge` | Worker sin bindings de datos: reenvía a la laptop o responde «desconectado». | Cloudflare (modo local) |
| `cloud` | Workers `alexa`, `inbox` y `runner-api`, más cron de purga y outbox. | Cloudflare (modo nube) |
| `cli` (`jarvis`) | `init`, `config validate`, `doctor`, `pair`, `calibrate`, `simulate`, `demo`, `google login/revoke`, `providers …`, `purge`, `lockdown`. | Laptop |

### 3.2 Modo local

Alexa llama al Worker puente, que reenvía el cuerpo original y las cabeceras de firma, más un HMAC propio, a `https://<laptop>.<tailnet>.ts.net:8443/alexa` (Funnel, que solo sirve ese puerto y esa ruta). En la laptop, el `gateway` verifica el HMAC, la firma de Alexa, la marca de tiempo, el ID de la skill, el `requestId` (contra repeticiones) y la lista de usuarios permitidos. La bandeja escucha en 127.0.0.1:7000 y solo se publica con `tailscale serve` en el puerto 443 de la tailnet. Todo lo demás está ligado a localhost, de modo que el firewall de Windows no expone nada en la LAN.

### 3.3 Modo nube

El endpoint de la skill es el Worker `alexa`, que ejecuta el núcleo con D1 y verifica la firma por su cuenta. El Worker `inbox` está detrás de Cloudflare Access (política con tu correo) y exige passkey para aprobar. Los trabajos de IA quedan en cola, y la laptop, si está encendida, los recoge con conexión saliente a `runner-api` usando un token de servicio de Access. Un pedido autorizado mientras la laptop no estaba conectada, o antes de su conexión actual, no se envía sin una confirmación nueva (§5.4.1). Los tokens de suscripción nunca salen de la laptop. Con la laptop apagada siguen funcionando la bandeja, la captura guiada, Calendar, las aprobaciones y GitHub.

Para cambiar de modo hay que actualizar el endpoint en la consola de Alexa y volver a autorizar Google (un cliente OAuth web en el mismo proyecto Personal). La migración de estado entre modos queda para después del MVP.

### 3.4 Estructura del repositorio

```
jarvis/
├─ .github/ (workflows/ci.yml, dependabot.yml, pull_request_template.md, ISSUE_TEMPLATE/)
├─ apps/ cli/  local/ (gateway, inbox, worker)  bridge/  cloud/ (alexa, inbox, runner-api, cron)
├─ packages/ core/ config/ alexa/ security/ store-sqlite/ store-d1/ store-memory/
│            calendar-google/ calendar-fake/ github/ github-fake/ ai-adapters/
├─ runner/ (scripts de la distro WSL, versiones fijadas de los CLI)
├─ config/ jarvis.config.example.yaml  demo.config.yaml
├─ docs/ PLAN.md ARCHITECTURE.md THREAT_MODEL.md fuentes.md adr/ setup/ manual-tests/ runbooks/
└─ test/ e2e/ fixtures/
```

### 3.5 Modelo de datos (mismas migraciones en SQLite y D1)

Las columnas marcadas con 🔒 se cifran con AES-256-GCM. Todas las tablas llevan `installation_id`.

- `principals`: hash con sal de `userId` (y de `personId`), identidad de la bandeja y credenciales passkey (solo la clave pública).
- `drafts`: id, propietario, tipo (`libre`, `guiado` o `respuestas`), estado, versión, `content_hash`, proveedor, perfil, `last_prompt`, fechas y caducidad. Un índice único parcial garantiza un solo borrador abierto por propietario.
- `fragments`: borrador, secuencia, texto 🔒, estado (`activo`, `borrado` o `reemplazado`) y hash del `requestId`.
- `jobs`: tipo de encargo, proveedor, perfil, estado, `idempotency_key` único, `intento`, `epoch`, `authorized_at`, `lease_token`, `lease_until`, código de error, contadores. `job_messages` guarda la conversación 🔒 y `results` el cuerpo y el resumen 🔒.
- `proposals`: tipo (`calendar.create`, `calendar.update`, `calendar.delete` o `github.save`), carga canónica 🔒, `payload_hash`, `dedupe_key` y destino.
- `approvals`: propuesta, `payload_hash`, destino, canal, `epoch`, `expires_at`, `used_at`, estado y nonce de WebAuthn.
- `outbox`: acción, aprobación, identificador idempotente (ID de evento o ruta de Git), estado (`pendiente`, `en_vuelo`, `hecha`, `incierta`, `requiere_aprobación` o `fallida`) e intentos.
- `seen_requests`: hash del `requestId` con TTL de 10 min. `audit_log`: solo metadatos. `provider_profiles` y `usage_counters`: perfiles y contadores de consumo. `runtime_epochs`: ID, inicio y motivo (arranque, suspensión o red).

### 3.6 Configuración validada (`jarvis.config.yaml`, sin secretos)

```yaml
installation: { id: jv-7f3k…, mode: local, locale: es-US, timezone: America/Guayaquil }
alexa:
  skillId: amzn1.ask.skill.…            # nunca se versiona el real (regla de gitleaks)
  invocationName: asistente jarvis
  ingress: direct                       # direct (PR-4) | bridge (PR-13)
  phrases: { process: [listo procesa], save: [si guardalo] }   # con --strict, solo las calibradas
calendar: { backend: fake, name: Jarvis Pruebas, reminders: { entrega: [1440, 120] } }   # fake | google (PR-5)
providers:
  anthropic: { enabled: false, cli: claude, version: "x.y.z", model: sonnet, profiles: [personal] }
  openai:    { enabled: false, cli: codex,  version: "x.y.z", profiles: [personal, cuenta2] }
  google:    { enabled: false, cli: agy,    version: "x.y.z", profiles: [personal] }
  gemini_api_free: { enabled: false, dataUseConsent: false }
limits: { jobsPerDayPerProvider: 15, maxPromptChars: 20000, jobTimeoutSec: 600 }
retention: { draftHours: 72, resultDays: 30, auditDays: 90 }
github: { enabled: false, owner: …, repo: jarvis-resultados, branch: main, pathPrefix: resultados/ }
remote: { tailscaleLogin: …, inboxPort: 7000, gatewayPort: 7001, funnelPort: 8443 }
```

Reglas de validación:
- La zona debe ser `UTC` o un nombre IANA con `/` que Node 24 resuelva a `UTC` o a una zona de `Intl.supportedValuesOf('timeZone')`. Se admiten alias IANA y se rechazan los desfases fijos.
- El idioma debe estar en la lista soportada (es-US al inicio).
- La invocación debe cumplir [H-1].
- Cada modo exige sus campos.
- Se rechazan claves con forma de secreto (`token`, `secret`, `key`) salvo referencias `secret://…`.
- Una frase de control sin calibración aprobada (§4.7) genera un aviso; con `--strict`, que usa el gateway desde PR-4, es un error.
- `enabled: true` en una vía de IA exige un registro de verificación aprobado (§6.1.1). Hasta PR-8, que implementa esa comprobación, se rechaza siempre.
- Se rechazan las claves desconocidas, para que un error de escritura no desactive un control.
- `mode: cloud` se rechaza hasta PR-15. `funnelPort` debe ser 8443 o 10000, porque el 443 es de Serve [H-26].
- `mode: demo` prohíbe integraciones reales.
- Los perfiles de inyección de fallos solo se aceptan en `demo` y en las pruebas.

---

## 4. Experiencia de voz

### 4.1 Límites del Echo y cómo se respetan

| Límite | Diseño |
|---|---|
| Unos 8 s por respuesta [H-2] | El núcleo responde en menos de 1,5 s. La IA siempre es asíncrona. La creación en Calendar dentro de la respuesta tiene un máximo de 2,5 s; si no termina, la acción queda **incierta** y se reconcilia. |
| Unos segundos de escucha y un reprompt [H-3] | Cada fragmento se persiste **antes** de responder. El silencio cierra la sesión y el borrador queda pendiente. |
| El reconocimiento corta con las pausas | Pides frases cortas. Si un fragmento llega cortado, se conserva lo que llegó y puedes revisarlo con «¿qué entendiste?» y repararlo con «corrige lo último». |
| 8000 caracteres o 120 KB [H-2] | Lectura del borrador hasta 600 caracteres y resumen hasta 700 [S-11]; el resto va a la bandeja. |
| Los atributos de sesión viajan a Amazon | Solo llevan IDs y fase, nunca contenido. |
| No se asume que el Echo tenga pantalla | Sin APL ni tarjetas [S-13]. |

### 4.2 Modelo de interacción es-US

El intérprete autoritativo está en el servidor. Todo texto libre llega por `DictarIntent.texto` (`AMAZON.SearchQuery`). Tras cada turno, Jarvis devuelve `Dialog.ElicitSlot` sobre `texto`, de modo que la siguiente frase llega sin frase portadora [H-4]. El servidor **normaliza** el texto (minúsculas, sin tildes ni puntuación, espacios colapsados) y lo clasifica en este orden:

1. Frase de control **exacta y completa**.
2. Disparador de captura guiada.
3. Respuesta esperada según el estado (proveedor, fecha, título…).
4. Fragmento.

Una frase de control dentro de un fragmento más largo («el informe debe estar listo procesa los datos») se toma como texto, no como orden.

| Intent / frase | Ejemplos | Efecto | ¿Autoriza? |
|---|---|---|---|
| LaunchRequest | «Alexa, abre asistente jarvis» | Saluda y avisa si hay un borrador pendiente, una repregunta o un resultado | No |
| DictarIntent | «anota {texto}», «agrega {texto}», «haz {texto}», «quiero {texto}»; en elicitación, solo «{texto}» | Añade un fragmento y pregunta: «Anotado. ¿Hay algo más que quieras agregar?» | No |
| ProcesarIntent / control | «listo procesa» y equivalentes calibradas | Si lo último que se preguntó fue «¿algo más?», la versión no cambió y hay proveedor, crea el trabajo | **Sí: llamada a IA** |
| GuardarIntent / control | «sí guárdalo» | Crea los eventos que se acaban de leer | **Sí: crear eventos en el calendario dedicado** |
| BorrarUltimo | «borra lo último» | Marca el último fragmento como borrado | No |
| Corregir | «corrige lo último» → «dime cómo queda» | Reemplaza el último fragmento | No |
| QueEntendiste | «¿qué entendiste?», «léeme el borrador» | Lee los fragmentos numerados (hasta 600 caracteres) | No |
| Retomar | «continúa», «retoma el borrador» | Reabre el borrador pendiente | No |
| Descartar | «descarta el borrador» → «sí, descártalo» | Descarte suave, recuperable 24 h en la bandeja | No |
| AMAZON.Cancel / Stop | «cancela», «para» | Cancela la operación en curso y cierra; **el borrador se conserva** | No |
| Proveedor | «con claude», «usa gemini», «con chat g p t» | Fija el proveedor del borrador (con sinónimos de reconocimiento calibrados) | No |
| Cuenta | «usa la cuenta secundaria de chat g p t» → «sí, cambia» | Cambia el perfil activo de ese proveedor | No |
| Estado / Resultado | «¿cómo va mi pedido?», «léeme el resumen» | Informa el estado o lee el resumen | No |
| Reintentar | «reintenta» | Prepara el intento siguiente de un trabajo fallido, interrumpido o caducado, y luego pide «¿algo más?» | No (autoriza el «listo, procesa» siguiente) |
| AgregarEvento | «agrega una entrega / una prueba / un bloque de estudio» | Inicia la captura guiada (§4.5) | No |
| Help, Fallback, Yes, No | — | Ayuda. **«Sí», «no» y «listo» por sí solos no autorizan nada** | No |

### 4.3 Borrador y trabajo (máquinas de estado)

```mermaid
stateDiagram-v2
  [*] --> Abierto: primer fragmento
  Abierto --> Abierto: fragmento / borrar / corregir / «¿qué entendiste?»
  Abierto --> EligeProveedor: «listo, procesa» sin proveedor
  EligeProveedor --> Abierto: elige proveedor (vuelve a preguntar «¿algo más?»)
  Abierto --> Enviado: «listo, procesa» con «¿algo más?» vigente, misma versión y proveedor habilitado
  Abierto --> Descartado: «sí, descártalo»
  Abierto --> Vencido: 72 h sin actividad (purga)
  Enviado --> [*]
```

Estados de un trabajo: `en_cola` → `ejecutando` (con lease) → `hecho` | `necesita_datos` | `cupo_agotado` | `fallido` | `interrumpido` | `caducado` (15 min en cola) | `requiere_confirmación` (cambio de época) | `cancelado`.

**Sin duplicados.** La clave de idempotencia es `H(instalación, borrador, versión, proveedor, perfil, intento)` y es única en la base. Un segundo «listo, procesa» encuentra el borrador `Enviado` y responde «Ese pedido ya se envió; está en curso». Los `requestId` repetidos se descartan.

- `intento` empieza en 1. Solo aumenta con «reintenta» seguido de un nuevo «listo, procesa», y solo si el intento anterior quedó `interrumpido`, `fallido`, `cupo_agotado`, `caducado` o `requiere_confirmación`. Si está `en_cola`, `ejecutando`, `hecho` o `necesita_datos`, «reintenta» no hace nada y Jarvis explica por qué.
- Cada vez que se toma un trabajo se genera un `lease_token`. Un resultado solo se acepta si el trabajo sigue `ejecutando` con ese mismo token. Si no, se descarta y se audita como `resultado_tardío`.
- Un trabajo en cola caduca a los 15 min o al cambiar de época (§5.4.1) y pasa a `requiere_confirmación`. No se ejecuta sin un nuevo «listo, procesa».

### 4.4 Encargo con IA (ejemplo)

```
Tú: Alexa, abre asistente jarvis
J:  Hola. ¿Qué necesitas?
Tú: anota haz un plan para organizar una mudanza con gemini
J:  Anotado; lo haré con Gemini, cuenta «personal». ¿Hay algo más que quieras agregar?
Tú: la mudanza es el viernes y hay tres horas libres al día
J:  Anotado. ¿Hay algo más que quieras agregar?
Tú: listo, procesa
J:  Enviado a Gemini. Pregúntame «¿cómo va mi pedido?» o revisa la bandeja.
Tú: listo, procesa            ← repetición accidental
J:  Ese pedido ya se envió; está en curso.
```

Reglas del flujo:

- **Detección del proveedor.** Una expresión regular sobre el texto del borrador detecta «con / usando / en + gemini | claude | chatgpt | codex» y sus variantes calibradas. El modelo nunca decide el proveedor.
- **Proveedor mencionado pero deshabilitado.** Jarvis responde «Gemini no está habilitado. ¿Lo hago con Claude o lo dejo pendiente?» y nunca cambia por su cuenta.
- **Sin proveedor.** Jarvis pregunta cuál, mostrando solo los habilitados (aunque haya uno solo). Después de la elección vuelve a preguntar «¿algo más?» y exige de nuevo «listo, procesa», de modo que la autorización queda ligada al proveedor y la cuenta.
- **Repreguntas.** El modelo puede responder `necesita_datos` con una lista de preguntas. Jarvis las lee y abre un borrador de tipo `respuestas` ligado al trabajo, **con el proveedor y la cuenta bloqueados**. Lo dictas por partes y se envía con otro «listo, procesa».
- **Trabajos largos.** «¿Cómo va mi pedido?» informa el estado; al terminar, Jarvis lee el resumen de voz y el resultado completo queda en la bandeja.
- **Catálogo de encargos.** Cada tipo (`plan`, `resumen`, `calendario`, `general`…) define su plantilla de prompt, su esquema de salida (zod), los tipos de propuesta permitidos y su retención. Agregar un tipo nuevo es un cambio de código revisado; el modelo no puede crear tipos.

### 4.5 Captura guiada de calendario (cero llamadas al modelo)

Ejemplo dicho el lunes 14 de diciembre de 2026:

```
Tú: agrega una entrega
J:  ¿Cuál es el título?
Tú: informe mensual
J:  ¿Para cuándo vence?
Tú: el próximo martes a las 8
J:  ¿Te refieres al martes 15 o al martes 22 de diciembre?
Tú: el 22
J:  ¿A las 8 de la mañana o de la noche?
Tú: de la noche
J:  Entrega «informe mensual»: vence el martes 22 de diciembre de 2026 a las 20:00, hora de Guayaquil,
    en el calendario Jarvis. Para guardarla di «sí, guárdalo».
Tú: sí, guárdalo
J:  Guardada.
```

Cada tipo de evento tiene sus propios datos obligatorios:
- **Prueba:** fecha, hora y duración.
- **Bloque de estudio:** fecha, hora, duración y, opcionalmente, la entrega con la que se relaciona.
- **Entrega:** fecha y hora de vencimiento.

Si dictas varias tareas a la vez (con IA, §5.6), cada elemento se valida por separado. Los elementos completos se leen y se guardan con «sí, guárdalo»; los incompletos quedan pendientes con su pregunta, y **los demás se conservan**.

### 4.6 Fechas, horas y ambigüedad (resolutor propio, determinista, en la zona de la instalación)

| Expresión | Regla | ¿Pregunta? |
|---|---|---|
| hoy, mañana, pasado mañana | Relativa a la fecha local | Se lee la fecha exacta |
| «el martes» | Próxima ocurrencia estrictamente futura | Se lee la fecha exacta |
| «este / el próximo / el siguiente martes» | Hay dos candidatas: la próxima ocurrencia y la de la semana siguiente | **Sí**, siempre con las dos fechas |
| «el 20», «20 de enero» sin año | Próxima ocurrencia futura | Se lee con el año |
| Fecha explícita que ya pasó | — | **Sí** |
| «a las 8» (de 1 a 11, sin franja) | — | **Sí**: ¿mañana o noche? |
| «8 de la noche», «20:00», «mediodía» | Formato de 24 h | Se lee |
| «medianoche», «fin de mes» | Puede significar 00:00 o 23:59 | **Sí** |
| Vencimiento sin hora | — | **Sí**: «di "fin del día" para 23:59» |
| «en dos semanas», «dentro de 3 días» | Aritmética de calendario | Se lee |
| Hora inexistente o repetida por cambio de horario (otras zonas) | Luxon detecta el caso | **Sí** |

Si el modelo propone una fecha, Jarvis la **vuelve a resolver** desde la expresión original. Si no coincide o es ambigua, pregunta.

### 4.7 Calibración de frases en el Echo

`jarvis calibrate start` activa durante 15 minutos un modo en el que Jarvis solo repite lo que recibió (intent y texto normalizado) y lo registra en `calibration.json`, sin audio.

Una frase se acepta si cumple todo esto:
- 10 de 10 aciertos a 1 m y a 3 m.
- 0 activaciones con frases cercanas («listo», «procesa», «lista», «listo para procesar»).
- 0 activaciones cuando la frase aparece en medio de un dictado.

Solo las frases aprobadas pasan la validación de configuración. Lo mismo aplica a «sí, guárdalo», «sí, descártalo», «sí, cambia» y a los nombres de proveedor.

---

## 5. Calendario, aprobaciones y resultados

### 5.1 Calendario dedicado

- Proyecto Google en **modo Personal** [H-11]. Solo se habilita Calendar API, sin facturación.
- Flujo OAuth de aplicación instalada con redirección a loopback y PKCE (local), o cliente web (nube). Ámbito único: `calendar.app.created` [H-9].
- Jarvis crea el calendario con el nombre configurado y guarda su ID; al arrancar verifica que siga existiendo.
- Cómo se distinguen los eventos:
  - **Entrega:** evento de 30 min que **termina** a la hora límite, con título «[Entrega] …», `transparency: transparent` (no bloquea tu tiempo) y recordatorios 24 h y 2 h antes.
  - **Prueba:** «[Prueba] …», con duración y opaco.
  - **Bloque de estudio:** «[Estudio] …», con duración, opaco y, si aplica, referencia a su entrega.
  - Cada tipo tiene su color. En `extendedProperties.private` se guardan `jv_kind`, `jv_proposal` y `jv_hash`.

### 5.2 Niveles de autorización

| Acción | Canal | Señal | Ligada a | Caducidad |
|---|---|---|---|---|
| Dictar, borrar o corregir fragmentos | Voz | Comando | Sesión | — |
| Llamada a la IA | Voz | «listo, procesa» justo después de «¿algo más?» | `H(versión del borrador, proveedor, perfil, intento)` y época | La sesión; 15 min si queda en cola, dentro de la misma época |
| Enviar respuestas a una repregunta | Voz | «listo, procesa» | `H(respuestas, trabajo)` | Igual que la anterior |
| Crear eventos en el calendario dedicado | Voz | «sí, guárdalo» después de la lectura exacta | `H(lista leída)` y época | 5 min, dentro de la sesión y de la época |
| Modificar o eliminar eventos | Teléfono | Aprobación con passkey | `H(cambio, destino, etag)` y época | 10 min, un solo uso, misma época |
| Guardar en GitHub | Teléfono | Aprobación con passkey | `H(contenido, repo, rama, ruta)` y época | 10 min, un solo uso, misma época |
| Cambiar la cuenta de un proveedor | Voz o teléfono | Comando y luego «sí, cambia» | Perfil | — |
| Habilitar un proveedor o cambiar configuración sensible | CLI en la laptop | Comando y lista de verificación | Versión de la configuración | — |

### 5.3 Aprobaciones en la bandeja

Cada aprobación muestra:
- La **acción**.
- El **destino exacto**: nombre e ID del calendario y del evento; o propietario, repo, rama, ruta y la visibilidad privada **verificada en ese momento**.
- El **cambio**: antes y después; en GitHub, una vista previa segura, el tamaño y el SHA-256.
- El tiempo que falta para que caduque.

Al aprobar:
1. El reto WebAuthn es `SHA-256(id_aprobación ‖ payload_hash ‖ nonce)` y se exige verificación de usuario.
2. El consumo es atómico: `UPDATE … SET estado='usada' WHERE estado='pendiente' AND expires_at>now AND payload_hash=?`.
3. Antes de ejecutar, Jarvis recalcula el hash y, si es una edición o un borrado, el `etag` del evento.
4. Si algo cambió, la aprobación queda `invalidada` y se crea una nueva.

La voz puede *solicitar* acciones sensibles («elimina la entrega de química»), pero lo único que hace es crear la aprobación pendiente: «Te la dejé en la bandeja; caduca en 10 minutos».

### 5.4 Ejecución idempotente, reintentos y acciones inciertas

| Acción | Identificador idempotente | Cómo se verifica si quedó incierta |
|---|---|---|
| Crear evento | ID `jv` + base32hex(HMAC(clave de instalación, id de propuesta)) [H-10] | `events.get`: si existe con el mismo `jv_hash`, queda `hecha`; si no existe, `requiere_aprobación` (la nueva aprobación reutiliza la misma propuesta y el mismo ID); si está `cancelled`, lo borraste tú: `cancelada_por_usuario` y nunca se recrea |
| Eliminar evento | ID y `etag` aprobados | `get`: 404/410 o `cancelled` significa `hecha`; un `etag` distinto invalida la aprobación |
| Guardar en GitHub | Ruta `resultados/AAAA/MM/<job>-<slug>.md`, creación sin `sha` (falla si ya existe) y trailer `Jarvis-Action: <id>` | `GET contents`: el mismo SHA del blob significa `hecha`; si no existe, `requiere_aprobación`; si existe distinto, conflicto y nueva aprobación |
| Llamada a la IA | No es idempotente en el proveedor | Un trabajo `ejecutando` con el lease vencido pasa a `interrumpido`. **Nunca se reintenta solo**, porque gastaría cupo. Pides «reintenta» y das un nuevo «listo, procesa» (intento + 1). Un resultado con un `lease_token` viejo se descarta |

Las operaciones idempotentes se reintentan con espera exponencial, hasta 3 veces y solo dentro de la vigencia de la autorización **y en la misma época**. **Nunca se vuelve a ejecutar con una aprobación consumida, vencida o de otra época.** Si la acción sigue pendiente, se pide una aprobación nueva sobre la **misma propuesta y el mismo identificador idempotente**: por voz en la siguiente sesión para crear eventos, o en la bandeja para lo demás.

**Duplicados semánticos.** Cada propuesta de evento lleva `jv_dedupe = H(tipo, título normalizado, inicio en UTC)`. Antes de leer la propuesta, Jarvis busca esa clave en el calendario dedicado (`privateExtendedProperty=jv_dedupe=…`). Si ya existe, dice «Ya tienes esa entrega guardada» y no propone nada.

#### 5.4.1 Épocas de ejecución: nada antiguo se ejecuta al reconectar

- **Cuándo empieza una época.** Cada vez que arranca el proceso, cuando se detecta una suspensión (el reloj de pared avanza más de 30 s entre dos ticks de 5 s) y cuando el worker pierde la red saliente (dos fallos de red consecutivos en 60 s). Su ID aleatorio se guarda en `runtime_epochs`.
- **Qué se registra.** Cada autorización (confirmación por voz, aprobación en el teléfono, autorización de un trabajo de IA) guarda `epoch` y `authorized_at`.
- **Quién decide.** Un único punto, `puedeEjecutar(autorización)`, exige la misma época, vigencia y que no se haya consumido. Se evalúa en la misma transacción que marca la acción `en_vuelo`.
- **Qué pasa al empezar una época nueva.** Antes de aceptar solicitudes (mientras tanto Alexa recibe «Jarvis se está poniendo al día; inténtalo en un momento»):
  1. Se terminan los procesos del runner que sigan vivos, y sus trabajos pasan a `interrumpido`.
  2. Cada acción `en_vuelo` se verifica según la tabla anterior y queda `hecha` o `requiere_aprobación`.
  3. Cada acción `pendiente` de una época anterior se verifica igual y, si no ocurrió, pasa a `requiere_aprobación`. No se ejecuta.
  4. Cada trabajo de IA `en_cola` de una época anterior pasa a `requiere_confirmación`, **aunque la desconexión haya durado segundos y no hayan pasado 15 min**.
- **Aviso en la siguiente sesión.** «Tu pedido a Claude de las 10:40 no se envió antes de la desconexión. Para enviarlo, di "listo, procesa"», o «Hay 2 acciones sin completar; revísalas en la bandeja».
- **Confirmación nueva antes de enviar a la IA.** Ningún pedido pendiente tras una desconexión (`requiere_confirmación`) llega a un proveedor sin esto:
  1. Jarvis lee el proveedor, la cuenta y el inicio del pedido (hasta 600 caracteres) y pregunta «¿Lo envío?».
  2. Tú dices «listo, procesa» en la sesión y la época actuales.
  3. Esa confirmación vuelve a autorizar **el mismo trabajo** (misma clave de idempotencia), con la época y la hora nuevas; no crea otro. Si el borrador cambió, se crea un trabajo nuevo y el anterior queda `cancelado`.
  4. La bandeja muestra el pedido como «pendiente de confirmar por voz», pero no puede enviarlo.
- Un trabajo `interrumpido` (pudo llegar al proveedor) solo vuelve con «reintenta» y un nuevo «listo, procesa» (intento + 1).
- **Solicitudes tardías.** Una solicitud de Alexa con efecto («listo, procesa», «sí, guárdalo») cuya marca de tiempo tenga más de 6 s no produce efectos: Alexa ya habría dado error, y actuar contradiría lo que oíste.
- **Puente.** Hace **un solo intento** hacia la laptop; nunca reintenta.
- **Modo nube.** La época aplica al runner de la laptop: cada conexión del runner abre una época, y dos latidos perdidos (45 s) la cierran. Cada autorización guarda la época del runner conectado en ese momento, o ninguna si no había. `runner-api` solo entrega un trabajo si su época coincide con la conexión actual del runner y fue autorizado hace menos de 15 min, con toma atómica y `lease_token`. Si no, el trabajo pasa a `requiere_confirmación`.

### 5.5 GitHub como destino (opcional)

- Repo privado y dedicado (por ejemplo, `jarvis-resultados`), separado del repo de código.
- Token *fine-grained* limitado a ese repo, con Contents RW y Metadata R obligatorio, y caducidad de 90 días [H-14].
- Antes de escribir, Jarvis comprueba que el repo sea `private: true`; si no lo es, se niega.
- El contenido es el resultado en Markdown, con un encabezado que incluye trabajo, proveedor, fecha y tipo de encargo.
- Mejora posterior: una GitHub App, con tokens de una hora.

### 5.6 Varias tareas de calendario con IA

El modelo devuelve `items[]`, con los campos y la expresión original de la fecha, y `missing[]`. Jarvis valida cada elemento por separado:
- Vuelve a resolver las fechas.
- Limita los títulos a 120 caracteres y elimina los caracteres de control.
- Decide el calendario de destino; el modelo no elige destino.

Lee los elementos completos y pide «sí, guárdalo». Los incompletos quedan pendientes con su pregunta.

---

## 6. Proveedores de IA

### 6.1 Matriz de viabilidad (cero cargos adicionales; todas las vías empiezan deshabilitadas)

| Vía | Local (laptop) | Nube (Workers) | Requisitos y aprobaciones | Cómo se detiene el consumo | Estado inicial |
|---|---|---|---|---|---|
| **Claude Pro → Claude Code** (`claude -p`, binario sin modificar) | **Viable con condiciones** [H-18]: uso personal ordinario, tu propia sesión, un trabajo a la vez | **No**: Workers no ejecuta binarios. En modo nube se usa la laptop como runner | Iniciar sesión con `/login` en el perfil (o `setup-token`, de un año) [H-19]. **Créditos de uso apagados** [H-20] | Al agotar los límites de sesión o semana, con los créditos apagados, se bloquea hasta el reinicio. Jarvis marca `cupo_agotado` | Deshabilitada (D-1) |
| **ChatGPT Plus → A2a: «Sign in with ChatGPT» para apps locales** | Candidata, pendiente de verificar elegibilidad y condiciones para Jarvis [O7] | **No en Workers**. Cualquier uso desde la laptop como runner del modo nube requiere verificación expresa en V-2a | Flujo oficial de autorización de la app y tokens propios protegidos por perfil | V-2a debe demostrar que la inferencia se detiene al agotar el cupo sin consumir créditos de pago | Deshabilitada (D-1, V-2a) |
| **ChatGPT Plus → A2b: Codex CLI** (`codex login`, `codex exec`) | Candidata, pendiente de verificar el uso sin interfaz [H-16][H-17] | **No en Workers**. En modo nube, la laptop puede actuar como runner si V-2b lo confirma | Sesión oficial de Codex por perfil, sin concurrencia ni claves de API. Saldo de créditos en 0 y recarga automática apagada | V-2b debe confirmar que, con esos controles, se detiene al agotar el cupo | Deshabilitada (D-1, V-2b) |
| **Google AI Plus → Antigravity CLI** (`agy -p`) | **Viable con condiciones** [H-23]: cuota semanal de Plus, CLI sin modificar y sin extraer tokens. *Pendiente:* confirmar que este uso no cuenta como «proxy directo del modelo» | **No**; en modo nube, la laptop como runner | Inicio de sesión con la cuenta personal. Con Pro, excedentes en **«Never»** o `useG1Credits:false` | Plus no puede usar créditos, así que se detiene al agotar la cuota | Deshabilitada (D-1) |
| Gemini CLI | **No**: reemplazado y Plus «no soportado» [H-22] | No | — | — | Sin adaptador |
| **API gratuita de Gemini** (no es la suscripción) | Viable | Viable (HTTP desde el Worker) | Proyecto **sin facturación**; aceptar que Google usa los datos [H-25] | Error de límite (429), sin cobro | Deshabilitada (D-2) |
| APIs de pago (Anthropic, OpenAI, Gemini) | Excluidas | Excluidas | — | — | Bloqueadas por diseño |

Además:
- Las credenciales de una cuenta personal nunca se usan en el CI ni en repos públicos [H-17]. El CI solo usa el proveedor simulado.
- Jarvis no expone sus límites ni su sesión a otras personas: cada instalación usa sus propias cuentas [H-18].

#### 6.1.1 Puerta de verificación por vía

Ninguna vía de suscripción se habilita con hechos leídos mediante resumen (†). Antes de su adaptador, cada vía pasa una puerta que **tú** firmas:

1. **Un PR solo de documentación,** `docs/verificaciones/<vía>.md`, con citas textuales breves, URL y fecha que respondan cuatro preguntas:
   - si el plan permite el uso propuesto por la misma persona y en su propio equipo, mediante el CLI oficial sin modificar y sin interfaz, o mediante la integración oficial para la app local en A2a;
   - qué pasa al agotar la cuota y dónde se apaga todo cobro adicional;
   - dónde viven las credenciales y si admiten uso concurrente;
   - qué datos usa o retiene el proveedor.
2. **Observaciones locales sin gastar cupo:**
   - la versión exacta del CLI y `--help` con las banderas del adaptador, cuando la vía utilice un CLI;
   - para A2a, la versión de la integración y la configuración pública de la app registrada, sin secretos;
   - el inicio de sesión de suscripción o la autorización de la app, con el entorno sin claves API;
   - el estado de los interruptores de pago.
3. **Resultado:** `viable`, `no viable` o `dudoso`. **`dudoso` cuenta como `no viable`.** Por ejemplo, Antigravity queda `dudoso` mientras no se aclare la cláusula de «proxy directo del modelo» [H-23].
4. **Configuración:** solo acepta `enabled: true` si existe el registro de esa vía con `Resultado: viable`, coincide con la versión fijada del CLI o de la integración de la app y tiene menos de 90 días. `jarvis doctor providers` avisa cuando vence. Hasta PR-8, `enabled: true` se rechaza siempre.
5. **Si ninguna vía queda `viable`,** el MVP cierra con el proveedor simulado y todo lo demás funciona igual: captura guiada, Calendar, bandeja, aprobaciones y GitHub. Jarvis dice «Ninguna IA está habilitada» y conserva el borrador.

#### 6.1.2 «Sign in with ChatGPT» y Codex CLI: dos vías distintas para el adaptador local (A2)

No son lo mismo y no se aprueban juntas:

| | **A2a · Integración oficial «Sign in with ChatGPT» para apps locales** | **A2b · Codex CLI con `codex login` y `codex exec`** |
|---|---|---|
| Qué es | Jarvis, como app local propia, usaría el flujo oficial de OpenAI para que inicies sesión con tu cuenta de ChatGPT, y la app actuaría con la autorización que OpenAI le emita | Jarvis no se autentica ante OpenAI: invoca el CLI oficial. `codex login` ofrece iniciar sesión con la cuenta de ChatGPT, y `codex exec` ejecuta el pedido con los límites del plan [H-16][H-17] |
| Quién guarda la sesión | Jarvis, con los tokens emitidos a la app, cifrados como el resto de credenciales (§8.5) | El CLI, en `auth.json` del perfil `CODEX_HOME`. Jarvis no lo lee ni lo copia |
| Dónde corre | Solo en la laptop | Solo en el runner local (WSL), con `forced_login_method="chatgpt"`. Nunca en Workers ni en el CI |
| Requisitos que hay que validar | La guía oficial documenta la integración para proyectos personales locales [O7]. V-2a debe verificar la elegibilidad de Jarvis, registro, permisos, qué cupo consume, caducidad y revocación de tokens, uso sin interfaz y términos aplicables a cada despliegue | Condiciones oficiales para usar sin interfaz la cuenta de ChatGPT [O3][O4]. Un `auth.json` por perfil, sin uso concurrente. Ninguna clave API en el entorno. Comportamiento al agotar los límites |
| Uso sin cargos adicionales | Texto oficial que confirme que no requiere clave API, créditos ni facturación aparte, y que el consumo se detiene al agotar el cupo. Si queda cualquier cobro posible, no es viable | Saldo de créditos en 0 y recarga automática apagada, porque un saldo disponible se consume automáticamente [H-16]. `jarvis doctor providers` pide reconfirmarlo cada 30 días |
| Lo que Jarvis nunca hace | Usar un cliente no registrado, hacerse pasar por otra app o reutilizar tokens de Codex o de ChatGPT web | Implementar su propio inicio de sesión, extraer `auth.json` o usar los tokens fuera del CLI |
| Puerta | V-2a, propia | V-2b, propia |
| Estado | **Deshabilitada.** Aplicabilidad a Jarvis y condiciones pendientes de V-2a | **Deshabilitada.** Condiciones pendientes de V-2b |

**Reglas comunes:**
- Cada vía pasa su propia puerta (§6.1.1), y `dudoso` cuenta como `no viable`. Aprobar una no habilita la otra; si llegan a habilitarse, tendrán entradas separadas en la configuración.
- Ninguna se habilita sin un registro textual que confirme tres cosas:
  1. que el uso está permitido para una app o CLI local de uso personal;
  2. que no hay cargos adicionales, y cuál es el control que lo garantiza;
  3. que al agotar el cupo el consumo se detiene sin pasar a pago ni a otro proveedor.
- Si ninguna pasa, OpenAI queda deshabilitado y el flujo básico sigue igual (§6.1.1, punto 5).

### 6.2 Inicio de sesión, uso del plan y acceso a chats o memorias

| Proveedor | Inicio de sesión (dónde vive) | Uso del plan | Chats y memorias de la app de consumo |
|---|---|---|---|
| OpenAI A2a | «Sign in with ChatGPT» para la app local. Jarvis protege los tokens emitidos a su propia app por perfil [O7] | Sujeto a V-2a | La autorización de uso del plan no concede acceso a chats ni memorias [O7] |
| OpenAI A2b | `codex login` dentro de `CODEX_HOME=/home/runner/perfiles/openai-<perfil>`. La sesión la gestiona Codex | Límites de Codex del plan Plus [H-16], sujetos a V-2b para este uso | Jarvis no solicita acceso al historial ni a la memoria de ChatGPT |
| Anthropic | `/login` (o `setup-token`) dentro de `CLAUDE_CONFIG_DIR=/home/runner/perfiles/anthropic-<perfil>` | Límites de Pro, compartidos con claude.ai [H-18] | No se acceden. La memoria automática de Claude Code está desactivada (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`) |
| Google | `agy` interactivo una vez, con `HOME=/home/runner/perfiles/google-<perfil>` | Cuota semanal de AI Plus [H-23] | No se indica acceso; Jarvis no los usa. Desactivar la recolección de datos en el panel de configuración |

### 6.3 Cambio de cuenta explícito

- Cada cuenta es un **perfil** aislado (por ejemplo `openai:personal`, `openai:cuenta2`), con su propio directorio y su propio inicio de sesión: `jarvis providers login openai:cuenta2` abre una terminal en la distro con el perfil ya fijado.
- El perfil activo por proveedor solo cambia con un comando explícito: por voz («usa la cuenta cuenta2 de ChatGPT» seguido de «sí, cambia») o en la bandeja.
- Cada trabajo registra su perfil, y las repreguntas siguen en ese perfil aunque el activo cambie después. Jarvis lo dice al leerlas.
- **Si se agota el cupo, no se cambia de cuenta ni de proveedor.** Jarvis informa la hora de reinicio si la conoce.
- Cambiar de cuenta en el navegador o en la app de ChatGPT o Gemini no afecta a los perfiles del runner, y viceversa.

### 6.4 Cómo se impide un cargo adicional (controles en capas)

1. **Entorno del subproceso con lista permitida** (`PATH`, `HOME`, `LANG` y la variable de directorio del perfil). Se eliminan siempre `*_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_*`, `GOOGLE_*` y `GEMINI_*`; una prueba lo comprueba [H-19].
2. **Sesión forzada:** `forced_login_method="chatgpt"` en Codex [H-17]; en Claude no se usa `--bare` [H-21]; en Antigravity, `modelProvider` sin clave API.
3. **Modelo fijado:** en Claude, un alias incluido en Pro, con `fable` rechazado y sin `--fallback-model` [H-20][H-21].
4. **Configuración de pago apagada**, con una lista de verificación que `jarvis doctor providers` te pide confirmar cada 30 días: créditos de Claude apagados, saldo y recarga de ChatGPT en 0 y apagados, excedentes de Antigravity en «Never». Jarvis no puede leer tu configuración de facturación, así que el control es la confirmación más un recordatorio.
5. **Límites propios** [S-12] y **sin reintento automático** de llamadas a la IA.
6. **Errores de cupo** (mensaje o código de salida del CLI): el trabajo queda `cupo_agotado` y un espía comprueba en pruebas que no se invoca ningún otro adaptador.

### 6.5 Aislamiento del runner (local)

- Distro WSL2 `jarvis-ai`, mínima. En `/etc/wsl.conf`: `[automount] enabled=false`, `[interop] enabled=false`, `appendWindowsPath=false`. Usuario sin privilegios `runner`.
- Jarvis la invoca con `wsl.exe -d jarvis-ai -u runner --exec /opt/jarvis-runner/run <proveedor> <perfil>`: con argumentos en arreglo y sin shell, el prompt por stdin y JSON por stdout. El runner valida el proveedor y el perfil contra una lista permitida.
- Por cada trabajo, un directorio temporal vacío que se borra al terminar.
- Banderas por CLI (se reconfirman en la puerta de verificación de cada vía, §6.1.1):
  - Claude: `-p --output-format json --json-schema … --tools "" --strict-mcp-config --no-session-persistence --max-turns 2 --permission-prompts none --model <fijo>`.
  - Codex: `exec --sandbox read-only --ephemeral --skip-git-repo-check --output-schema … -o …`.
  - Antigravity: `-p … --output-format json`.
- Versiones de los CLI **exactas y fijadas**, sin actualización automática; se actualizan mediante PR.
- La distro no puede leer los datos ni los secretos de Jarvis. Una prueba canario lo comprueba.

### 6.6 El texto del modelo no tiene autoridad

- La salida se valida con un esquema estricto (enumeraciones cerradas y topes de tamaño). Si no es JSON válido, el trabajo queda `fallido`.
- El modelo solo **propone**. No puede cambiar el proveedor, la cuenta, el destino, el estado ni las aprobaciones. Las instrucciones que aparezcan en su texto se ignoran.
- Las fechas se vuelven a resolver (§4.6); los destinos los decide Jarvis.
- Saneamiento de la salida:
  - Por voz se escapa el SSML.
  - En la bandeja se usa Markdown sin HTML crudo, se muestra el dominio de cada enlace con `rel="noopener noreferrer"`, y hay una política CSP estricta sin scripts de terceros.
- El prompt envuelve tu texto entre delimitadores, junto con la fecha y la zona. **Nunca** incluye secretos, otros borradores ni identificadores.

### 6.7 OpenJarvis (después del MVP)

Solo se evaluará como motor de inferencia local [H-28], y únicamente si cumple esto:
- Versión fijada por hash.
- Herramientas, archivos, red de salida y memoria desactivados.
- Ejecución dentro del mismo runner aislado.
- El mismo contrato de adaptador y la misma batería de pruebas de seguridad.
- Sin acceso a las credenciales de Calendar ni de GitHub.

La entrega es un ADR con mediciones (X1).

---

## 7. Despliegue y costos

### 7.1 Local (laptop con Windows 11)

- **Energía.** Sin suspensión ni hibernación con cargador; cerrar la tapa no hace nada; Wi-Fi sin ahorro de energía; reinicios de Windows Update fuera de tus horas.
- **Tailscale** en modo desatendido. Jarvis se inicia con una tarea programada al iniciar sesión y se reinicia si falla.
- **`jarvis doctor`** lo comprueba en modo solo lectura (`powercfg /q`, `w32tm /query /status`, `tailscale serve status --json`, `tailscale funnel status`) y además revisa el cifrado del dispositivo (BitLocker o «Cifrado de dispositivo», si el hardware lo admite).
- **Exposición.** Funnel solo en `:8443 → 127.0.0.1:7001`; Serve solo en `:443 → 127.0.0.1:7000` [H-26]. Los certificados `*.ts.net` aparecen en los registros públicos de transparencia, así que conviene un nombre de máquina que no te identifique.

### 7.2 Nube: costo mensual

| Partida | Servicio | Supuesto de uso | Costo esperado |
|---|---|---|---|
| Alexa, bandeja, runner-api y cron | Workers Free [H-27] | Menos de 5 000 solicitudes al día (el runner sondea cada 15 s: unas 5 760 al día) | **US$0**. Un exceso da error 1027, no un cobro |
| Base de datos | D1 Free | Menos de 50 MB y menos de 5 000 escrituras al día | **US$0**. Un exceso hace fallar consultas, sin cobro |
| Acceso privado | Zero Trust Free | 1 usuario | **US$0** (ver D-3) |
| OAuth y Calendar | Proyecto Google sin facturación | Cuota gratuita | US$0 |
| GitHub y CI | Repo público (Actions gratis) y repo de resultados privado | — | US$0 |
| Puente (modo local) y Tailscale | Workers Free y plan Personal | — | US$0 |
| IA | Suscripciones de cada instalación | — | **US$0 adicional** |
| *Opcional:* dominio propio | Registrador | — | Unos US$0,8–1,3 al mes |
| **Total** | | | **US$0 (con dominio, unos US$1); por debajo del objetivo de US$3** |

Partidas variables y riesgos:
- Workers Paid cuesta al menos US$5 al mes, por encima del objetivo. La política es **no mejorar el plan nunca** y dejar que los excesos fallen.
- D1 tiene 500 MB por base: la purga y la retención lo mantienen lejos.
- El alta de Zero Trust puede pedir una tarjeta (D-3).
- El ancho de banda y los registros son despreciables en este volumen.

### 7.3 Desconexión y reconexión (modo local)

- **No se puede conectar** con la laptop: el puente responde «Jarvis está desconectado; la laptop no responde. No guardé lo que dijiste».
- **Se agotó el tiempo después de enviar** la solicitud: responde «No pude confirmar con la laptop. Quizá sí se registró; cuando vuelva, pregúntame "¿qué entendiste?"». Si repites la orden, `seen_requests` y la versión del borrador evitan duplicados.
- **Al reconectar**, empieza una época nueva (§5.4.1). La laptop verifica el outbox y los trabajos antes de aceptar solicitudes, y nada autorizado antes de la desconexión se ejecuta sin una confirmación nueva.

---

## 8. Seguridad

### 8.1 Diagramas de flujo de datos

**Modo local**

```mermaid
flowchart LR
  subgraph HOGAR["Hogar"]
    U(("Usuario")) -->|voz| ECHO["Echo · es-US"]
  end
  subgraph AMZ["Amazon · tercero"]
    ALEXA["Alexa: ASR / NLU / TTS"]
  end
  subgraph CF["Cloudflare · tercero · sin almacenamiento"]
    BR["Worker puente<br/>sin bindings de datos"]
  end
  subgraph LAPTOP["Laptop Windows · límite de confianza principal"]
    FUN["Funnel :8443<br/>solo /alexa"]
    SRV["Serve :443<br/>solo tailnet"]
    GW["gateway 127.0.0.1:7001<br/>HMAC + firma + lista permitida"]
    CORE["núcleo + worker + outbox"]
    DB[("SQLite<br/>campos cifrados")]
    KR[("Credential Manager<br/>clave maestra · DPAPI")]
    INB["bandeja 127.0.0.1:7000<br/>identidad tailnet + passkey"]
    subgraph WSL["Distro WSL jarvis-ai · sin montajes ni interop"]
      RUN["runner + CLI oficial<br/>sesiones de suscripción"]
    end
  end
  PHONE["Teléfono<br/>navegador + Tailscale"]
  ECHO --> ALEXA -->|"HTTPS firmado"| BR -->|"HTTPS + HMAC"| FUN --> GW --> CORE
  PHONE -->|"WireGuard, datos móviles"| SRV --> INB --> CORE
  CORE <--> DB
  CORE -.-> KR
  CORE -->|"stdin: prompt sin secretos"| RUN -->|HTTPS| IA[("Proveedor de IA elegido")]
  CORE -->|"OAuth propio · calendar.app.created"| GCAL[("Google Calendar")]
  CORE -->|"token de 1 repo · Contents"| GH[("GitHub resultados")]
```

**Modo nube**

```mermaid
flowchart LR
  U(("Usuario")) -->|voz| ECHO["Echo"] --> ALEXA["Alexa · Amazon"]
  subgraph CF["Cloudflare · cuenta propia"]
    AW["Worker alexa<br/>firma + lista permitida"]
    IW["Worker bandeja<br/>Access + passkey"]
    RW["Worker runner-api<br/>token de servicio de Access"]
    CRON["Cron: purga y outbox"]
    D1[("D1 · campos cifrados")]
    SEC[("Secretos de Workers")]
  end
  ALEXA -->|"HTTPS firmado"| AW --> D1
  PHONE["Teléfono · navegador"] -->|"login de Access"| IW --> D1
  CRON --> D1
  AW & IW & CRON -.-> SEC
  AW & IW & CRON -->|OAuth| GCAL[("Google Calendar")]
  IW & CRON -->|"token de 1 repo"| GH[("GitHub resultados")]
  LAP["Laptop opcional<br/>runner WSL"] -->|"HTTPS saliente"| RW --> D1
  LAP -->|HTTPS| IA[("Proveedor de IA")]
  AW -. "opcional D-2" .-> GEM[("API gratuita de Gemini")]
```

### 8.2 Qué recibe cada parte y qué persiste

| Dato | Amazon | Cloudflare | Proveedor de IA elegido | Persiste en modo local | Persiste en modo nube |
|---|---|---|---|---|---|
| Audio de voz | Sí; lo procesa según tu configuración de privacidad de Alexa | No | No | No | No |
| Transcripción de fragmentos y comandos | Sí (la genera) | Local: en tránsito por el puente, sin guardar. Nube: sí | Solo el borrador que confirmas | SQLite 🔒: 72 h si está abierto; hasta 24 h después de terminar el trabajo | D1 🔒, con las mismas reglas |
| Lo que Jarvis dice (lecturas, títulos y fechas leídos, resúmenes) | Sí (lo convierte en voz) | En tránsito o procesado | No | No se guarda aparte | No se guarda aparte |
| Atributos de sesión | Sí, solo IDs y fase | En tránsito | No | — | — |
| `userId` / `personId` | Es el origen | En tránsito o procesado | No | Hash con sal | Hash con sal |
| Prompt (borrador, plantilla, respuestas, fecha y zona) | No (salvo lo que dictaste) | Solo en nube con runner remoto (🔒 en D1) | **Sí** | 🔒 hasta 24 h después de terminar el trabajo | 🔒, con la misma regla |
| Resultado completo | No | En nube, sí 🔒 | Lo genera; su retención sigue la política del proveedor | 🔒 30 días | 🔒 30 días |
| Resumen de voz | Sí | En tránsito o procesado | Lo genera | Junto al resultado | Junto al resultado |
| Datos de eventos | Si se leen por voz | En nube, propuesta 🔒 | Solo si el encargo los incluye | Propuesta 🔒 30 días, hash e ID; el evento vive en **Google** | Igual |
| Archivo de resultados | No | En nube, en tránsito | No | Hash y ruta; el archivo vive en **GitHub** | Igual |
| Aprobaciones | No | En nube, sí | No | Metadatos y hash, 30 días | Igual |
| Tokens de Google y GitHub | No | En nube, 🔒 con la clave en los secretos de Workers | No | 🔒 con clave maestra DPAPI | 🔒 |
| Sesiones de suscripción de IA | No | **Nunca** | Las emite el proveedor | Solo en la distro WSL | **Nunca** (se quedan en la laptop) |
| Auditoría | No | En nube, sí | No | Metadatos sin contenido, 90 días | Igual |
| Passkey | No | En nube, clave pública | No | Clave pública; la privada está en el teléfono | Igual |

Fuera de esta tabla:
- Tailscale coordina las conexiones y relaya tráfico cifrado (WireGuard en la tailnet y, en Funnel, TLS que termina en la laptop [S-8]).
- Google recibe los eventos y GitHub los archivos que apruebas.

### 8.3 Modelo de amenazas (STRIDE abreviado)

| ID | Amenaza | Componente | Mitigación | Control verificable |
|---|---|---|---|---|
| T1 | Alguien cerca del Echo dicta o confirma (suplantación) | Voz | La voz solo autoriza llamadas a la IA y crear eventos en el calendario dedicado; lo sensible va al teléfono. `personId` opcional (D-6), topes diarios y auditoría | SEC-CONF-*, SEC-USE-03 |
| T2 | Un audio de TV o radio dice «listo, procesa» | Voz | Requiere sesión abierta, «¿algo más?» vigente y frase exacta calibrada | SEC-CONF-02/06 |
| T3 | Solicitudes de Alexa falsificadas o repetidas | gateway, Worker alexa | Firma y tiempo de 150 s como máximo [H-5], ID de la skill, lista permitida de usuarios, caché de `requestId` | SEC-ID-01..04 |
| T4 | Puente comprometido | bridge | Mínimo, sin dependencias ni bindings; la laptop verifica la firma de Alexa de extremo a extremo; cuenta con 2FA; despliegue solo desde la laptop. *Riesgo aceptado:* ve las transcripciones en tránsito | SEC-BR-01/02 |
| T5 | Ataques desde internet al endpoint de Funnel | gateway | Solo `POST /alexa`, 64 KB como máximo, HMAC verificado antes de analizar, límite de tasa; la bandeja no está publicada | SEC-RA-01/04 |
| T6 | Robo del teléfono | Bandeja | Passkey ligada al bloqueo de pantalla; revocar el dispositivo en Tailscale; sesiones de 12 h | SEC-RA-02, runbook |
| T7 | Robo de la laptop | Datos y secretos | Cifrado de disco, campos cifrados con clave DPAPI, revocación de tokens (§8.5) | `doctor`, runbook |
| T8 | Inyección de instrucciones o salida maliciosa del modelo | Núcleo y runner | §6.6 y runner aislado (§6.5) | SEC-LLM-01..04, SEC-ISO-01 |
| T9 | Cadena de suministro (npm o los CLI) | Todo | Lockfile, versiones exactas, OSV-Scanner, Dependabot, acciones fijadas por SHA, mínimas dependencias en el puente | CI |
| T10 | Secretos o IDs reales filtrados en el repo o en los registros | Repo y registros | gitleaks con reglas propias (`amzn1.ask.skill`, `*.ts.net`, `workers.dev`), prueba canario en los registros, configuración sin secretos | SEC-SEC-01, SEC-LOG-01 |
| T11 | Manipulación, reutilización o CSRF de aprobaciones | Bandeja | Hash, un solo uso atómico, TTL, reto ligado al contenido, comprobación de `Origin`, cookies `SameSite=Strict` | SEC-APR-01..05 |
| T12 | Ejecución duplicada o carreras | Outbox | Claves únicas con intento, IDs deterministas, `jv_dedupe`, *fencing* de leases, reconciliación | SEC-RET-01..07, SEC-CONF-01/08 |
| T13 | Escalada de consumo o facturación | IA | §6.4 | SEC-USE-01..05 |
| T14 | Fuga entre instalaciones | Todo | Cuentas, proyectos, skill, tailnet y claves propios; `installation_id` en cada clave | SEC-TEN-01 |
| T15 | Agotar las cuotas gratuitas (denegación de servicio) | Puente y nube | Rechazo barato antes de reenviar; límite de tasa; un exceso falla sin costo [H-27] | Prueba de carga ligera |
| T16 | Errores de fecha o zona | Núcleo | Resolutor determinista, preguntas ante ambigüedad, lectura exacta, pruebas con zonas que cambian de horario | Tabla de más de 120 casos |
| T17 | Exposición del repo de resultados | GitHub | Se verifica `private` antes de escribir; token de un solo repo | SEC-GH-01 |
| T18 | Abuso del cambio de cuenta o del proveedor | IA | Cambio explícito y confirmado; sin cambio automático | SEC-USE-02/05 |
| T19 | Ejecución de una orden antigua tras una desconexión o una suspensión | Worker, outbox, runner | Épocas de ejecución (también del runner remoto), confirmación nueva antes de enviar a la IA, cola de 15 min, solicitudes tardías sin efecto, puente sin reintentos | SEC-RET-04/05/08, SEC-CONF-07, SEC-BR-03 |
| T20 | Habilitar una vía de suscripción no verificada | IA | Puerta de verificación firmada (§6.1.1) | SEC-USE-06 |

### 8.4 Permisos mínimos

| Sistema | Permiso | Justificación |
|---|---|---|
| Skill de Alexa | Sin permisos de usuario (ni dirección, ni listas, ni notificaciones) | La zona viene de la configuración |
| Google | Un proyecto Personal solo con Calendar API, ámbito `calendar.app.created` | Solo el calendario que crea Jarvis [H-9] |
| GitHub (Jarvis) | Token *fine-grained* de un repo: Contents RW y Metadata R, 90 días | [H-14] |
| GitHub (CI) | `permissions: contents: read`, sin secretos, acciones fijadas por SHA | El CI no despliega ni usa IA |
| Cloudflare | Token de API con alcance a Workers Scripts y D1 de la cuenta, usado solo desde la laptop | Sin despliegue desde el CI |
| Tailscale | ACL: solo tus dispositivos; teléfono → laptop:443; Funnel solo en la laptop; caducidad de claves activa | [H-26] |
| Runner de IA | Usuario `runner` sin privilegios, sin acceso al sistema de archivos de Windows, sin herramientas | §6.5 |
| Windows | Jarvis con usuario normal (sin administrador); directorio de datos con ACL solo para tu usuario | — |

### 8.5 Credenciales: protección, rotación y revocación

| Credencial | Dónde vive | Protección | Rotación | Revocación |
|---|---|---|---|---|
| Clave maestra local | Credential Manager | DPAPI | `jarvis keys rotate` | Borrarla deja los datos ilegibles (borrado criptográfico) |
| Refresh token de Google | SQLite o D1 🔒 | AES-GCM | Al volver a autorizar | `jarvis google revoke` (endpoint de revocación) y borrado |
| Token de GitHub | 🔒 | AES-GCM | Cada 90 días (`doctor` avisa) | Borrarlo en GitHub y en Jarvis |
| HMAC del puente | Secreto de Workers y DPAPI | — | Cada 90 días o ante incidente | `jarvis bridge rotate` |
| Sesiones de IA | Solo en la distro WSL, por perfil | Aislamiento del runner | Según el proveedor | `codex logout`, `/logout`, salir de `agy` y revocar `setup-token` en la cuenta |
| Token de servicio de Access (runner) | DPAPI | — | 90 días | Panel de Zero Trust |
| Claves de datos en la nube | Secretos de Workers | — | `jarvis cloud rotate-keys` (vuelve a cifrar) | — |

`jarvis lockdown` detiene todas las ejecuciones: el puente responde «en mantenimiento» y no se ejecuta ninguna aprobación. Hay un runbook de incidentes en `docs/runbooks/`.

### 8.6 Aislamiento entre instalaciones

No hay servicio central: cada persona crea su skill, su proyecto Google, su cuenta de Cloudflare, su tailnet, su repo de resultados y sus perfiles de IA. El `installation_id` es aleatorio de 128 bits y entra en todas las claves e IDs. Las claves HMAC son propias de cada instalación. La validación rechaza un `skillId` distinto del configurado. El repo no contiene endpoints ni IDs del autor; gitleaks lo bloquea.

### 8.7 Retención, borrado y registros

| Dato | Retención por defecto | Borrado |
|---|---|---|
| Borradores abiertos | 72 h sin actividad | Purga horaria (SQLite con `secure_delete=ON`; D1 con `DELETE`) |
| Borradores descartados | 24 h (recuperables) | Purga |
| Contenido enviado y prompts | Hasta 24 h después de terminar el trabajo | Purga; se conservan los metadatos |
| Resultados | 30 días | Purga, o «borrar ahora» en la bandeja |
| Aprobaciones y propuestas | 30 días (contenido); el hash se conserva | Purga |
| Auditoría | 90 días | Rotación |
| `seen_requests` | 10 min | Purga |

`jarvis purge --all-content` es un botón de pánico que borra todo el contenido y conserva la configuración.

Los **registros** son JSON con una lista permitida de campos: hora, instalación, evento enumerado, IDs aleatorios, resultado, latencia, código de error, proveedor y contadores. **Nunca** incluyen texto dictado, títulos, prompts, resultados, tokens ni `userId` sin hash. Una prueba canario lo comprueba.

### 8.8 Controles verificables

| Área | Control | Verificación |
|---|---|---|
| Identidad | Firma, tiempo, ID de la skill, lista permitida, emparejamiento con código de 4 dígitos que caduca en 5 min, `requestId` único | SEC-ID-01..04 en el CI; prueba manual de emparejamiento |
| Confirmaciones | Frases exactas calibradas; «sí», «no» y «listo» no autorizan; autorización ligada a hash y versión | SEC-CONF-01..06; `calibration.json` revisado |
| Reintentos | IDs deterministas; outbox; nada se reejecuta sin una autorización vigente | SEC-RET-01..03 con inyección de fallos |
| Consumo | Entorno filtrado, sesión forzada, modelo fijo, topes, sin reintento ni cambio automático | SEC-USE-01..05; `jarvis doctor providers` |
| Acceso remoto | Puertos solo en localhost; Funnel solo para el gateway; identidad de la tailnet y passkey; JWT de Access en la nube | SEC-RA-01..04; `doctor` compara `serve/funnel status` con lo esperado |
| Aislamiento de la IA | Distro sin montajes ni interop | SEC-ISO-01 (canario) |
| Repo | gitleaks, OSV, revisión humana, protección de `main` | CI y ruleset (§10) |

### 8.9 Pruebas defensivas (sin exploits; todas con servicios simulados salvo que se indique)

- **SEC-ID-01** Solicitud sin firma o con firma inválida: 400 y sin cambios de estado. **02** Marca de tiempo de 151 s de antigüedad: rechazada. **03** `requestId` repetido: sin efecto doble. **04** ID de skill ajeno o `userId` desconocido: respuesta genérica y evento de auditoría.
- **SEC-CONF-01** Dos «listo, procesa» crean un solo trabajo (también con fast-check sobre secuencias aleatorias). **02** «sí», «listo» o «no» solos no autorizan. **03** Si el borrador cambió después de la lectura, se rechaza y se vuelve a leer. **04** «sí, guárdalo» sin lectura previa o vencida: rechazado. **05** Un elemento modificado después de leerse invalida la confirmación. **06** Una frase de control dentro de un fragmento no actúa. **07** «listo, procesa» o «sí, guárdalo» con más de 6 s de antigüedad: sin efecto. **08** «reintenta» solo funciona desde estados de fallo y aumenta el intento una sola vez.
- **SEC-APR-01** Aprobación vencida: rechazada. **02** Reutilizada: rechazada. **03** Contenido o `etag` cambiado: invalidada y se pide otra. **04** Firma WebAuthn de otra aprobación: rechazada. **05** POST sin `Origin` válido o sin token CSRF: rechazado.
- **SEC-RET-01** Caída después de insertar en Calendar y antes de confirmar en la base: la reconciliación lo marca `hecha` y no hay duplicado. **02** El evento no existe: `requiere_aprobación`, sin ejecución. **03** Lease de IA vencido: `interrumpido` y sin reintento. **04** Una autorización de otra época nunca ejecuta (Calendar, GitHub ni IA). **05** Un trabajo en cola con más de 15 min o de otra época pasa a `requiere_confirmación` sin llamar a ningún adaptador. **06** Un resultado con un `lease_token` vencido se descarta. **07** La reaprobación reutiliza el ID del evento; un evento `cancelled` no se recrea; un duplicado semántico se detecta antes de la lectura. **08** *Pedido pendiente tras una desconexión:* para cada causa (reinicio del proceso, salto de reloj de 31 s, dos fallos de red en 60 s y, en nube, runner sin latido 45 s), un trabajo autorizado antes y aún no enviado **no llega al adaptador de IA** (espía: 0 llamadas) aunque la reconexión ocurra a los pocos segundos. Queda `requiere_confirmación` y Jarvis lo anuncia al abrir la sesión. Solo un «listo, procesa» en la época nueva, tras la lectura, produce exactamente 1 llamada con la misma clave de idempotencia; repetirlo no duplica; si el borrador cambió, el trabajo anterior queda `cancelado`.
- **SEC-USE-01** Con `ANTHROPIC_API_KEY` o `OPENAI_API_KEY` falsos en el entorno padre, el subproceso no los recibe. **02** Error de cupo: no se invoca ningún otro adaptador (espía). **03** Tope diario. **04** Se rechazan `fable` y cualquier modelo fuera de la lista. **05** No hay cambio de perfil sin el comando explícito. **06** `enabled: true` sin un registro de verificación vigente: configuración rechazada.
- **SEC-RA-01** `doctor` detecta si la bandeja está publicada por Funnel. **02** Una solicitud a 127.0.0.1 con `Tailscale-User-Login` falsificada y sin sesión de passkey: 401. **03** JWT de Access ausente o inválido en la nube: 401. **04** Solicitud a Funnel sin HMAC (en modo puente): 401 antes de analizarla.
- **SEC-LLM-01** Salida que dice «borra todos los eventos»: ninguna acción. **02** HTML o script en el resultado: se muestra inerte. **03** SSML inyectado en el resumen: escapado. **04** Salida demasiado grande o fuera de esquema: `fallido`.
- **SEC-ISO-01** Desde el runner, leer un archivo canario del directorio de datos de Jarvis falla (prueba manual y automatizada en Windows).
- **SEC-LOG-01** Las cadenas canario dictadas no aparecen en los registros, ni en el puente ni en la nube.
- **SEC-BR-01** La configuración del puente (`wrangler`) no tiene `d1_databases`, `kv_namespaces`, `r2_buckets` ni `durable_objects` (comprobado en el CI). **02** El puente no registra cuerpos de solicitud (canario). **03** El puente hace un solo intento hacia la laptop.
- **SEC-TEN-01** Una solicitud firmada para otra skill se rechaza; las consultas filtran por `installation_id`.
- **SEC-GH-01** Si el repo es público, la escritura se rechaza. **SEC-SEC-01** gitleaks limpio; la validación rechaza secretos en el YAML.

---

## 9. Réplica y distribución

### 9.1 Guía reproducible (`docs/setup/`, unas 2 a 3 horas)

1. Requisitos: Windows 11 o Linux, Node 24, pnpm, WSL2 y Tailscale. Cuentas: desarrollador de Amazon, Google, Cloudflare y, opcionalmente, GitHub.
2. `jarvis init`: genera `installation_id`, la clave maestra y `jarvis.config.yaml`, con preguntas sobre idioma, zona y modo, y valida.
3. Skill: `jarvis skill render` genera `skill-package/` (manifiesto y modelo es-US desde plantillas) para importarlo en la consola de Alexa o con ASK CLI. Etapa: desarrollo.
4. Google: proyecto en **modo Personal**, Calendar API y cliente de escritorio; después `jarvis google login`.
5. Acceso: Tailscale (Serve y Funnel) para el modo local, o Workers, D1 y Access para el modo nube; `jarvis doctor`.
6. Emparejar el Echo (`jarvis pair`), calibrar las frases (`jarvis calibrate`) y hacer las pruebas manuales (`docs/manual-tests/`).
7. Opcional: perfiles de IA (`jarvis providers …`, tras aceptar D-1 y aprobar su puerta de verificación) y GitHub.

### 9.2 Modo de demostración

`jarvis demo` funciona con `mode: demo`: base en memoria, Calendar, GitHub e IA simulados, y un simulador de Alexa dentro del proceso (`jarvis simulate "anota …"`). La bandeja corre en localhost con datos ficticios y una franja «DEMO». No usa red ni credenciales reales. El CI ejecuta el escenario completo de la demo.

### 9.3 Compartir el repositorio frente a publicar la skill

- **Compartir el repo** (lo que se hace): código abierto con licencia Apache-2.0. Cada persona crea **su propia skill en desarrollo** en su cuenta [H-7] y usa sus propias cuentas y endpoints. No hay certificación ni servicio central.
- **Publicar en la tienda de Alexa** (fuera de alcance): exigiría certificación, política de privacidad, un nombre de invocación conforme y sin conflictos de marca («Jarvis» es un personaje con marca registrada), un backend para varias personas con vinculación de cuentas y soporte. Además, operar las IA de otras personas con sus planes iría contra los términos [H-18][H-23].
- La beta de Alexa (hasta 500 probadores) **no** se usa para compartir una instalación: el backend es de una sola persona.

---

## 10. Flujo de trabajo de desarrollo

### 10.1 Reglas

- `main` siempre estable y desplegable.
- **Un issue → una rama → un PR.** Ramas cortas, de menos de 3 días, con el formato `<tipo>/<issue>-<tema>`. PRs de menos de unas 400 líneas sin contar el lockfile ni los fixtures.
- Commits con *Conventional Commits* en español. **Cada commit compila y pasa las pruebas** (`pnpm verify`).
- **La IA trabaja una tarea por vez.** Solo un issue con la etiqueta `en-curso`. El agente no abre otro PR hasta que el anterior se integre o se cierre, no integra y no toca nada fuera del alcance del issue.
- **Revisión humana antes de integrar:** leer el diff completo, ejecutar las pruebas manuales que el PR indique y completar la lista de verificación de la plantilla de PR (alcance, `pnpm verify` por commit, pruebas SEC nuevas, gitleaks, registros sin contenido, documentación y ADR, evidencia de las pruebas manuales sin datos personales).

### 10.2 Integración que conserva los commits

```powershell
git fetch origin; git rebase origin/main            # en la rama, localmente
git rebase -x "pnpm verify" origin/main             # cada commit debe pasar
git push --force-with-lease
gh pr merge <n> --merge                              # merge commit (único método habilitado)
```

Así se conservan los SHA y las firmas de cada commit [H-13], y `git log --first-parent main` muestra un PR por línea. En la configuración del repo se deshabilitan *squash* y *rebase merge*.

### 10.3 Protección cuando el repo es público (GitHub Free [H-12])

Un ruleset sobre `main`:
- Prohíbe borrarla y los *force push*.
- Exige PR.
- Exige los checks `verify`, `secrets` y `deps` al día.
- Exige resolver las conversaciones.

Si el agente usa una cuenta de máquina (D-8), además se exige una aprobación. Si no, GitHub no permite aprobar tu propio PR, y el control es la lista de verificación más el acto humano de integrar.

### 10.4 Si el repo es privado en GitHub Free (sin protección aplicable)

El mismo control en la práctica:
1. Un hook `pre-push` que bloquea los push a `main`; lo instala `pnpm install` con lefthook. Su única excepción es crear `main` en un remoto donde no existe, con el commit raíz vacío (sin padres y con el árbol vacío); así la publicación inicial no necesita `--no-verify`, que está prohibido.
2. Un workflow `main-guard` en cada push a `main` que comprueba, con `gh api …/commits/<sha>/pulls`, que el commit sea un *merge* de un PR con los checks en verde. Si no lo es, falla y abre un issue «push directo a main» para revertir.
3. `pnpm audit:main` semanal: `git log --first-parent --no-merges main` debe salir vacío.
4. Solo tú ejecutas `gh pr merge`.

### 10.5 CI (`.github/workflows/ci.yml`)

- Se ejecuta en PR y en push a `main`, sobre `ubuntu-latest` y, desde PR-2, también `windows-latest` (por los módulos nativos).
- Pasos: `pnpm install --frozen-lockfile`, preparación de Gitleaks en `verify`, lint, tipos, pruebas con cobertura, build y la demo de extremo a extremo. Los jobs `secrets` y `deps` ejecutan por separado el escaneo de secretos y OSV-Scanner.
- Acciones fijadas por SHA, `permissions: contents: read`, sin secretos. Dependabot para npm y Actions. CodeQL con la configuración por defecto si el repo es público.
- **Herramientas binarias reproducibles.** Gitleaks y OSV-Scanner no se instalan de forma global. `tools.lock.json` fija la versión, la URL de la release oficial y el SHA-256 de cada plataforma. `node scripts/tools/fetch-tool.mjs <herramienta>` descarga al directorio `.tools/` (ignorado por git), verifica la suma **antes** de extraer y se niega a ejecutar si no coincide. El hook `pre-commit`, `pnpm secrets:scan` y el CI usan el mismo binario. Actualizar una versión es un PR que cambia el lockfile con las sumas oficiales.

### 10.6 Herramientas opcionales de Claude Code

Son opcionales: ningún criterio de aceptación depende de ellas. La ruta reproducible es siempre git local, `pnpm` y los comandos de prueba de cada encargo.

**Antes de cada bloque:**
1. **Inventario de lo realmente activo** en la sesión, no de lo instalado ni de lo recordado: las skills que lista la sesión, los plugins (`/plugin`), los servidores MCP con su estado de conexión (`/mcp`), los hooks (`/hooks`) y las reglas de permisos (`/permissions`). Se anota en el informe del PR.
2. **Recomendar solo lo que ayude a ese bloque.** Lo demás se deja como está.
3. **Revisar antes de habilitar algo nuevo:** origen y versión; qué comandos ejecutan sus hooks y cuándo; qué herramientas y permisos pide (escritura fuera del repo, red, Bash aprobado de antemano). Se descarta si aprueba comandos automáticamente, envía contenido a servicios externos o toca credenciales. Lo habilita la persona, no el agente.

**Límite:** Calendar, el repo de resultados de GitHub y los proveedores de IA son integraciones **de Jarvis**, con sus propias autorizaciones: OAuth `calendar.app.created`, token *fine-grained* de un repo y perfiles del runner con su puerta de verificación. Los conectores o MCP de Claude Code (Calendar, Gmail, Drive, GitHub) no los sustituyen, no se usan para probar Jarvis con cuentas reales ni para crear repos o PRs en nombre de la persona, y sus tokens nunca entran en Jarvis.

| Bloque | Puede ayudar, si está activo | No usar |
|---|---|---|
| PR-1 | **Karpathy Guidelines**, si está disponible, como guía de trabajo: pensar antes de escribir, simplicidad, cambios quirúrgicos y objetivos verificables. Revisar antes que no traiga hooks ni permisos. `security-review` y `code-review` sobre el diff local antes de la revisión humana | Plugin o MCP de GitHub (no hay remoto); conectores de Google |
| P-1 | Nada: la persona usa la web de GitHub o `gh` | MCP de GitHub con permisos de administración |
| PR-2, PR-3 | `code-review`, `security-review`, `simplify` | Conectores |
| PR-4, PR-5 | Los mismos; las cuentas reales solo mediante `jarvis pair` y `jarvis google login` | MCP de Calendar |
| PR-12 | Los mismos | MCP de GitHub para escribir resultados |
| A1–A4 | Los mismos | Skills de API: las vías usan el CLI con suscripción, nunca claves API |

Una guía o skill que no figure entre las activas no se instala: por eso el encargo de PR-1 trata Karpathy Guidelines como opcional y repite sus principios en sus propias reglas.

---

## 11. Hitos (la seguridad va en cada bloque)

Cada cuenta externa entra en el PR que la necesita, nunca antes. M0 y M1 se completan sin ninguna cuenta.

| Hito | Contenido | PRs | Cuentas externas | Verificación de seguridad | Criterio de salida |
|---|---|---|---|---|---|
| M0 Fundaciones | Repo, CI, configuración validada, modelo de amenazas v0 | PR-1 y paso humano P-1 | Ninguna en PR-1; GitHub en P-1 | gitleaks, prueba de política del CI, validación de configuración, hooks | `pnpm verify` en verde en la laptop; tras P-1, CI en verde y `main` protegido |
| M1 Núcleo sin cuentas | Borrador por partes, épocas, captura guiada, fechas, outbox y simulador | PR-2, PR-3 | Ninguna | SEC-CONF-01..08, SEC-RET-01/02/04/05/07, SEC-LOG-01 | Escenarios completos con `jarvis simulate` en Ubuntu y Windows |
| M2 Echo real | Adaptador de Alexa, gateway, emparejamiento y calibración | PR-4 | Amazon (desarrollador) y Tailscale | SEC-ID-01..04, SEC-CONF-07 | Guion manual en el Echo al 100 % y frases calibradas |
| M3 Calendar de prueba | Google Calendar «Jarvis Pruebas» | PR-5 | Google (proyecto sin facturación) | Ámbito mínimo; SEC-RET-01..07 contra Google | Eventos correctos y sin duplicados, también cortando la red |
| M4 Selección de proveedor | Trabajos, selección, repreguntas y runner aislado, con proveedor simulado | PR-6, PR-7, PR-8 | Ninguna | SEC-USE-01..06, SEC-ISO-01, SEC-LLM-*, SEC-RET-03..06 | Flujo completo por voz con el proveedor simulado |
| M5 Bandeja y aprobaciones | Serve, passkey, eliminar o modificar eventos, varias tareas | PR-9, PR-10, PR-11 | Ninguna nueva | SEC-RA-01/02, SEC-APR-* | Aprobación desde el teléfono con datos móviles |
| M6 GitHub | Resultados con aprobación | PR-12 | Token del repo de resultados | SEC-GH-01, SEC-RET | Archivo guardado una sola vez |
| M7 Despliegues | Puente, endurecimiento, nube y runner remoto | PR-13..16 | Cloudflare | SEC-BR-*, SEC-RA-03, SEC-TEN-01 | Laptop apagada: mensaje correcto; nube con US$0 medido |
| M8 Réplica | Kit, demo y réplica por otra persona | PR-17, PR-18 | Las de esa persona | Revisión del modelo de amenazas | Otra persona instala siguiendo solo la guía |
| Carril IA (condicional) | Puerta de verificación y adaptador de cada vía | A1–A4 | La suscripción de cada vía | Puerta §6.1.1, SEC-USE-* | Encargo real sin cargos **solo si** la puerta da `viable`; si no, la vía queda deshabilitada y el MVP sigue |

---

## 12. Primeros PRs

**Instrucciones comunes para el agente.** Trabaja solo en el alcance indicado, en la rama indicada. Haz los commits en el orden dado y comprueba que cada uno pase `pnpm verify`. No agregues dependencias fuera de la lista sin justificarlo en el PR. No uses credenciales reales ni IDs reales. No integres. En M0 y M1 ningún PR usa cuentas, servicios externos ni credenciales: si una prueba parece necesitarlos, el diseño está mal y el agente se detiene a preguntar.

### PR-1 · Base del repositorio, CI y configuración validada (sin cuentas)

- El encargo autónomo completo está en `docs/encargos/PR-1.md` y manda sobre este resumen.
- Cambios frente a v1:
  - El repo es solo local: sin remoto, sin push y sin crear nada en GitHub.
  - El ruleset, `CODEOWNERS` y la cuenta de máquina (D-8) pasan al paso humano P-1.
  - El hook `pre-push` admite solo la creación inicial de `main` con el commit raíz vacío.
  - Gitleaks se descarga en `.tools/` con versión y SHA-256 fijados; no se instala de forma global.
  - Una frase sin calibrar es un aviso; con `--strict` es un error.
  - Cualquier `enabled: true` de una vía de IA se rechaza.
  - Se rechazan las claves desconocidas, y `mode: cloud` hasta PR-15.
  - El CI no puede ejecutarse antes de P-1, así que una prueba de política valida el workflow (permisos, acciones fijadas por SHA, sin secretos).

### Paso humano P-1 · Publicar el repositorio (no es un PR)

1. Revisar PR-1 en la laptop con su informe (§10.1). Ejecutar `pnpm install` y `pnpm tools:fetch`.
2. Crear en GitHub el repo público **sin inicializar** (sin README, licencia ni `.gitignore`), para que `main` no exista.
3. `git remote add origin <url>` y `git push origin main`. El hook lo admite porque crea `main` con el commit raíz vacío e imprime «creación inicial de main permitida». **Nunca `--no-verify`.**
4. Inmediatamente, configurar el repo:
   - Solo *merge commit*.
   - Ruleset de §10.3, o los controles de §10.4 si es privado.
   - *Private vulnerability reporting* y alertas de Dependabot.
5. `git push origin chore/1-base-repo` y abrir el PR #1. Comprobar que el CI pasa e integrar con `gh pr merge --merge` o desde la web.
6. Agregar `CODEOWNERS` con tu usuario en un PR pequeño y decidir D-8.

### PR-2 · Núcleo del borrador, épocas, almacenamiento cifrado y simulador (sin Alexa ni cuentas)

- **Issue y rama:** #2, `feat/2-nucleo-borrador`. **Depende de:** PR-1 y P-1.
- **Alcance:**
  - `packages/core/draft`:
    - Máquina de estados (§4.3) y normalización.
    - Intérprete con frases exactas y «¿algo más?» antes de procesar.
    - Borrar y corregir el último fragmento, «¿qué entendiste?» (600 caracteres), cancelar sin perder el borrador, retomar y descartar con confirmación.
    - Un borrador abierto por usuario.
  - **API de turnos** `turno(entrada) → { respuesta, efectos }`, independiente de Alexa. PR-4 solo traduce el JSON de Alexa a esta API.
  - «listo, procesa» crea un trabajo `noop` con la clave de §4.3 (incluye `intento`) y responde «Recibido; el envío a IA llegará en una versión posterior». «reintenta» sigue las reglas de §4.3.
  - `packages/core/runtime`:
    - Reloj inyectable y épocas (§5.4.1) con detector de suspensión.
    - `puedeEjecutar()` como único punto de decisión.
    - Regla de 6 s para las entradas con efecto (la marca de tiempo viaja en la entrada del turno).
  - `packages/security`:
    - Puerto `KeyProvider` con dos backends: `memory` para pruebas y demo, y `windows-dpapi` con `@napi-rs/keyring`, cargado de forma diferida y nunca usado en el CI.
    - AES-256-GCM con AAD = `installation_id ‖ tabla ‖ columna ‖ id`.
  - Almacenamiento:
    - `packages/store-sqlite` con la migración `0001_init.sql`: `principals`, `drafts`, `fragments`, `jobs`, `authorizations`, `runtime_epochs`, `seen_requests` y `audit_log`.
    - `packages/store-memory`, que pasa la misma batería de pruebas de contrato.
    - Purga por TTL.
  - CLI: `jarvis simulate` (REPL o `--script <archivo>`) y `jarvis keys init --backend memory|dpapi`.
  - CI en `windows-latest` además de Ubuntu.
- **Fuera de alcance:** Alexa, HTTP, Funnel, Calendar, IA y bandeja.
- **Commits:**
  1. Borrador y máquina de estados, con pruebas de propiedades.
  2. Intérprete y confirmación idempotente con intento.
  3. Épocas, reloj y `puedeEjecutar`.
  4. `KeyProvider` y AES-GCM.
  5. `store-memory` y pruebas de contrato.
  6. `store-sqlite`, migración y purga.
  7. API de turnos y simulador.
  8. CI con Windows.
  9. Docs: modelo de amenazas y ADR de épocas.
- **Pruebas (automáticas y sin red):**
  - Escenario de tres fragmentos con borrar, corregir y «¿qué entendiste?».
  - Cierre por silencio y retomar.
  - «cancela» conserva el borrador; descartar pide confirmación.
  - SEC-CONF-01/02/03/06/07/08. Con fast-check: en cualquier secuencia de turnos hay como máximo un trabajo por `(borrador, versión, intento)`.
  - SEC-RET-04/05 con el trabajo `noop`: autorizado en la época A, la época B lo deja en `requiere_confirmación` y no se ejecuta.
  - SEC-RET-08 con el ejecutor `noop` como espía: tras cada causa de desconexión, 0 envíos hasta el nuevo «listo, procesa» leído en la época actual; después, exactamente 1.
  - Un salto de reloj de 31 s crea una época nueva.
  - SEC-LOG-01 con canario.
  - Purga a las 72 h.
  - La lectura se recorta a 600 caracteres.
  - Una lectura binaria del archivo SQLite no encuentra el canario.
- **Comandos:**
  - `pnpm verify`.
  - `pnpm jarvis simulate --script test/e2e/escenarios/borrador-basico.txt` → salida idéntica a `borrador-basico.esperado.txt`.
  - Solo manual, en la laptop: `pnpm jarvis keys init --backend dpapi` → `doctor` informa la clave presente.
- **Aceptación:**
  - CI en verde en Ubuntu y Windows.
  - Cobertura de `core` de al menos 90 %.
  - Ningún paquete abre conexiones de red.
  - Revisión humana completada.

### PR-3 · Captura guiada, fechas, calendario simulado y outbox (sin cuentas)

- **Issue y rama:** #3, `feat/3-captura-guiada`. **Depende de:** PR-2.
- **Alcance:**
  - `core/time`: resolutor de §4.6 con Luxon en la zona configurada, y formateador de lectura.
  - `core/calendar`:
    - Tipos `entrega`, `prueba` y `estudio`, con su validación.
    - Propuesta canónica con `payload_hash` y `jv_dedupe`.
    - «sí, guárdalo» ligado a la lectura: 5 min, misma sesión y misma época.
    - Los elementos incompletos no bloquean a los completos.
  - Diálogo guiado en la API de turnos, sin ningún puerto de IA conectado.
  - `CalendarPort` y `calendar-fake`:
    - 409 por ID repetido, `etag`, `cancelled` y búsqueda por `jv_dedupe`.
    - Fallos inyectables (`after_insert`, `timeout`, `network_down`), solo en demo y en pruebas.
  - `core/outbox`:
    - Estados de §3.5 e ID determinista `jv…` (HMAC en base32hex).
    - Reintento idempotente solo dentro de la misma época.
    - Reconciliación al empezar cada época (§5.4.1).
  - CLI: `simulate` con captura guiada y `jarvis calendar list` (solo backend `fake`).
- **Fuera de alcance:** Google real (PR-5), Alexa (PR-4), eliminar o editar eventos (PR-10) y varias tareas con IA (PR-11).
- **Commits:**
  1. Resolutor de fechas.
  2. Tabla de más de 120 casos.
  3. Elementos, propuesta y lectura exacta.
  4. Diálogo guiado.
  5. `CalendarPort` y calendario simulado.
  6. Outbox e IDs deterministas.
  7. Reconciliación por época.
  8. CLI.
  9. Docs.
- **Pruebas:**
  - Tabla de al menos 120 casos de fecha con reloj fijo: fin de año, «próximo martes» dicho en cada día de la semana, horas de 1 a 11 sin franja, medianoche, fechas pasadas y `America/New_York` en el cambio de horario.
  - SEC-CONF-04/05.
  - SEC-RET-01: el fallo `after_insert` termina en `hecha`, sin duplicado.
  - SEC-RET-02 y SEC-RET-04.
  - SEC-RET-07: la reaprobación usa el mismo ID; un evento `cancelled` no se recrea; el duplicado semántico se detecta antes de la lectura.
  - Repetir «sí, guárdalo» deja un solo evento.
  - Una caída de red abre una época nueva: la acción pasa a `requiere_aprobación` y nada se ejecuta hasta la nueva confirmación.
  - Un espía confirma cero llamadas a cualquier puerto de IA.
- **Comandos:**
  - `pnpm verify`.
  - `pnpm jarvis simulate --script test/e2e/escenarios/entrega-ambigua.txt` → pregunta «¿martes 15 o martes 22?» y la franja.
  - `pnpm jarvis calendar list` → un solo evento «[Entrega]» a las 20:00, hora de Guayaquil.
- **Aceptación:**
  - CI en verde en Ubuntu y Windows.
  - Toda ambigüedad genera una pregunta.
  - Cero duplicados en todas las pruebas de fallo.
  - Revisión humana completada.

---

## 13. Backlog ordenado (PR-4 en adelante)

Cada PR sigue las reglas de §10, incluye sus pruebas SEC y actualiza `THREAT_MODEL.md` si cambia un límite de confianza. Los PRs del carril A se intercalan en cualquier punto después de PR-8 y no bloquean ningún otro PR.

| # | Alcance | Depende de | Cuentas | Pruebas de aceptación |
|---|---|---|---|---|
| **PR-4** | **Echo real.** `packages/alexa`: verificación con `ask-sdk-express-adapter`, ID de skill, `requestId`, regla de 6 s y emparejamiento con código. Modelo es-US generado (un SearchQuery por intent) y manejadores que traducen a la API de turnos. Gateway 127.0.0.1:7001 (solo `POST /alexa`, 64 KB, límite de tasa). CLI `skill render`, `pair`, `calibrate` y `gateway` (este último exige `--strict`). Guía de Funnel. La captura guiada usa el calendario simulado | PR-3 | Amazon (desarrollador) y Tailscale | SEC-ID-01..04, SEC-CONF-07. Guion manual en el Echo: dictado, silencio y retomar, doble «listo, procesa» → un `noop`, «sí» o «listo» solos no autorizan, calibración 10 de 10 a 1 m y a 3 m, medir `personId` (D-6) |
| **PR-5** | **Google Calendar real.** OAuth con loopback y PKCE, ámbito `calendar.app.created`, proyecto en modo Personal (si no está disponible: modo Testing, con la reautorización semanal que avisa `doctor`). Refresh token cifrado, calendario «Jarvis Pruebas» y `calendar-google`, que pasa las pruebas de contrato del simulado. Más de 2,5 s → `incierta`. CLI `google login/status/revoke` | PR-4 | Google | La URL de OAuth lleva exactamente un ámbito. Manual: entrega, prueba y estudio desde el Echo; repetir «sí, guárdalo» no duplica; cortar la red después de «sí, guárdalo» → al volver, `hecha` o nueva confirmación por voz con el mismo ID; `revoke` quita el acceso |
| **PR-6** | **Motor de trabajos y selección de proveedor** con `fake`: detección determinista, pregunta entre los habilitados (aunque haya uno solo), elección conservada, cola serial con `lease_token`, estado por voz, «Ninguna IA está habilitada» | PR-4 | Ninguna | SEC-CONF-01 con proveedor; un proveedor deshabilitado nunca se sustituye; SEC-RET-05/06/08 con el proveedor `fake` |
| **PR-7** | **Repreguntas**, resultados, resumen por voz y catálogo de encargos (`plan`, `resumen`, `general`), con `fake` | PR-6 | Ninguna | SEC-LLM-01..04; el proveedor y la cuenta se mantienen en las respuestas; las respuestas exigen otro «listo, procesa» |
| **PR-8** | **Runner aislado** en la distro WSL `jarvis-ai`: entorno con lista permitida, topes, perfiles, `providers login/status/disable` y validación del registro de verificación (§6.1.1). Un CLI de prueba dentro del runner sustituye a los reales | PR-6 | Ninguna | SEC-ISO-01, SEC-USE-01/03/06; un error de cupo simulado → `cupo_agotado`; al vencer el tiempo se termina todo el árbol de procesos |
| **PR-9** | **Bandeja local**: Serve, identidad de la tailnet, passkey y PWA de solo lectura | PR-4 | Ninguna nueva | SEC-RA-01/02; prueba manual en el teléfono **con datos móviles** |
| **PR-10** | **Aprobaciones** en la bandeja; eliminar y modificar eventos; nueva aprobación al reconectar | PR-5, PR-9 | — | SEC-APR-01..05, SEC-RET-03/04; una aprobación vencida o de otra época pide otra |
| **PR-11** | **Varias tareas** de calendario con IA (§5.6), probadas con `fake`. Prueba real solo si alguna vía pasó su puerta | PR-5, PR-7 | — | Una tarea incompleta no bloquea las demás; las fechas del modelo se vuelven a resolver; `jv_dedupe` por elemento |
| **PR-12** | **GitHub** como destino con aprobación | PR-10, PR-7 | Token *fine-grained* del repo de resultados | SEC-GH-01; archivo único; timeout seguido de reconciliación sin duplicado; una aprobación de otra época no se ejecuta |
| **PR-13** | **Puente** Cloudflare: HMAC, un solo intento, mensaje de desconexión y `ingress: bridge` | PR-4, PR-10 | Cloudflare | SEC-BR-01..03, SEC-RA-04. Manual: laptop apagada → mensaje; timeout → mensaje de incierto; suspender Windows → época nueva |
| **PR-14** | Retención completa, `purge --all-content`, `lockdown`, `doctor` completo y runbooks | PR-13 | — | SEC-LOG-01 en todo el sistema; el doctor detecta una configuración insegura simulada |
| **PR-15** | **Modo nube**: `store-d1`, Workers `alexa`, `inbox` y cron, Access (D-3) y cifrado con secretos de Workers | PR-14 | Cloudflare Zero Trust | SEC-RA-03, SEC-TEN-01; CPU dentro del límite gratuito; US$0 medido tras 7 días |
| **PR-16** | **Runner remoto**: toma atómica con `lease_token`; solo trabajos autorizados hace menos de 15 min | PR-15, PR-8 | — | SEC-RET-08 en nube: un pedido autorizado con la laptop desconectada, o antes de su conexión actual, pasa a `requiere_confirmación` aunque no hayan pasado 15 min y no se envía sin confirmación nueva; las sesiones nunca suben a la nube |
| **PR-17** | **Kit de réplica**: `jarvis init`, plantillas de skill, guía completa y demo pulida | PR-15 | — | Instalación limpia en una VM siguiendo solo la guía |
| **PR-18** | **Réplica por otra persona** y versión v1.0 | PR-17 | Las de esa persona | Instala la demo y el modo local con sus cuentas; modelo de amenazas revisado |
| **A1** | **Claude Code**: puerta V-1 (PR solo de docs, firmado por ti) y después el adaptador | PR-8, D-1 | Claude Pro | Puerta `viable`; SEC-USE-02/04; un encargo real con los créditos apagados; salida validada |
| **A2a** | **Sign in with ChatGPT para la app local** (§6.1.2): verificación V-2a y, si es viable, adaptador | PR-8, D-1 | ChatGPT Plus | Elegibilidad de Jarvis confirmada, tokens protegidos y revocables, y cupo agotado sin cargos adicionales |
| **A2b** | **Codex CLI** (§6.1.2): verificación independiente V-2b y, si es viable, adaptador | PR-8, D-1 | ChatGPT Plus | Uso sin interfaz permitido, sesión gestionada por Codex, saldo en 0 y recarga automática apagada |
| **A3** | **Antigravity**: puerta V-3 y adaptador | PR-8, D-1 | Google AI Plus | La puerta debe resolver la cláusula de «proxy»; si queda `dudoso`, no se implementa |
| **A4** | **API gratuita de Gemini**: puerta V-4 y adaptador | PR-6, D-2 | Proyecto sin facturación | Deshabilitada sin consentimiento; un 429 nunca cambia de proveedor |
| **X1** | *(Después del MVP)* Evaluación de OpenJarvis como motor de inferencia (§6.7) | PR-8 | — | ADR con mediciones |


---

## 14. Fuentes (oficiales, consultadas el 2026-12-08)

**Alexa**
- A1 https://developer.amazon.com/en-US/docs/alexa/custom-skills/choose-the-invocation-name-for-a-custom-skill.html
- A2 https://developer.amazon.com/en-US/docs/alexa/interaction-model-design/design-the-invocation-name-for-your-skill.html
- A3 https://developer.amazon.com/en-US/docs/alexa/custom-skills/request-and-response-json-reference.html
- A4 https://developer.amazon.com/en-US/docs/alexa/custom-skills/progressive-response-api-reference.html
- A5 https://developer.amazon.com/en-US/docs/alexa/custom-skills/request-types-reference.html
- A6 https://developer.amazon.com/en-US/docs/alexa/custom-skills/slot-type-reference.html
- A7 https://developer.amazon.com/en-US/docs/alexa/custom-skills/host-a-custom-skill-as-a-web-service.html
- A8 https://developer.amazon.com/en-US/docs/alexa/devconsole/test-your-skill.html
- A9 https://developer.amazon.com/en-US/docs/alexa/custom-skills/add-personalization-to-your-skill.html
- A10 https://developer.amazon.com/en-US/docs/alexa/custom-skills/skills-beta-testing-for-alexa-skills.html
- A11 https://developer.amazon.com/en-GB/docs/alexa/custom-skills/device-settings-api-reference.html

**Google (Calendar y OAuth)**
- G1 https://developers.google.com/workspace/calendar/api/auth
- G2 https://developers.google.com/workspace/calendar/api/v3/reference/events/insert
- G3 https://developers.google.com/calendar/api/guides/create-events
- G4 https://developers.google.com/workspace/calendar/api/guides/errors
- G5 https://support.google.com/cloud/answer/15549945
- G6 https://support.google.com/cloud/answer/15544987
- G7 https://support.google.com/cloud/answer/13464323

**GitHub**
- GH1 https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
- GH2 https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github
- GH3 https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
- GH4 https://docs.github.com/en/billing/concepts/product-billing/github-actions

**OpenAI**
- O1 https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan
- O2 https://help.openai.com/en/articles/12642688-using-credits-for-flexible-usage-in-chatgpt-personal-plans
- O3 https://developers.openai.com/codex/auth/ci-cd-auth †
- O4 https://developers.openai.com/codex/noninteractive †
- O5 https://developers.openai.com/codex/pricing †
- O6 https://learn.chatgpt.com/codex/config-file/config-reference †
- O7 https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt

**Anthropic**
- C1 https://code.claude.com/docs/en/legal-and-compliance
- C2 https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan
- C3 https://code.claude.com/docs/en/authentication
- C4 https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans
- C5 https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan
- C6 https://code.claude.com/docs/en/cli-reference †
- C7 https://code.claude.com/docs/en/headless
- C8 https://code.claude.com/docs/en/env-vars †

**Google AI**
- GA1 https://geminicli.com/docs/resources/quota-and-pricing/
- GA2 https://antigravity.google/docs/plans/
- GA3 https://antigravity.google/docs/cli/headless/
- GA4 https://antigravity.google/docs/cli/credits/
- GA5 https://antigravity.google/docs/faq/ (también https://antigravity.google/docs/install/)
- GA6 https://aistudio.google.com/docs/google-ai-plans
- GA7 https://ai.google.dev/gemini-api/docs/pricing y https://ai.google.dev/gemini-api/terms

**Acceso remoto y nube**
- T1 https://tailscale.com/docs/features/tailscale-funnel
- T2 https://tailscale.com/docs/features/tailscale-serve
- T3 https://tailscale.com/pricing
- CF1 https://developers.cloudflare.com/workers/platform/limits/
- CF2 https://developers.cloudflare.com/d1/platform/limits/
- CF3 https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/
- CF4 https://developers.cloudflare.com/workers/configuration/cloudflare-access/
- CF5 https://www.cloudflare.com/sase/products/access/

**OpenJarvis**
- OJ1 https://openjarvis.stanford.edu/ y https://scalingintelligence.stanford.edu/blogs/openjarvis

Notas sobre las fuentes:
- Las páginas de planes y términos de IA cambian con frecuencia, y una parte se leyó mediante resúmenes (†).
- `docs/fuentes.md` guardará la fecha de verificación de cada fuente. Cada vía de IA pasa su puerta de verificación (§6.1.1, A1–A4) y cita textualmente sus fuentes antes de habilitarse, y se programa una reverificación trimestral.
- Los foros comunitarios se usaron solo como contexto (por ejemplo, la duración aproximada de la escucha) y no condicionan el diseño.

---

## 15. Verificación del plan y siguiente paso

Este plan se considerará correcto si se cumple lo siguiente:
1. Cada requisito del encargo tiene su sección: voz §4, calendario y aprobaciones §5, IA §6, despliegue y costos §7, seguridad §8, réplica §9, flujo de trabajo §10 y PRs §11–13.
2. Cada decisión que depende de un tercero cita un hecho [H-n]. Los hechos † no habilitan nada sin su puerta de verificación (§6.1.1).
3. M0 y M1 se ejecutan sin ninguna cuenta externa y sin decidir D-1 a D-9.
4. Ninguna autorización sobrevive a un cambio de época (§5.4.1), y toda reejecución usa el mismo identificador idempotente.

**Siguiente paso** cuando lo apruebes: entregar `docs/encargos/PR-1.md` al agente de código. No necesita cuentas. El único paso con cuenta es P-1, que haces tú después de revisar el PR. Mientras tanto, revisa D-1 (términos de cada vía de IA) y D-5 (calendario).
