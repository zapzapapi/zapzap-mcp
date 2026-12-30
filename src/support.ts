import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Config } from "./config.js";
import type { ZapZapHttp } from "./client.js";
import { normalizeNumber, tools, type ToolDef } from "./tools.js";

/** Tools that support mode never exposes, even if listed in ALLOWED_TOOLS or READ_ONLY=false. */
export const SUPPORT_FORBIDDEN_TOOLS = new Set([
  "connect_instance",
  "send_buttons",
  "send_poll",
  "send_location",
  "react_to_message",
  "edit_message",
  "delete_message",
  "mark_chat_read",
  "set_webhook",
  "test_webhook",
  "list_groups",
  "get_group_info",
  "create_group",
  "manage_group_participants",
]);

/** Write tools support mode may expose, besides every remaining read-only tool. */
export const SUPPORT_SEND_TOOLS = new Set(["send_text", "send_media"]);

const SEND_TOOLS = new Set(["send_text", "send_media"]);

export class SupportGuardError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "SupportGuardError";
  }
}

export interface ChatMessage {
  ids: string[];
  fromMe: boolean;
  wasSentByApi?: boolean;
  timestamp: number;
}

interface DayCount {
  day: string;
  count: number;
}

interface ChatDayCount extends DayCount {
  consecutive: number;
  lastSendAt: number;
}

interface PersistedState {
  sentIds: string[];
  chats: Record<string, ChatDayCount>;
  dailyTotal: DayCount;
  lastSendAt: number;
  takeoverUntil: Record<string, number>;
}

export interface SupportRuntime {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  state: SupportState;
}

const MAX_SENT_IDS = 5_000;
const FIND_LIMIT = 30;

export function defaultSupportRuntime(config: Config): SupportRuntime {
  return {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: () => Math.random(),
    state: new SupportState(config.supportLimits.statePath),
  };
}

export function isToolAllowed(name: string, config: Config): boolean {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return false;
  if (config.allowedTools && !config.allowedTools.includes(name)) return false;
  if (config.supportMode) {
    if (SUPPORT_FORBIDDEN_TOOLS.has(name)) return false;
    if (tool.annotations.readOnlyHint) return true;
    if (!SUPPORT_SEND_TOOLS.has(name)) return false;
    // READ_ONLY still hides sends; support mode does not override it.
    return !config.readOnly;
  }
  if (config.readOnly) return tool.annotations.readOnlyHint;
  return true;
}

export function filterTools(config: Config): ToolDef[] {
  return tools.filter((t) => isToolAllowed(t.name, config));
}

export function assertToolAllowed(name: string, config: Config): void {
  if (!isToolAllowed(name, config)) {
    throw new SupportGuardError("TOOL_FORBIDDEN", `Tool '${name}' is not available in this server configuration.`);
  }
}

export function assertInstanceAllowed(instanceId: string, config: Config): void {
  const allow = config.allowedInstanceIds;
  if (!allow?.length) {
    if (config.supportMode) {
      throw new SupportGuardError(
        "INSTANCE_FORBIDDEN",
        "Support mode requires ZAPZAP_ALLOWED_INSTANCE_IDS (or ZAPZAP_INSTANCE_ID).",
      );
    }
    return;
  }
  if (!allow.includes(instanceId)) {
    throw new SupportGuardError("INSTANCE_FORBIDDEN", "This instance_id is not allowed.");
  }
}

export function isGroupDestination(raw: string): boolean {
  const n = raw.trim().toLowerCase();
  return n.endsWith("@g.us") || n.includes("@g.us") || n.endsWith("@broadcast") || n.includes("@newsletter");
}

/** Stable chat key: group JID kept, private chats reduced to digits (or lid). */
export function chatKey(raw: string): string {
  const n = normalizeNumber(raw).toLowerCase();
  if (n.endsWith("@g.us") || n.endsWith("@broadcast") || n.includes("@newsletter")) return n;
  if (n.endsWith("@lid")) return n;
  const base = n.split("@")[0] ?? n;
  return base.replace(/\D/g, "") || n;
}

export function chatIdForFind(raw: string): string {
  const n = normalizeNumber(raw);
  if (n.includes("@")) return n;
  return `${n}@s.whatsapp.net`;
}

/** WhatsApp ids appear as bare ids or OWNER:MSGID; compare the last segment. */
export function normalizeMessageId(id: string): string {
  const t = id.trim();
  const idx = t.lastIndexOf(":");
  return (idx >= 0 ? t.slice(idx + 1) : t).toUpperCase();
}

export function extractSentIds(payload: unknown): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (!value || depth > 4) return;
    if (typeof value === "string") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    const o = value as Record<string, unknown>;
    for (const k of ["messageId", "messageid", "id", "msgId"]) {
      if (typeof o[k] === "string" && o[k]) ids.add(normalizeMessageId(o[k] as string));
    }
    if (o.key && typeof o.key === "object") visit(o.key, depth + 1);
    if (o.data) visit(o.data, depth + 1);
    if (o.message) visit(o.message, depth + 1);
  };
  visit(payload, 0);
  return [...ids];
}

