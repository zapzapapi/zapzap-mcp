import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, runTool } from "../src/server.js";
import { createHttp } from "../src/client.js";
import { tools } from "../src/tools.js";
import { DEFAULT_SUPPORT_LIMITS } from "../src/config.js";
import { SupportState, defaultSupportRuntime, type SupportRuntime } from "../src/support.js";
import { config } from "./helpers.js";
import type { Call } from "./helpers.js";

const INSTANCE = "7bbf3aad-1005-4add-ac0c-e28246a3a8a7";
const OTHER = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const PHONE = "5511999999999";

function supportConfig(over: Partial<typeof config> = {}) {
  return {
    ...config,
    supportMode: true,
    readOnly: false,
    defaultInstanceId: INSTANCE,
    allowedInstanceIds: [INSTANCE],
    supportLimits: {
      ...DEFAULT_SUPPORT_LIMITS,
      minSendIntervalMs: 0,
      sendJitterMs: 0,
      ...over.supportLimits,
    },
    ...over,
  };
}

function runtime(over: Partial<SupportRuntime> = {}): SupportRuntime {
  return {
    now: () => 1_700_000_000_000,
    sleep: async () => {},
    random: () => 0,
    state: new SupportState(),
    ...over,
  };
}

type Handler = (call: Call) => { status?: number; body: unknown };

function routingFetch(handler: Handler, calls: Call[] = []): typeof fetch {
  return (async (input: any, init: any) => {
    const call: Call = {
      url: String(input),
      method: init.method,
      headers: init.headers,
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const { status = 200, body } = handler(call);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

async function connect(cfg: ReturnType<typeof supportConfig>, handler: Handler, rt = runtime()) {
  const calls: Call[] = [];
  const server = createServer(cfg, createHttp(cfg, routingFetch(handler, calls)), rt);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, calls, rt };
}

function history(messages: unknown[]) {
  return { messages, total: messages.length };
}

function customerMsg(ts: number) {
  return {
    id: `owner:CUST${ts}`,
    messageid: `CUST${ts}`,
    fromMe: false,
    wasSentByApi: false,
    messageTimestamp: ts,
    chatid: `${PHONE}@s.whatsapp.net`,
  };
}

function mcpMsg(id: string, ts: number) {
  return {
    id: `owner:${id}`,
    messageid: id,
    fromMe: true,
    wasSentByApi: true,
    messageTimestamp: ts,
    chatid: `${PHONE}@s.whatsapp.net`,
  };
}

function humanMsg(ts: number) {
  return {
    id: "owner:HUMAN1",
    messageid: "HUMAN1",
    fromMe: true,
    wasSentByApi: false,
    messageTimestamp: ts,
    chatid: `${PHONE}@s.whatsapp.net`,
  };
}

test("support mode lists only allowed tools and refuses a forbidden tool called directly", async () => {
  const cfg = supportConfig();
  const { client, calls } = await connect(cfg, () => ({ body: {} }));
  const { tools: listed } = await client.listTools();
  const names = listed.map((t) => t.name);
  assert.ok(names.includes("send_text"));
  assert.ok(names.includes("send_media"));
  assert.ok(names.includes("find_messages"));
  assert.ok(!names.includes("delete_message"));
  assert.ok(!names.includes("edit_message"));
  assert.ok(!names.includes("react_to_message"));
  assert.ok(!names.includes("create_group"));
  assert.ok(!names.includes("list_groups"));

  const listedCall: any = await client
    .callTool({ name: "delete_message", arguments: { instance_id: INSTANCE, message_id: "x" } })
    .catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
  assert.equal(listedCall.isError, true);
  assert.equal(calls.length, 0);

  const del = tools.find((t) => t.name === "delete_message")!;
  const direct = await runTool(del, { instance_id: INSTANCE, message_id: "x" }, cfg, createHttp(cfg, routingFetch(() => ({ body: {} }))));
  assert.equal("isError" in direct && direct.isError, true);
  assert.match(direct.content[0]!.text, /TOOL_FORBIDDEN/);
});

test("support mode still hides send tools when READ_ONLY=true", async () => {
  const { client } = await connect(supportConfig({ readOnly: true }), () => ({ body: {} }));
  const { tools: listed } = await client.listTools();
  assert.ok(listed.every((t) => t.annotations?.readOnlyHint === true));
  assert.ok(!listed.some((t) => t.name === "send_text"));
});

test("ALLOWED_TOOLS cannot re-enable a tool forbidden in support mode", async () => {
  const cfg = supportConfig({ allowedTools: ["find_messages", "send_text", "delete_message"] });
  const { client } = await connect(cfg, () => ({ body: {} }));
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.deepEqual(names.sort(), ["find_messages", "send_text"]);
});

test("wrong instance is refused before any send", async () => {
  const { client, calls } = await connect(supportConfig(), () => ({ body: { messageid: "X" } }));
  const res: any = await client.callTool({
    name: "send_text",
    arguments: { instance_id: OTHER, number: PHONE, text: "Oi" },
  });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /INSTANCE_FORBIDDEN/);
  assert.equal(calls.length, 0);
});

test("group destination is refused", async () => {
  const { client, calls } = await connect(supportConfig(), () => ({ body: history([]) }));
  const res: any = await client.callTool({
    name: "send_text",
    arguments: { number: "120363012345678901@g.us", text: "Oi grupo" },
  });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /GROUP_FORBIDDEN/);
  assert.equal(calls.filter((c) => c.url.includes("/send/")).length, 0);
});

test("send_media ptt is allowed to a private chat", async () => {
  const now = 1_700_000_000_000;
  const { client, calls } = await connect(
    supportConfig(),
    (call) => {
      if (call.url.includes("/message/find")) return { body: history([customerMsg(now - 1000)]) };
      return { body: { messageid: "PTT1", status: "sent" } };
    },
    runtime({ now: () => now }),
  );
  const res: any = await client.callTool({
    name: "send_media",
    arguments: { number: PHONE, type: "ptt", file_url: "https://cdn.example.test/a.ogg" },
  });
  assert.notEqual(res.isError, true);
  assert.ok(calls.some((c) => c.url.includes("/send/media") && c.body.type === "ptt"));
});

test("third consecutive MCP reply is refused", async () => {
  const now = 1_700_000_000_000;
  const rt = runtime({ now: () => now });
  rt.state.recordSentIds(["MCP1", "MCP2"]);
  const { client, calls } = await connect(
    supportConfig(),
    (call) => {
      if (call.url.includes("/message/find")) {
        return { body: history([mcpMsg("MCP2", now - 1000), mcpMsg("MCP1", now - 2000), customerMsg(now - 3000)]) };
      }
      return { body: { messageid: "MCP3" } };
    },
    rt,
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "terceira" } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /CONSECUTIVE_LIMIT/);
  assert.equal(calls.filter((c) => c.url.includes("/send/")).length, 0);
});

