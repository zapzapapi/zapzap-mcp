import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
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
  chatid?: string;
  senderPn?: string;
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
  /** Maps a @lid chat to the phone key once history reveals the phone. */
  lidAliases: Record<string, string>;
}

export interface SupportRuntime {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  state: SupportState;
}

const MAX_SENT_IDS = 5_000;
const FIND_LIMIT = 100;
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;
const CHAT_RETENTION_MS = 2 * 86_400_000;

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
  if (n.endsWith("@g.us") || n.includes("@g.us") || n.endsWith("@broadcast") || n.includes("@newsletter")) {
    return true;
  }
  if (/^\d+-\d+$/.test(n)) return true;
  if (!n.includes("@")) {
    const digits = n.replace(/\D/g, "");
    if (digits.length > 15) return true;
  }
  return false;
}

/** Brazilian mobiles share one key with or without the 9th digit (55 + DDD + 9 + 8 digits). */
export function canonicalPhoneKey(digits: string): string {
  if (digits.length === 13 && digits.startsWith("55") && Number(digits.slice(2, 4)) >= 11 && digits[4] === "9") {
    return digits.slice(0, 4) + digits.slice(5);
  }
  return digits;
}

/** Stable chat key: group JID kept, private chats reduced to a canonical phone (or lid). */
export function chatKey(raw: string): string {
  const n = normalizeNumber(raw).toLowerCase();
  if (n.endsWith("@g.us") || n.endsWith("@broadcast") || n.includes("@newsletter")) return n;
  if (n.endsWith("@lid")) return n;
  const base = (n.split("@")[0] ?? n).split(":")[0] ?? n;
  const digits = base.replace(/\D/g, "");
  return digits ? canonicalPhoneKey(digits) : n;
}

export function chatIdForFind(raw: string): string {
  const n = normalizeNumber(raw);
  if (n.includes("@")) return n;
  return `${n}@s.whatsapp.net`;
}

const TEXT_LIMIT = 4096;
const CAPTION_LIMIT = 1024;

function stripLeadingSignature(text: string, signature: string): string {
  let body = text;
  for (;;) {
    const trimmed = body.replace(/^\s+/, "");
    if (!trimmed.startsWith(signature)) return trimmed;
    body = trimmed.slice(signature.length).replace(/^[ \t]*\r?\n?/, "");
  }
}

/**
 * Prefix support-mode text with the attendant signature.
 * Existing leading copies of the prefix are removed and the standard
 * `signature\\nbody` form is rebuilt. Over-limit text is refused, never truncated.
 */
export function applySupportSignature(text: string, signature: string, limit: number, kind: "text" | "caption"): string {
  const signed = `${signature}\n${stripLeadingSignature(text, signature)}`;
  if (signed.length > limit) {
    throw new SupportGuardError(
      "MESSAGE_TOO_LONG",
      `Signed ${kind} is ${signed.length} characters; the limit is ${limit}. Split the message and send it again.`,
    );
  }
  return signed;
}

/** Apply the optional support signature after send guards. Audio and documents are left unchanged. */
export function signSupportSend(toolName: string, args: any, config: Config): any {
  const signature = config.supportSignature?.trim();
  if (!config.supportMode || !signature) return args;
  if (toolName === "send_text") {
    return { ...args, text: applySupportSignature(String(args.text ?? ""), signature, TEXT_LIMIT, "text") };
  }
  if (toolName === "send_media" && (args.type === "image" || args.type === "video")) {
    const caption = typeof args.caption === "string" ? args.caption : "";
    return { ...args, caption: applySupportSignature(caption, signature, CAPTION_LIMIT, "caption") };
  }
  return args;
}

export function assertPrivateDestination(raw: string): void {
  const n = normalizeNumber(raw).trim();
  if (!n) throw new SupportGuardError("INVALID_DESTINATION", "Recipient number is required.");
  if (isGroupDestination(n)) {
    throw new SupportGuardError("GROUP_FORBIDDEN", "Support mode cannot send to groups.");
  }
  if (n.includes("@")) {
    const domain = n.slice(n.indexOf("@") + 1).toLowerCase();
    if (domain === "lid" || domain === "s.whatsapp.net" || domain === "c.us") return;
    throw new SupportGuardError("INVALID_DESTINATION", "Support mode only sends to a private chat.");
  }
  const digits = n.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    throw new SupportGuardError(
      digits.length > 15 ? "GROUP_FORBIDDEN" : "INVALID_DESTINATION",
      digits.length > 15
        ? "Support mode cannot send to groups."
        : "Recipient must be a phone number with 10 to 15 digits.",
    );
  }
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
    const preferred = [o.messageid, o.messageId, (o.key as Record<string, unknown> | undefined)?.id];
    for (const v of preferred) {
      if (typeof v === "string" && v) ids.add(normalizeMessageId(v));
    }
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