function asBool(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1 || value === "1") return true;
  if (value === "false" || value === 0 || value === "0") return false;
  return undefined;
}

function asTime(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function parseChatMessages(payload: unknown): ChatMessage[] {
  const raw = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object"
      ? ((payload as Record<string, unknown>).messages ??
        (payload as Record<string, unknown>).data ??
        [])
      : [];
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).messages)
      ? ((raw as Record<string, unknown>).messages as unknown[])
      : [];
  const out: ChatMessage[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const ids = [m.id, m.messageid, m.messageId, (m.key as Record<string, unknown> | undefined)?.id]
      .filter((v): v is string => typeof v === "string" && v.length > 0)
      .map(normalizeMessageId);
    if (!ids.length) continue;
    const fromMe =
      asBool(m.fromMe) ??
      asBool((m.key as Record<string, unknown> | undefined)?.fromMe) ??
      false;
    out.push({
      ids,
      fromMe,
      wasSentByApi: asBool(m.wasSentByApi),
      timestamp: asTime(m.messageTimestamp ?? m.timestamp ?? m.wa_timestamp),
    });
  }
  out.sort((a, b) => b.timestamp - a.timestamp);
  return out;
}

function dayStamp(now: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
}

function emptyDay(day: string): DayCount {
  return { day, count: 0 };
}

function emptyChat(day: string): ChatDayCount {
  return { day, count: 0, consecutive: 0, lastSendAt: 0 };
}

export class SupportState {
  private data: PersistedState;

  constructor(private readonly path?: string) {
    this.data = this.load();
  }

  private load(): PersistedState {
    const blank: PersistedState = {
      sentIds: [],
      chats: {},
      dailyTotal: emptyDay(""),
      lastSendAt: 0,
      takeoverUntil: {},
    };
    if (!this.path) return blank;
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<PersistedState>;
      return {
        sentIds: Array.isArray(parsed.sentIds) ? parsed.sentIds.map(String) : [],
        chats: parsed.chats && typeof parsed.chats === "object" ? parsed.chats : {},
        dailyTotal: parsed.dailyTotal ?? emptyDay(""),
        lastSendAt: typeof parsed.lastSendAt === "number" ? parsed.lastSendAt : 0,
        takeoverUntil: parsed.takeoverUntil && typeof parsed.takeoverUntil === "object" ? parsed.takeoverUntil : {},
      };
    } catch {
      return blank;
    }
  }

  persist(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.path);
  }

  hasSentId(id: string): boolean {
    return this.data.sentIds.includes(normalizeMessageId(id));
  }

  recordSentIds(ids: string[]): void {
    for (const id of ids) {
      const n = normalizeMessageId(id);
      if (!n || this.data.sentIds.includes(n)) continue;
      this.data.sentIds.push(n);
    }
    if (this.data.sentIds.length > MAX_SENT_IDS) {
      this.data.sentIds = this.data.sentIds.slice(-MAX_SENT_IDS);
    }
  }

  chatCount(chat: string, day: string): number {
    const row = this.data.chats[chat];
    return row && row.day === day ? row.count : 0;
  }

  consecutive(chat: string): number {
    return this.data.chats[chat]?.consecutive ?? 0;
  }

  setConsecutive(chat: string, n: number): void {
    const row = this.data.chats[chat] ?? emptyChat("");
    this.data.chats[chat] = { ...row, consecutive: n };
  }

  chatLastSendAt(chat: string): number {
    return this.data.chats[chat]?.lastSendAt ?? 0;
  }

  dailyCount(day: string): number {
    return this.data.dailyTotal.day === day ? this.data.dailyTotal.count : 0;
  }

  takeoverUntil(chat: string): number {
    return this.data.takeoverUntil[chat] ?? 0;
  }

  setTakeover(chat: string, until: number): void {
    this.data.takeoverUntil[chat] = until;
  }

  recordSend(chat: string, day: string, now: number): void {
    const current = this.chatCount(chat, day);
    const consecutive = this.consecutive(chat) + 1;
    this.data.chats[chat] = { day, count: current + 1, consecutive, lastSendAt: now };
    const total = this.dailyCount(day);
    this.data.dailyTotal = { day, count: total + 1 };
    this.data.lastSendAt = now;
  }

  get lastSendAt(): number {
    return this.data.lastSendAt;
  }
}

function idsMatch(message: ChatMessage, state: SupportState): boolean {
  return message.ids.some((id) => state.hasSentId(id));
}

/**
 * A fromMe message is treated as a human takeover when this MCP did not send it
 * and it was not sent through the API (phone / WhatsApp app). API sends from
 * flows stay allowed so a welcome flow does not lock the chat.
 */
export function isHumanFromMe(message: ChatMessage, state: SupportState): boolean {
  if (!message.fromMe) return false;
  if (idsMatch(message, state)) return false;
  if (message.wasSentByApi === true) return false;
  return true;
}