test("customer message resets the consecutive reply count", async () => {
  const now = 1_700_000_000_000;
  const rt = runtime({ now: () => now });
  rt.state.recordSentIds(["MCP1", "MCP2"]);
  rt.state.setConsecutive(PHONE, 2);
  const { client } = await connect(
    supportConfig(),
    (call) => {
      if (call.url.includes("/message/find")) {
        return { body: history([customerMsg(now - 500), mcpMsg("MCP2", now - 1000), mcpMsg("MCP1", now - 2000)]) };
      }
      return { body: { messageid: "MCP3" } };
    },
    rt,
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "depois do cliente" } });
  assert.notEqual(res.isError, true);
});

test("per-chat and global daily caps are enforced", async () => {
  const now = 1_700_000_000_000;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));

  const chatRt = runtime({ now: () => now });
  for (let i = 0; i < 2; i++) chatRt.state.recordSend(PHONE, day, now);
  chatRt.state.setConsecutive(PHONE, 0);
  const chat = await connect(
    supportConfig({ supportLimits: { ...DEFAULT_SUPPORT_LIMITS, minSendIntervalMs: 0, sendJitterMs: 0, maxSendsPerChatPerDay: 2 } }),
    (call) => (call.url.includes("/message/find") ? { body: history([customerMsg(now - 1000)]) } : { body: { messageid: "Z" } }),
    chatRt,
  );
  const chatRes: any = await chat.client.callTool({ name: "send_text", arguments: { number: PHONE, text: "cap" } });
  assert.equal(chatRes.isError, true);
  assert.match(chatRes.content[0].text, /CHAT_DAILY_LIMIT/);

  const dayRt = runtime({ now: () => now });
  dayRt.state.recordSend("5511888888888", day, now);
  dayRt.state.recordSend("5511777777777", day, now);
  const daily = await connect(
    supportConfig({ supportLimits: { ...DEFAULT_SUPPORT_LIMITS, minSendIntervalMs: 0, sendJitterMs: 0, maxSendsPerDay: 2 } }),
    (call) => (call.url.includes("/message/find") ? { body: history([customerMsg(now - 1000)]) } : { body: { messageid: "Z" } }),
    dayRt,
  );
  const dayRes: any = await daily.client.callTool({ name: "send_text", arguments: { number: PHONE, text: "cap" } });
  assert.equal(dayRes.isError, true);
  assert.match(dayRes.content[0].text, /DAILY_LIMIT/);
});

test("HUMAN_TAKEOVER when last fromMe was not sent by this MCP", async () => {
  const now = 1_700_000_000_000;
  const { client, calls } = await connect(
    supportConfig(),
    (call) => {
      if (call.url.includes("/message/find")) return { body: history([humanMsg(now - 60_000), customerMsg(now - 120_000)]) };
      return { body: { messageid: "SHOULD_NOT" } };
    },
    runtime({ now: () => now }),
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "nao enviar" } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /HUMAN_TAKEOVER/);
  assert.equal(calls.filter((c) => c.url.includes("/send/")).length, 0);
});

test("MCP-sent fromMe is not treated as human takeover", async () => {
  const now = 1_700_000_000_000;
  const rt = runtime({ now: () => now });
  rt.state.recordSentIds(["MCP1"]);
  const { client } = await connect(
    supportConfig(),
    (call) => {
      if (call.url.includes("/message/find")) return { body: history([mcpMsg("MCP1", now - 1000), customerMsg(now - 2000)]) };
      return { body: { messageid: "MCP2" } };
    },
    rt,
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "segunda" } });
  assert.notEqual(res.isError, true);
});

test("support state persists sent ids to disk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zapzap-mcp-"));
  const path = join(dir, "state.json");
  const first = new SupportState(path);
  first.recordSentIds(["ABC123"]);
  first.recordSend(PHONE, "2026-12-30", 1);
  first.persist();
  const second = new SupportState(path);
  assert.equal(second.hasSentId("owner:ABC123"), true);
  assert.equal(second.chatCount(PHONE, "2026-12-30"), 1);
});

test("default runtime uses configured state path", () => {
  const rt = defaultSupportRuntime(supportConfig({ supportLimits: { ...DEFAULT_SUPPORT_LIMITS, statePath: undefined } }));
  assert.ok(rt.state);
});

test("without support env the default server still lists every tool", async () => {
  const calls: Call[] = [];
  const server = createServer(config, createHttp(config, routingFetch(() => ({ body: { ok: true } }), calls)));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools: listed } = await client.listTools();
  assert.equal(listed.length, tools.length);
});
