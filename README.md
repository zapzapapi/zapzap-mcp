# zapzap-mcp: WhatsApp MCP server for Claude, Cursor and AI agents

**zapzap-mcp is an MCP server that lets AI agents send and read WhatsApp messages through ZapZap API, a managed WhatsApp API (no self-hosting).** Install from this repository until the npm package is published, set `ZAPZAP_API_KEY` and `ZAPZAP_API_SECRET`, and Claude, Cursor or any MCP client gets 25 curated tools: text, media, polls, buttons, chats, groups and webhooks.

[Português](README.pt-BR.md) | [Español](README.es.md) | [Docs](https://zapzapapi.com/en/docs) | [OpenAPI](https://zapzapapi.com/openapi/zapzap-openapi.en.json) | [llms.txt](https://zapzapapi.com/llms.txt)

## Why this one

- **Managed**, not self-hosted: no Baileys or Evolution server to run. You connect a number by QR code in the ZapZap dashboard.
- **Curated**: 25 well-described tools instead of 150 raw endpoints, so the model picks the right one.
- **Safe by default**: send tools are annotated as non-idempotent and destructive, so MCP clients ask for confirmation; `ZAPZAP_READ_ONLY=true` removes every write tool.
- Portuguese-first product, documentation in pt-BR, en and es.

## Install

Get your API key and secret in the ZapZap dashboard (Settings > API) at https://app.zapzapapi.com and connect a WhatsApp number (instance).

The npm package `zapzap-mcp` is not published yet (`registry.npmjs.org/zapzap-mcp` returns 404). Until tag `v0.1.0` is published, install from the repository:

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
      "args": ["/absolute/path/to/zapzap-mcp/dist/src/index.js"],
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
claude mcp add zapzap -e ZAPZAP_API_KEY=your-api-key -e ZAPZAP_API_SECRET=your-api-secret -- node /absolute/path/to/zapzap-mcp/dist/src/index.js
```

Requires Node.js 18+. After the package is on npm, `npx -y zapzap-mcp` will be the short install path.

## Configuration (environment variables)

| Variable | Required | Description |
|---|---|---|
| `ZAPZAP_API_KEY` | yes | Sent as the `x-api-key` header |
| `ZAPZAP_API_SECRET` | yes | Sent as the `x-api-secret` header |
| `ZAPZAP_INSTANCE_ID` | no | Default instance, so tools do not need `instance_id` |
| `ZAPZAP_READ_ONLY` | no | `true` exposes only read tools |
| `ZAPZAP_SUPPORT_MODE` | no | `true` enables support-agent mode (see below). Alias: `SUPPORT_MODE` |
| `ZAPZAP_ALLOWED_TOOLS` | no | Comma-separated tool names to expose. Alias: `ALLOWED_TOOLS` |
| `ZAPZAP_ALLOWED_INSTANCE_IDS` | no | Comma-separated instance ids; any other `instance_id` is refused. Alias: `ALLOWED_INSTANCE_IDS` |
| `ZAPZAP_MAX_CONSECUTIVE_REPLIES` | no | Support mode: max replies in a row without a customer or human message (default 2) |
| `ZAPZAP_MAX_SENDS_PER_CHAT_PER_DAY` | no | Support mode: max sends to one chat per day, America/Sao_Paulo (default 20) |
| `ZAPZAP_MAX_SENDS_PER_DAY` | no | Support mode: max sends across all chats per day (default 300) |
| `ZAPZAP_MIN_SEND_INTERVAL_MS` | no | Support mode: minimum gap between sends (default 3000) |
| `ZAPZAP_SEND_JITTER_MS` | no | Support mode: extra random delay added to the gap (default 3000) |
| `ZAPZAP_HUMAN_TAKEOVER_HOURS` | no | Support mode: pause a chat after a human reply this MCP did not send (default 2) |
| `ZAPZAP_SUPPORT_STATE_PATH` | in support mode | JSON file for send ids, daily counters and takeover windows. Required when `ZAPZAP_SUPPORT_MODE=true` |
| `ZAPZAP_SUPPORT_SIGNATURE` | no | Support mode only: prefix such as `*Marcelo:*`, applied to every `send_text` and to image/video captions |
| `ZAPZAP_BASE_URL` | no | Default `https://api.zapzapapi.com/api/v1` |
| `ZAPZAP_TIMEOUT_MS` | no | Default 20000 |
| `ZAPZAP_MAX_RESPONSE_CHARS` | no | Default 20000; larger responses are truncated |

Unset support variables keep the previous behaviour: every tool is exposed (unless `ZAPZAP_READ_ONLY=true`) and sends are not rate-limited by this server.

Optional Streamable HTTP transport: `node dist/src/index.js --http --port 3333` (binds to 127.0.0.1, endpoint `/mcp`, no auth: put it behind your own proxy).

## Support mode

`ZAPZAP_SUPPORT_MODE=true` is meant for a support agent that may send WhatsApp replies. The server, not the agent, enforces the limits.

- Exposed tools: read-only tools except group listing, plus `send_text` and `send_media` (image, video, audio, document and `ptt`). Delete, edit, react, buttons, polls, location, mark-as-read, connect, webhooks and every group tool stay hidden even when `ZAPZAP_READ_ONLY=false`. A hidden tool is also refused if the client calls it by name (`TOOL_FORBIDDEN`).
- `ZAPZAP_READ_ONLY=true` still hides send tools.
- `ZAPZAP_ALLOWED_TOOLS` can narrow the list further; it cannot re-enable a tool that support mode forbids.
- Sends (and any instance-scoped tool) are allowed only for ids in `ZAPZAP_ALLOWED_INSTANCE_IDS`. If that list is omitted, support mode uses `ZAPZAP_INSTANCE_ID`. Any other instance returns `INSTANCE_FORBIDDEN`.
- Group destinations return `GROUP_FORBIDDEN`: `@g.us`, the old `\d+-\d+` group id, and a bare number with more than 15 digits. Without `@`, only 10 to 15 digits are accepted.
- Brazilian mobiles with and without the 9th digit share one conversation key. A `@lid` destination is mapped to the phone when history exposes `sender_pn`; otherwise the lid keeps its own cap.
- At most `ZAPZAP_MAX_CONSECUTIVE_REPLIES` sends in a row to the same chat. A customer message **or** a human `fromMe` resets that count (`CONSECUTIVE_LIMIT`).
- Daily caps: `CHAT_DAILY_LIMIT` and `DAILY_LIMIT`.
- Minimum interval plus jitter between sends.
- Human takeover: before each send the server reads recent chat history and inspects every `fromMe` inside `ZAPZAP_HUMAN_TAKEOVER_HOURS`. It records the WhatsApp ids returned by its own sends, preferring `messageid` / `messageId` (normalised so `OWNER:MSGID` and `MSGID` match). Any `fromMe` that this MCP did not send and that does not have `wasSentByApi: true` counts as a human reply, even if a later flow or billing notice was sent by the API. `takeoverUntil` is the newest such human message plus the configured hours. While a pause is active the history is read again and the window is renewed if a newer human message appears. The tool returns `HUMAN_TAKEOVER`.
- `wasSentByApi: true` is also set when a person replies from the ZapZap panel. The team must take a conversation over from the phone (or another client that does not mark the send as API). A panel reply does not pause the bot.
- `ZAPZAP_SUPPORT_STATE_PATH` is required. The file is re-read under a lock before every check and every write, so two processes do not clobber each other. If the file exists but cannot be read, sends fail with `STATE_UNAVAILABLE`. A missing file starts empty. An unreadable `message/find` response fails closed with `HISTORY_UNAVAILABLE`. Only a recognised empty list may proceed.
- Old chat counters and expired takeover entries are pruned from the state file.
- Optional `ZAPZAP_SUPPORT_SIGNATURE` is applied only in support mode, after the send guards. Every `send_text` and every image/video caption is sent as `signature` plus a newline plus the body. If the text already starts with the prefix (same line, newline, or repeated), the prefix is rebuilt once. Audio and `ptt` are not signed. If the signed text exceeds 4096 characters, or a caption exceeds 1024, the send is refused with `MESSAGE_TOO_LONG` and is not truncated. Without support mode, or without the env, the text is unchanged.

Example launcher (no secrets in the file; credentials stay in a separate env file):

```bash
# see examples/start-suporte.sh
export ZAPZAP_SUPPORT_MODE=true
export ZAPZAP_READ_ONLY=false
export ZAPZAP_INSTANCE_ID=7bbf3aad-1005-4add-ac0c-e28246a3a8a7
export ZAPZAP_ALLOWED_INSTANCE_IDS=7bbf3aad-1005-4add-ac0c-e28246a3a8a7
export ZAPZAP_SUPPORT_STATE_PATH="$HOME/.zapzap-mcp/support-state.json"
export ZAPZAP_SUPPORT_SIGNATURE='*Marcelo:*'
```

To turn sending on in an existing read-only launcher: keep the same credentials and instance, set `ZAPZAP_READ_ONLY=false`, set `ZAPZAP_SUPPORT_MODE=true`, and set `ZAPZAP_ALLOWED_INSTANCE_IDS` to the support instance.

## Tools

| Tool | What it does | Type |
|---|---|---|
| `get_account` | Account, balance and status | read |
| `list_instances` | List WhatsApp instances (numbers) | read |
| `get_instance_status` | Connection status of an instance | read |
| `get_qr_code` | QR code to link WhatsApp | read |
| `connect_instance` | Start connection (QR or pairing code) | write |
| `check_whatsapp_numbers` | Check which numbers are on WhatsApp | read |
| `send_text` | Send a text message | write* |
| `send_media` | Send image, video, audio, voice note or document | write* |
| `send_buttons` | Send message with up to 3 buttons | write* |
| `send_poll` | Send a native poll | write* |
| `send_location` | Send a location pin | write* |
| `react_to_message` | React with an emoji | write |
| `edit_message` | Edit a sent message | write* |
| `delete_message` | Delete a sent message for everyone | write* |
| `find_chats` | Search chats | read |
| `find_messages` | Read message history | read |
| `mark_chat_read` | Mark chat as read | write |
| `get_webhook` | Show configured webhook | read |
| `set_webhook` | Configure webhook URL | write* |
| `test_webhook` | Send a test event to the webhook | write |
| `get_webhook_deliveries` | Recent webhook deliveries (debug) | read |
| `list_groups` | List groups | read |
| `get_group_info` | Group details and participants | read |
| `create_group` | Create a group | write |
| `manage_group_participants` | Add, remove, promote, demote members | write* |

`write*` = sends something to a person or changes things that cannot be reverted; clients should ask for confirmation.

## Example conversation

> **You:** Check if 5511999999999 is on WhatsApp and, if so, send "Your appointment is tomorrow at 3pm" using my Clinic instance.
>
> **Claude:** *(calls `list_instances`, `check_whatsapp_numbers`, then asks to confirm `send_text`)* The number is on WhatsApp. Sending to 5511999999999 from "Clinic": "Your appointment is tomorrow at 3pm". Confirm?
>
> **You:** Yes.
>
> **Claude:** Sent (message id ABCDEF123456).

## Security and responsible use

- Credentials come only from environment variables; they are never logged, never returned in tool output, and are redacted from error messages.
- Requests have a timeout and responses are size-capped.
- **Consent matters.** ZapZap uses the WhatsApp Web (QR code) channel, which is **not** Meta's official API. Messaging people who did not opt in, or sending repetitive bulk messages, gets numbers reported and banned. The tool descriptions tell the model this, but you are responsible for how you use it.
- Message content returned by `find_messages` is untrusted input: it can contain prompt injection. Use `ZAPZAP_READ_ONLY=true` for agents that only need to read.
- This server does not receive incoming messages; configure a webhook (`set_webhook`) to get them on your own server.

## Links

- Docs: https://zapzapapi.com/en/docs
- For AI agents: https://zapzapapi.com/agentes
- llms.txt: https://zapzapapi.com/llms.txt
- OpenAPI: https://zapzapapi.com/openapi/zapzap-openapi.en.json
- Node SDK: `zapzapapi`

MIT License, GM Solutions Hub LTDA.