function historyUnavailable(detail: string): never {
  throw new SupportGuardError("HISTORY_UNAVAILABLE", `Could not read chat history to enforce send guards (${detail}).`);
}

function messageListFrom(payload: unknown): unknown[] {
  if (typeof payload === "string" || payload == null) {
    historyUnavailable("response was not JSON");
  }
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== "object") historyUnavailable("unexpected response format");
  const o = payload as Record<string, unknown>;
  if (Array.isArray(o.messages)) return o.messages;
  if (o.data && typeof o.data === "object" && Array.isArray((o.data as Record<string, unknown>).messages)) {
    return (o.data as Record<string, unknown>).messages as unknown[];
  }
  historyUnavailable("unexpected response format");
}

export function parseChatMessages(payload: unknown): ChatMessage[] {
  const list = messageListFrom(payload);
  const out: ChatMessage[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") historyUnavailable("message entry was not an object");
    const m = item as Record<string, unknown>;
    const ids = [m.messageid, m.messageId, m.id, (m.key as Record<string, unknown> | undefined)?.id]
      .filter((v): v is string => typeof v === "string" && v.length > 0)
      .map(normalizeMessageId);
    if (!ids.length) historyUnavailable("message without id");
    const fromMe =
      asBool(m.fromMe) ??
      asBool((m.key as Record<string, unknown> | undefined)?.fromMe) ??
      false;
    out.push({
      ids,
      fromMe,
      wasSentByApi: asBool(m.wasSentByApi),
      timestamp: asTime(m.messageTimestamp ?? m.timestamp ?? m.wa_timestamp),
      chatid: typeof m.chatid === "string" ? m.chatid : undefined,
      senderPn: typeof m.sender_pn === "string" ? m.sender_pn : typeof m.senderPn === "string" ? m.senderPn : undefined,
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

function blankState(): PersistedState {
  return {
    sentIds: [],
    chats: {},
    dailyTotal: emptyDay(""),
    lastSendAt: 0,
    takeoverUntil: {},
    lidAliases: {},
  };
}

function parseState(raw: string): PersistedState {
  const parsed = JSON.parse(raw) as Partial<PersistedState>;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("state file is not an object");
  }
  return {
    sentIds: Array.isArray(parsed.sentIds) ? parsed.sentIds.map(String) : [],
    chats: parsed.chats && typeof parsed.chats === "object" ? parsed.chats : {},
    dailyTotal: parsed.dailyTotal ?? emptyDay(""),
    lastSendAt: typeof parsed.lastSendAt === "number" ? parsed.lastSendAt : 0,
    takeoverUntil: parsed.takeoverUntil && typeof parsed.takeoverUntil === "object" ? parsed.takeoverUntil : {},
    lidAliases: parsed.lidAliases && typeof parsed.lidAliases === "object" ? parsed.lidAliases : {},
  };
}

export class SupportState {
  private data: PersistedState;
  unavailable = false;

  constructor(private readonly path?: string) {
    this.data = this.load();
  }

  get filePath(): string | undefined {
    return this.path;
  }

  reload(): void {
    this.data = this.load();
  }

  private load(): PersistedState {
    this.unavailable = false;
    if (!this.path) return blankState();
    if (!existsSync(this.path)) return blankState();
    try {
      return parseState(readFileSync(this.path, "utf8"));
    } catch {
      this.unavailable = true;
      return blankState();
    }
  }

  persist(): void {
    if (!this.path || this.unavailable) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.path);
  }

  prune(now: number): void {
    for (const [chat, until] of Object.entries(this.data.takeoverUntil)) {
      if (until <= now) delete this.data.takeoverUntil[chat];
    }
    const today = dayStamp(now);
    for (const [chat, row] of Object.entries(this.data.chats)) {
      const stale = row.lastSendAt > 0 && now - row.lastSendAt > CHAT_RETENTION_MS;
      if (stale && row.day !== today) delete this.data.chats[chat];
    }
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
    const prev = this.data.takeoverUntil[chat] ?? 0;
    this.data.takeoverUntil[chat] = Math.max(prev, until);
  }

  aliasLid(lid: string, phoneKey: string): void {
    this.data.lidAliases[lid] = phoneKey;
  }

  resolveKey(rawKey: string): string {
    return this.data.lidAliases[rawKey] ?? rawKey;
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
 * A fromMe message counts as a human takeover when this MCP did not send it
 * and it was not sent through the API. Panel replies also set wasSentByApi,
 * so the team must take a chat over from the phone, not from the panel.
 */
export function isHumanFromMe(message: ChatMessage, state: SupportState): boolean {
  if (!message.fromMe) return false;
  if (idsMatch(message, state)) return false;
  if (message.wasSentByApi === true) return false;
  return true;
}

export function latestHumanFromMe(
  messages: ChatMessage[],
  state: SupportState,
  now: number,
  windowMs: number,
): ChatMessage | undefined {
  let latest: ChatMessage | undefined;
  for (const m of messages) {
    if (!isHumanFromMe(m, state)) continue;
    const ts = m.timestamp || now;
    if (now - ts > windowMs) continue;
    if (!latest || ts > (latest.timestamp || 0)) latest = m;
  }
  return latest;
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

function phoneFromHistory(messages: ChatMessage[]): string | undefined {
  for (const m of messages) {
    for (const raw of [m.senderPn, m.chatid]) {
      if (!raw || raw.toLowerCase().includes("@lid") || raw.toLowerCase().includes("@g.us")) continue;
      const key = chatKey(raw);
      if (/^\d{10,15}$/.test(key) || (key.length === 12 && key.startsWith("55"))) return key;
    }
  }
  return undefined;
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

export function withSendLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = sendChain.then(fn, fn);
  sendChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function withFileLock<T>(path: string | undefined, sleep: (ms: number) => Promise<void>, fn: () => Promise<T>): Promise<T> {
  if (!path) return fn();
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        const age = Date.now() - statSync(lock).mtimeMs;
        if (age > LOCK_STALE_MS) rmdirSync(lock);
      } catch {
        /* lock disappeared */
      }
      if (Date.now() - started > LOCK_WAIT_MS) {
        throw new SupportGuardError("STATE_UNAVAILABLE", "Could not lock the support state file.");
      }
      await sleep(25);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      /* already released */
    }
  }
}

function assertStateReady(config: Config, state: SupportState): void {
  if (!config.supportLimits.statePath) {
    throw new SupportGuardError("STATE_UNAVAILABLE", "Support mode requires ZAPZAP_SUPPORT_STATE_PATH.");
  }
  state.reload();
  if (state.unavailable) {
    throw new SupportGuardError("STATE_UNAVAILABLE", "Support state file exists but could not be read.");
  }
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
  assertPrivateDestination(dest);
  assertInstanceAllowed(instance, config);

  await withFileLock(config.supportLimits.statePath, runtime.sleep, async () => {
    assertStateReady(config, runtime.state);

    const now = runtime.now();
    const limits = config.supportLimits;
    const day = dayStamp(now);
    const windowMs = limits.humanTakeoverHours * 3_600_000;
    runtime.state.prune(now);

    let messages: ChatMessage[];
    try {
      messages = await fetchChatMessages(http, instance, dest);
    } catch (err) {
      if (err instanceof SupportGuardError) throw err;
      throw new SupportGuardError(
        "HISTORY_UNAVAILABLE",
        `Could not read chat history to enforce send guards (${(err as Error).message}).`,
      );
    }

    let chat = chatKey(dest);
    if (chat.endsWith("@lid")) {
      const phone = phoneFromHistory(messages);
      if (phone) {
        runtime.state.aliasLid(chat, phone);
        chat = phone;
      } else {
        chat = runtime.state.resolveKey(chat);
      }
    }

    const human = latestHumanFromMe(messages, runtime.state, now, windowMs);
    if (human) {
      const until = (human.timestamp || now) + windowMs;
      runtime.state.setTakeover(chat, until);
      runtime.state.setConsecutive(chat, 0);
      runtime.state.persist();
    }

    if (runtime.state.takeoverUntil(chat) > now) {
      throw new SupportGuardError(
        "HUMAN_TAKEOVER",
        "A human replied in this chat. Automatic sending is paused.",
      );
    }

    const latest = messages[0];
    const lastSendAt = runtime.state.chatLastSendAt(chat);
    const interrupted =
      latest &&
      (!latest.fromMe || isHumanFromMe(latest, runtime.state)) &&
      (!lastSendAt || !latest.timestamp || latest.timestamp >= lastSendAt);
    if (interrupted) {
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
  });
}

/** Lock, reload, mutate and persist. Used by tests that simulate two processes. */
export async function updateSupportState(
  path: string,
  fn: (state: SupportState) => void,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  await withFileLock(path, sleep, async () => {
    const state = new SupportState(path);
    if (state.unavailable) {
      throw new SupportGuardError("STATE_UNAVAILABLE", "Support state file exists but could not be read.");
    }
    fn(state);
    state.persist();
  });
}

export async function recordSuccessfulSend(
  toolName: string,
  args: { number?: string },
  payload: unknown,
  config: Config,
  runtime: SupportRuntime,
): Promise<void> {
  if (!config.supportMode || !SEND_TOOLS.has(toolName)) return;
  const dest = String(args.number ?? "");
  if (!dest) return;
  await withFileLock(config.supportLimits.statePath, runtime.sleep, async () => {
    assertStateReady(config, runtime.state);
    const now = runtime.now();
    let chat = chatKey(dest);
    chat = runtime.state.resolveKey(chat);
    runtime.state.recordSentIds(extractSentIds(payload));
    runtime.state.recordSend(chat, dayStamp(now), now);
    runtime.state.prune(now);
    runtime.state.persist();
  });
}