export function consecutiveMcpReplies(messages: ChatMessage[], state: SupportState): number {
  let n = 0;
  for (const m of messages) {
    if (!m.fromMe) break;
    if (idsMatch(m, state)) {
      n += 1;
      continue;
    }
    break;
  }
  return n;
}

async function fetchChatMessages(http: ZapZapHttp, instance: string, chat: string): Promise<ChatMessage[]> {
  const payload = await http.call({
    method: "POST",
    path: `/${encodeURIComponent(instance)}/message/find`,
    body: { chatid: chatIdForFind(chat), limit: FIND_LIMIT, offset: 0 },
  });
  return parseChatMessages(payload);
}

let sendChain: Promise<void> = Promise.resolve();

/** Serialize support-mode sends so interval, caps and consecutive counts stay consistent. */
export function withSendLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = sendChain.then(fn, fn);
  sendChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function enforceSendGuards(
  toolName: string,
  args: { number?: string },
  instance: string,
  config: Config,
  http: ZapZapHttp,
  runtime: SupportRuntime,
): Promise<void> {
  if (!config.supportMode || !SEND_TOOLS.has(toolName)) return;
  const dest = String(args.number ?? "");
  if (!dest) throw new SupportGuardError("INVALID_DESTINATION", "Recipient number is required.");
  if (isGroupDestination(dest)) {
    throw new SupportGuardError("GROUP_FORBIDDEN", "Support mode cannot send to groups.");
  }
  assertInstanceAllowed(instance, config);

  const now = runtime.now();
  const chat = chatKey(dest);
  const limits = config.supportLimits;
  const day = dayStamp(now);

  if (runtime.state.takeoverUntil(chat) > now) {
    throw new SupportGuardError(
      "HUMAN_TAKEOVER",
      "A human replied in this chat. Automatic sending is paused.",
    );
  }

  let messages: ChatMessage[];
  try {
    messages = await fetchChatMessages(http, instance, dest);
  } catch (err) {
    throw new SupportGuardError(
      "HISTORY_UNAVAILABLE",
      `Could not read chat history to enforce send guards (${(err as Error).message}).`,
    );
  }

  const lastFromMe = messages.find((m) => m.fromMe);
  const lastSendAt = runtime.state.chatLastSendAt(chat);
  // Ignore a human fromMe that is older than our last successful send: history can lag.
  const humanIsNewerThanOurSend = !lastFromMe?.timestamp || !lastSendAt || lastFromMe.timestamp >= lastSendAt;
  if (lastFromMe && isHumanFromMe(lastFromMe, runtime.state) && humanIsNewerThanOurSend) {
    const ageMs = lastFromMe.timestamp ? now - lastFromMe.timestamp : 0;
    const windowMs = limits.humanTakeoverHours * 3_600_000;
    if (!lastFromMe.timestamp || ageMs <= windowMs) {
      const until = (lastFromMe.timestamp || now) + windowMs;
      runtime.state.setTakeover(chat, Math.max(until, now + 1));
      runtime.state.persist();
      throw new SupportGuardError(
        "HUMAN_TAKEOVER",
        "A human replied in this chat. Automatic sending is paused.",
      );
    }
  }

  const latest = messages[0];
  // Only trust a customer message as a reset when it is at least as new as our last send.
  // A stale history page must not reopen the consecutive-reply window.
  if (latest && !latest.fromMe && (!lastSendAt || latest.timestamp >= lastSendAt)) {
    runtime.state.setConsecutive(chat, 0);
    runtime.state.persist();
  }
  const consecutive = Math.max(consecutiveMcpReplies(messages, runtime.state), runtime.state.consecutive(chat));
  if (consecutive >= limits.maxConsecutiveReplies) {
    throw new SupportGuardError(
      "CONSECUTIVE_LIMIT",
      `Already sent ${limits.maxConsecutiveReplies} replies in a row without a customer or human message.`,
    );
  }
  if (runtime.state.chatCount(chat, day) >= limits.maxSendsPerChatPerDay) {
    throw new SupportGuardError("CHAT_DAILY_LIMIT", "Daily send limit for this conversation was reached.");
  }
  if (runtime.state.dailyCount(day) >= limits.maxSendsPerDay) {
    throw new SupportGuardError("DAILY_LIMIT", "Daily send limit for this server was reached.");
  }

  const jitter = limits.sendJitterMs > 0 ? Math.floor(runtime.random() * (limits.sendJitterMs + 1)) : 0;
  const wait = runtime.state.lastSendAt + limits.minSendIntervalMs + jitter - now;
  if (wait > 0) await runtime.sleep(wait);
}

export function recordSuccessfulSend(
  toolName: string,
  args: { number?: string },
  payload: unknown,
  config: Config,
  runtime: SupportRuntime,
): void {
  if (!config.supportMode || !SEND_TOOLS.has(toolName)) return;
  const dest = String(args.number ?? "");
  if (!dest) return;
  const now = runtime.now();
  runtime.state.recordSentIds(extractSentIds(payload));
  runtime.state.recordSend(chatKey(dest), dayStamp(now), now);
  runtime.state.persist();
}
