export const DEFAULT_BASE_URL = "https://api.zapzapapi.com/api/v1";

export interface SupportLimits {
  /** Max MCP sends in a row to the same chat without a customer or human message in between. */
  maxConsecutiveReplies: number;
  /** Max MCP sends to one chat per calendar day (America/Sao_Paulo). */
  maxSendsPerChatPerDay: number;
  /** Max MCP sends across all chats per calendar day (America/Sao_Paulo). */
  maxSendsPerDay: number;
  /** Minimum gap between two MCP sends, in milliseconds. */
  minSendIntervalMs: number;
  /** Extra random delay (0..jitter) added to the minimum gap, in milliseconds. */
  sendJitterMs: number;
  /** How long to refuse a chat after a human reply that this MCP did not send. */
  humanTakeoverHours: number;
  /** JSON file used to persist send ids, counters and takeover windows. Empty = memory only. */
  statePath?: string;
}

export interface Config {
  apiKey: string;
  apiSecret: string;
  baseUrl: string;
  /** Default instance used when a tool call omits `instance_id`. */
  defaultInstanceId?: string;
  timeoutMs: number;
  maxResponseChars: number;
  /** When true, only read-only tools are exposed. */
  readOnly: boolean;
  /**
   * Support-agent mode: expose read tools plus send_text/send_media, never destructive
   * or group tools, and enforce send guards on the server.
   */
  supportMode: boolean;
  /** If set, only these tool names are exposed (still filtered by readOnly / supportMode). */
  allowedTools?: string[];
  /** If set, instance-scoped tools may only use these instance ids. */
  allowedInstanceIds?: string[];
  /** Optional attendant prefix applied only in support mode, e.g. `*Marcelo:*`. */
  supportSignature?: string;
  supportLimits: SupportLimits;
}

export const DEFAULT_SUPPORT_LIMITS: SupportLimits = {
  maxConsecutiveReplies: 2,
  maxSendsPerChatPerDay: 20,
  maxSendsPerDay: 300,
  minSendIntervalMs: 3_000,
  sendJitterMs: 3_000,
  humanTakeoverHours: 2,
};

function intFrom(value: string | undefined, fallback: number, min: number, max: number): number {
  if (!value) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function flag(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value ?? "");
}

function csv(value: string | undefined): string[] | undefined {
  if (!value?.trim()) return undefined;
  const items = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
}

function envFirst(env: Record<string, string | undefined>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = env[k]?.trim();
    if (v) return v;
  }
  return undefined;
}

/**
 * Reads configuration from environment variables. Nothing is hardcoded.
 * Throws a human-readable error when credentials are missing.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const apiKey = env.ZAPZAP_API_KEY?.trim();
  const apiSecret = env.ZAPZAP_API_SECRET?.trim();
  if (!apiKey || !apiSecret) {
    throw new Error(
      "Missing credentials. Set ZAPZAP_API_KEY and ZAPZAP_API_SECRET " +
        "(create them in the ZapZap dashboard under Settings > API: https://app.zapzapapi.com).",
    );
  }
  const baseUrl = (env.ZAPZAP_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
  if (!/^https?:\/\//.test(baseUrl)) {
    throw new Error("ZAPZAP_BASE_URL must start with http:// or https://");
  }
  const supportMode = flag(envFirst(env, "ZAPZAP_SUPPORT_MODE", "SUPPORT_MODE"));
  const allowedTools = csv(envFirst(env, "ZAPZAP_ALLOWED_TOOLS", "ALLOWED_TOOLS"));
  let allowedInstanceIds = csv(envFirst(env, "ZAPZAP_ALLOWED_INSTANCE_IDS", "ALLOWED_INSTANCE_IDS"));
  const defaultInstanceId = env.ZAPZAP_INSTANCE_ID?.trim() || undefined;
  // Support mode must pin the instance: fall back to the default instance when the allowlist is omitted.
  if (supportMode && !allowedInstanceIds && defaultInstanceId) {
    allowedInstanceIds = [defaultInstanceId];
  }
  const statePath = envFirst(env, "ZAPZAP_SUPPORT_STATE_PATH", "SUPPORT_STATE_PATH");
  if (supportMode && !statePath) {
    throw new Error("ZAPZAP_SUPPORT_MODE requires ZAPZAP_SUPPORT_STATE_PATH so send limits survive a restart.");
  }
  const supportSignature = envFirst(env, "ZAPZAP_SUPPORT_SIGNATURE", "SUPPORT_SIGNATURE");
  return {
    apiKey,
    apiSecret,
    baseUrl,
    defaultInstanceId,
    timeoutMs: intFrom(env.ZAPZAP_TIMEOUT_MS, 20_000, 1_000, 120_000),
    maxResponseChars: intFrom(env.ZAPZAP_MAX_RESPONSE_CHARS, 20_000, 1_000, 200_000),
    readOnly: flag(env.ZAPZAP_READ_ONLY),
    supportMode,
    allowedTools,
    allowedInstanceIds,
    supportSignature: supportSignature || undefined,
    supportLimits: {
      maxConsecutiveReplies: intFrom(
        envFirst(env, "ZAPZAP_MAX_CONSECUTIVE_REPLIES", "MAX_CONSECUTIVE_REPLIES"),
        DEFAULT_SUPPORT_LIMITS.maxConsecutiveReplies,
        1,
        20,
      ),
      maxSendsPerChatPerDay: intFrom(
        envFirst(env, "ZAPZAP_MAX_SENDS_PER_CHAT_PER_DAY", "MAX_SENDS_PER_CHAT_PER_DAY"),
        DEFAULT_SUPPORT_LIMITS.maxSendsPerChatPerDay,
        1,
        1_000,
      ),
      maxSendsPerDay: intFrom(
        envFirst(env, "ZAPZAP_MAX_SENDS_PER_DAY", "MAX_SENDS_PER_DAY"),
        DEFAULT_SUPPORT_LIMITS.maxSendsPerDay,
        1,
        10_000,
      ),
      minSendIntervalMs: intFrom(
        envFirst(env, "ZAPZAP_MIN_SEND_INTERVAL_MS", "MIN_SEND_INTERVAL_MS"),
        DEFAULT_SUPPORT_LIMITS.minSendIntervalMs,
        0,
        120_000,
      ),
      sendJitterMs: intFrom(
        envFirst(env, "ZAPZAP_SEND_JITTER_MS", "SEND_JITTER_MS"),
        DEFAULT_SUPPORT_LIMITS.sendJitterMs,
        0,
        60_000,
      ),
      humanTakeoverHours: intFrom(
        envFirst(env, "ZAPZAP_HUMAN_TAKEOVER_HOURS", "HUMAN_TAKEOVER_HOURS"),
        DEFAULT_SUPPORT_LIMITS.humanTakeoverHours,
        1,
        168,
      ),
      statePath: statePath || undefined,
    },
  };
}
