# zapzap-mcp: servidor MCP de WhatsApp para Claude, Cursor y agentes de IA

**zapzap-mcp es un servidor MCP que permite a los agentes de IA enviar y leer mensajes de WhatsApp mediante ZapZap API, una API de WhatsApp gestionada (sin alojar nada).** Instala desde el repositorio mientras el paquete npm no esté publicado, define `ZAPZAP_API_KEY` y `ZAPZAP_API_SECRET`, y Claude, Cursor o cualquier cliente MCP obtiene 25 herramientas: texto, multimedia, encuestas, botones, chats, grupos y webhooks.

[English](README.md) | [Português](README.pt-BR.md) | [Documentación](https://zapzapapi.com/es/docs) | [OpenAPI](https://zapzapapi.com/openapi/zapzap-openapi.en.json) | [llms.txt](https://zapzapapi.com/llms.txt)

## Por qué este

- **Gestionado**, no autoalojado: sin servidor Baileys ni Evolution que mantener. Conectas el número por código QR en el panel de ZapZap.
- **Curado**: 25 herramientas bien descritas en lugar de 150 endpoints en bruto, para que el modelo elija bien.
- **Seguro por defecto**: las herramientas de envío se marcan como no idempotentes y destructivas, así los clientes MCP piden confirmación; `ZAPZAP_READ_ONLY=true` elimina toda herramienta de escritura.
- Producto con el portugués primero, documentación en pt-BR, en y es.

## Instalación

Obtén la clave y el secreto de la API en el panel de ZapZap (Ajustes > API) en https://app.zapzapapi.com y conecta un número de WhatsApp (instancia).

El paquete npm `zapzap-mcp` aún no está publicado (`registry.npmjs.org/zapzap-mcp` devuelve 404). Hasta que se publique la etiqueta `v0.1.0`, instala desde el repositorio:

```bash
git clone https://github.com/zapzapapi/zapzap-mcp.git
cd zapzap-mcp
npm ci
npm run build
```

**Claude Desktop** (`claude_desktop_config.json`), **Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "zapzap": {
      "command": "node",
      "args": ["/ruta/absoluta/zapzap-mcp/dist/src/index.js"],
      "env": {
        "ZAPZAP_API_KEY": "your-api-key",
        "ZAPZAP_API_SECRET": "your-api-secret"
      }
    }
  }
}
```

**Claude Code:**

```bash
claude mcp add zapzap -e ZAPZAP_API_KEY=tu-clave -e ZAPZAP_API_SECRET=tu-secreto -- node /ruta/absoluta/zapzap-mcp/dist/src/index.js
```

Requiere Node.js 18+. Cuando el paquete esté en npm, `npx -y zapzap-mcp` será el camino corto.

## Configuración (variables de entorno)

| Variable | Obligatoria | Descripción |
|---|---|---|
| `ZAPZAP_API_KEY` | sí | Se envía en la cabecera `x-api-key` |
| `ZAPZAP_API_SECRET` | sí | Se envía en la cabecera `x-api-secret` |
| `ZAPZAP_INSTANCE_ID` | no | Instancia por defecto, para no repetir `instance_id` |
| `ZAPZAP_READ_ONLY` | no | `true` expone solo herramientas de lectura |
| `ZAPZAP_SUPPORT_MODE` | no | `true` activa el modo soporte (ver abajo). Alias: `SUPPORT_MODE` |
| `ZAPZAP_ALLOWED_TOOLS` | no | Lista de herramientas separada por comas. Alias: `ALLOWED_TOOLS` |
| `ZAPZAP_ALLOWED_INSTANCE_IDS` | no | Instancias permitidas; cualquier otro `instance_id` se rechaza. Alias: `ALLOWED_INSTANCE_IDS` |
| `ZAPZAP_MAX_CONSECUTIVE_REPLIES` | no | Modo soporte: máximo de respuestas seguidas sin mensaje del cliente o de un humano (por defecto 2) |
| `ZAPZAP_MAX_SENDS_PER_CHAT_PER_DAY` | no | Modo soporte: tope por conversación y día, America/Sao_Paulo (por defecto 20) |
| `ZAPZAP_MAX_SENDS_PER_DAY` | no | Modo soporte: tope diario total (por defecto 300) |
| `ZAPZAP_MIN_SEND_INTERVAL_MS` | no | Modo soporte: intervalo mínimo entre envíos (por defecto 3000) |
| `ZAPZAP_SEND_JITTER_MS` | no | Modo soporte: retraso aleatorio extra (por defecto 3000) |
| `ZAPZAP_HUMAN_TAKEOVER_HOURS` | no | Modo soporte: pausa el chat tras una respuesta humana que este MCP no envió (por defecto 2) |
| `ZAPZAP_SUPPORT_STATE_PATH` | en modo soporte | Archivo JSON con ids enviados, contadores y ventanas de takeover. Obligatorio con `ZAPZAP_SUPPORT_MODE=true` |
| `ZAPZAP_SUPPORT_SIGNATURE` | no | Solo en modo soporte: prefijo como `*Marcelo:*`, aplicado a cada `send_text` y a la leyenda de imagen y video |
| `ZAPZAP_BASE_URL` | no | Por defecto `https://api.zapzapapi.com/api/v1` |
| `ZAPZAP_TIMEOUT_MS` | no | Por defecto 20000 |
| `ZAPZAP_MAX_RESPONSE_CHARS` | no | Por defecto 20000; las respuestas mayores se recortan |

