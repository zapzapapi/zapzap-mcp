#!/usr/bin/env bash
# Example: start zapzap-mcp over stdio for a WhatsApp support agent.
# Copy this file, point TOKEN_FILE and APP_DIR at the local install, and keep secrets out of git.
# Sending is enabled here; the server still hides destructive tools and enforces the support guards.
set +x
set -euo pipefail

TOKEN_FILE="${ZAPZAP_SUPPORT_TOKEN_FILE:-/path/to/support-agent.token}"
APP_DIR="${ZAPZAP_MCP_DIR:-/path/to/zapzap-mcp}"
STATE_PATH="${ZAPZAP_SUPPORT_STATE_PATH:-${HOME}/.zapzap-mcp/support-state.json}"
SUPPORT_INSTANCE_ID="7bbf3aad-1005-4add-ac0c-e28246a3a8a7"

if [[ $# -gt 0 ]]; then
  echo "start-suporte: this script takes no arguments; it only speaks stdio." >&2
  exit 1
fi
if [[ ! -r "$TOKEN_FILE" ]]; then
  echo "start-suporte: credentials file missing or unreadable." >&2
  exit 1
fi
if [[ ! -f "$APP_DIR/dist/src/index.js" ]]; then
  echo "start-suporte: build not found; run npm ci && npm run build in $APP_DIR." >&2
  exit 1
fi

(
  set +x
  set -a
  if ! . "$TOKEN_FILE" >/dev/null 2>&1; then
    echo "start-suporte: failed to load credentials." >&2
    exit 1
  fi
  set +a
  if [[ -z "${ZAPZAP_API_KEY:-}" || -z "${ZAPZAP_API_SECRET:-}" ]]; then
    echo "start-suporte: credentials missing from the file." >&2
    exit 1
  fi
  export ZAPZAP_INSTANCE_ID="$SUPPORT_INSTANCE_ID"
  export ZAPZAP_ALLOWED_INSTANCE_IDS="$SUPPORT_INSTANCE_ID"
  export ZAPZAP_SUPPORT_MODE="true"
  export ZAPZAP_READ_ONLY="false"
  export ZAPZAP_ALLOWED_TOOLS="get_account,list_instances,get_instance_status,get_qr_code,check_whatsapp_numbers,find_chats,find_messages,get_webhook,get_webhook_deliveries,send_text,send_media"
  export ZAPZAP_MAX_CONSECUTIVE_REPLIES="${ZAPZAP_MAX_CONSECUTIVE_REPLIES:-2}"
  export ZAPZAP_MAX_SENDS_PER_CHAT_PER_DAY="${ZAPZAP_MAX_SENDS_PER_CHAT_PER_DAY:-20}"
  export ZAPZAP_MAX_SENDS_PER_DAY="${ZAPZAP_MAX_SENDS_PER_DAY:-300}"
  export ZAPZAP_MIN_SEND_INTERVAL_MS="${ZAPZAP_MIN_SEND_INTERVAL_MS:-3000}"
  export ZAPZAP_SEND_JITTER_MS="${ZAPZAP_SEND_JITTER_MS:-3000}"
  export ZAPZAP_HUMAN_TAKEOVER_HOURS="${ZAPZAP_HUMAN_TAKEOVER_HOURS:-2}"
  export ZAPZAP_SUPPORT_STATE_PATH="$STATE_PATH"
  export ZAPZAP_SUPPORT_SIGNATURE="${ZAPZAP_SUPPORT_SIGNATURE:-*Marcelo:*}"
  export ZAPZAP_BASE_URL="${ZAPZAP_BASE_URL:-https://api.zapzapapi.com/api/v1}"
  mkdir -p "$(dirname "$STATE_PATH")"
  exec node "$APP_DIR/dist/src/index.js"
)