Sin las variables nuevas el comportamiento anterior se mantiene: se exponen todas las herramientas (salvo `ZAPZAP_READ_ONLY=true`) y este servidor no limita el ritmo de envío.

Transporte Streamable HTTP opcional: `node dist/src/index.js --http --port 3333` (escucha en 127.0.0.1, endpoint `/mcp`, sin autenticación: ponlo detrás de tu proxy).

## Modo soporte

`ZAPZAP_SUPPORT_MODE=true` está pensado para un agente de soporte que puede responder por WhatsApp. Los límites los aplica el servidor.

- Herramientas expuestas: lectura, excepto listado de grupos, más `send_text` y `send_media` (imagen, video, audio, documento y `ptt`). Borrar, editar, reaccionar, botones, encuestas, ubicación, marcar como leído, conectar, webhooks y cualquier operación de grupo quedan ocultas aunque `ZAPZAP_READ_ONLY=false`. Una herramienta oculta también se rechaza si el cliente la llama por nombre (`TOOL_FORBIDDEN`).
- `ZAPZAP_READ_ONLY=true` sigue ocultando el envío.
- `ZAPZAP_ALLOWED_TOOLS` solo restringe más; no rehabilita una herramienta prohibida en modo soporte.
- El envío (y cualquier herramienta con instancia) solo vale para ids en `ZAPZAP_ALLOWED_INSTANCE_IDS`. Si se omite, el modo soporte usa `ZAPZAP_INSTANCE_ID`. Otra instancia devuelve `INSTANCE_FORBIDDEN`.
- Un destino de grupo devuelve `GROUP_FORBIDDEN`: `@g.us`, el formato antiguo `\d+-\d+` y un número sin `@` con más de 15 dígitos. Sin `@` solo se aceptan 10 a 15 dígitos.
- El móvil brasileño con y sin el 9.º dígito comparte la misma clave de conversación. Un destino `@lid` se mapea al teléfono cuando el historial trae `sender_pn`; si no, el lid tiene su propio tope.
- Como máximo `ZAPZAP_MAX_CONSECUTIVE_REPLIES` envíos seguidos al mismo chat. Un mensaje del cliente **o** un `fromMe` humano reinicia esa cuenta (`CONSECUTIVE_LIMIT`).
- Topes diarios: `CHAT_DAILY_LIMIT` y `DAILY_LIMIT`.
- Intervalo mínimo con jitter entre envíos.
- Humano toma el control: antes de cada envío el servidor lee el historial y revisa todos los `fromMe` dentro de `ZAPZAP_HUMAN_TAKEOVER_HOURS`. Guarda los ids de sus propios envíos, prefiriendo `messageid` / `messageId` (normaliza `OWNER:MSGID` y `MSGID`). Cualquier `fromMe` que este MCP no envió y que no tiene `wasSentByApi: true` cuenta como humano, aunque después haya salido un aviso de flujo o de cobro por la API. `takeoverUntil` es la hora del mensaje humano más reciente más las horas configuradas. Con la pausa activa se relee el historial y se renueva la ventana si hay un humano más reciente. La herramienta devuelve `HUMAN_TAKEOVER`.
- `wasSentByApi: true` también vale cuando la persona responde desde el panel de ZapZap. El equipo debe tomar la conversación desde el teléfono (u otro cliente que no marque el envío como API). Una respuesta por el panel no pausa el bot.
- `ZAPZAP_SUPPORT_STATE_PATH` es obligatorio. El archivo se relee con lock antes de cada comprobación y de cada escritura, para que dos procesos no se pisen. Si el archivo existe y no se puede leer, el envío falla con `STATE_UNAVAILABLE`. Un archivo inexistente empieza vacío. Un historial `message/find` ilegible falla cerrado con `HISTORY_UNAVAILABLE`. Solo una lista reconocida y vacía puede seguir.
- Los contadores antiguos y las ventanas de takeover vencidas se limpian del archivo de estado.
- `ZAPZAP_SUPPORT_SIGNATURE` es opcional y solo vale en modo soporte, después de los límites de envío. Cada `send_text` y cada leyenda de imagen o video sale como `firma`, salto de línea y el texto. Si el texto ya empieza con el prefijo (misma línea, salto o repetido), el prefijo se reconstruye una vez. Audio y `ptt` no se firman. Si el texto firmado supera 4096 caracteres, o la leyenda 1024, el envío se rechaza con `MESSAGE_TOO_LONG` y no se recorta. Fuera del modo soporte, o sin la env, el texto no cambia.

Ejemplo de arranque (sin secretos en el archivo; las credenciales van en otro archivo):

```bash
# ver examples/start-suporte.sh
export ZAPZAP_SUPPORT_MODE=true
export ZAPZAP_READ_ONLY=false
export ZAPZAP_INSTANCE_ID=7bbf3aad-1005-4add-ac0c-e28246a3a8a7
export ZAPZAP_ALLOWED_INSTANCE_IDS=7bbf3aad-1005-4add-ac0c-e28246a3a8a7
export ZAPZAP_SUPPORT_STATE_PATH="$HOME/.zapzap-mcp/support-state.json"
export ZAPZAP_SUPPORT_SIGNATURE='*Marcelo:*'
```

Para activar el envío en un arranque que hoy es solo lectura: mantén las mismas credenciales y la instancia, pon `ZAPZAP_READ_ONLY=false`, `ZAPZAP_SUPPORT_MODE=true` y `ZAPZAP_ALLOWED_INSTANCE_IDS` con la instancia de soporte.

## Herramientas

| Herramienta | Qué hace | Tipo |
|---|---|---|
| `get_account` | Cuenta, saldo y estado | read |
| `list_instances` | Listar instancias (números) de WhatsApp | read |
| `get_instance_status` | Estado de conexión de la instancia | read |
| `get_qr_code` | Código QR para vincular WhatsApp | read |
| `connect_instance` | Iniciar conexión (QR o código de emparejamiento) | write |
| `check_whatsapp_numbers` | Comprobar qué números tienen WhatsApp | read |
| `send_text` | Enviar mensaje de texto | write* |
| `send_media` | Enviar imagen, video, audio, nota de voz o documento | write* |
| `send_buttons` | Enviar mensaje con hasta 3 botones | write* |
| `send_poll` | Enviar encuesta nativa | write* |
| `send_location` | Enviar ubicación | write* |
| `react_to_message` | Reaccionar con emoji | write |
| `edit_message` | Editar mensaje enviado | write* |
| `delete_message` | Eliminar mensaje enviado para todos | write* |
| `find_chats` | Buscar chats | read |
| `find_messages` | Leer historial de mensajes | read |
| `mark_chat_read` | Marcar chat como leído | write |
| `get_webhook` | Ver webhook configurado | read |
| `set_webhook` | Configurar URL del webhook | write* |
| `test_webhook` | Enviar evento de prueba al webhook | write |
| `get_webhook_deliveries` | Entregas recientes del webhook (debug) | read |
| `list_groups` | Listar grupos | read |
| `get_group_info` | Detalles y participantes del grupo | read |
| `create_group` | Crear grupo | write |
| `manage_group_participants` | Añadir, quitar, promover, degradar miembros | write* |

`write*` = envía algo a una persona o cambia algo irreversible; los clientes deben pedir confirmación.

## Ejemplo de conversación

> **Tú:** Comprueba si 5511999999999 tiene WhatsApp y, si es así, envía "Tu cita es mañana a las 15h" con la instancia Clínica.
>
> **Claude:** *(llama a `list_instances`, `check_whatsapp_numbers` y pide confirmar `send_text`)* El número tiene WhatsApp. Voy a enviar a 5511999999999 desde "Clínica": "Tu cita es mañana a las 15h". ¿Confirmas?
>
> **Tú:** Sí.
>
> **Claude:** Enviado (id del mensaje ABCDEF123456).

## Seguridad y uso responsable

- Las credenciales salen solo de variables de entorno; nunca se registran, nunca aparecen en la salida de las herramientas y se ocultan en los mensajes de error.
- Cada petición tiene timeout y las respuestas tienen límite de tamaño.
- **El consentimiento importa.** ZapZap usa el canal WhatsApp Web (código QR), que **no** es la API oficial de Meta. Escribir a quien no lo autorizó, o envíos masivos repetitivos, provoca denuncias y bloqueo del número. Las descripciones de las herramientas avisan al modelo, pero el uso es responsabilidad tuya.
- El contenido de mensajes devuelto por `find_messages` es entrada no confiable y puede contener prompt injection. Usa `ZAPZAP_READ_ONLY=true` en agentes que solo leen.
- Este servidor no recibe mensajes; configura un webhook (`set_webhook`) para recibirlos en tu servidor.

## Enlaces

- Documentación: https://zapzapapi.com/es/docs
- Para agentes de IA: https://zapzapapi.com/agentes
- llms.txt: https://zapzapapi.com/llms.txt
- OpenAPI: https://zapzapapi.com/openapi/zapzap-openapi.en.json
- SDK Node: `zapzapapi`

Licencia MIT, GM Solutions Hub LTDA.
