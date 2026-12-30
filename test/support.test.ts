import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, runTool } from "../src/server.js";
import { createHttp } from "../src/client.js";
import { tools } from "../src/tools.js";
import { DEFAULT_SUPPORT_LIMITS } from "../src/config.js";
import { SupportState, chatKey, defaultSupportRuntime, updateSupportState, type SupportRuntime } from "../src/support.js";
import { config } from "./helpers.js";
import type { Call } from "./helpers.js";

const INSTANCE = "7bbf3aad-1005-4add-ac0c-e28246a3a8a7";
const OTHER = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const PHONE = "5511999999999";
const PHONE_KEY = chatKey(PHONE);

function tempStatePath(): string {
  return join(mkdtempSync(join(tmpdir(), "zapzap-mcp-")), "state.json");
}

function supportConfig(over: Partial<typeof config> = {}) {
  const statePath = over.supportLimits?.statePath ?? tempStatePath();
  return {
    ...config,
    supportMode: true,
    readOnly: false,
    defaultInstanceId: INSTANCE,
    allowedInstanceIds: [INSTANCE],
    ...over,
    supportLimits: {
      ...DEFAULT_SUPPORT_LIMITS,
      minSendIntervalMs: 0,
      sendJitterMs: 0,
      statePath,
      ...over.supportLimits,
    },
  };
}

function runtime(over: Partial<SupportRuntime> = {}, statePath?: string): SupportRuntime {
  return {
    now: () => 1_700_000_000_000,
    sleep: async () => {},
    random: () => 0,
    state: new SupportState(statePath),
    ...over,
  };
}

function boundRuntime(cfg: ReturnType<typeof supportConfig>, over: Partial<SupportRuntime> = {}): SupportRuntime {
  return runtime(over, cfg.supportLimits.statePath);
}

type Handler = (call: Call) => { status?: number; body: unknown; raw?: string };

function routingFetch(handler: Handler, calls: Call[] = []): typeof fetch {
  return (async (input: any, init: any) => {
    const call: Call = {
      url: String(input),
      method: init.method,
      headers: init.headers,
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const { status = 200, body, raw } = handler(call);
    const text = raw ?? JSON.stringify(body);
    return new Response(text, { status, headers: { "content-type": raw ? "text/plain" : "application/json" } });
  }) as typeof fetch;
}

async function connect(cfg: ReturnType<typeof supportConfig>, handler: Handler, rt?: SupportRuntime) {
  const calls: Call[] = [];
  const support = rt ?? runtime({}, cfg.supportLimits.statePath);
  const server = createServer(cfg, createHttp(cfg, routingFetch(handler, calls)), support);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, calls, rt: support };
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

test("send_media keeps image, document, audio and ptt", async () => {
  const now = 1_700_000_000_000;
  for (const type of ["image", "document", "audio", "ptt"] as const) {
    const cfg = supportConfig();
    const { client, calls } = await connect(
      cfg,
      (call) => {
        if (call.url.includes("/message/find")) return { body: history([customerMsg(now - 1000)]) };
        return { body: { messageid: `M${type}`, status: "sent" } };
      },
      boundRuntime(cfg, { now: () => now }),
    );
    const args: Record<string, string> = { number: PHONE, type, file_url: "https://cdn.example.test/a.bin" };
    if (type === "document") args.doc_name = "print.pdf";
    const res: any = await client.callTool({ name: "send_media", arguments: args });
    assert.notEqual(res.isError, true, type);
    assert.ok(calls.some((c) => c.url.includes("/send/media") && c.body.type === type), type);
  }
});

test("third consecutive MCP reply is refused", async () => {
  const now = 1_700_000_000_000;
  const cfg = supportConfig();
  const rt = boundRuntime(cfg, { now: () => now });
  rt.state.recordSentIds(["MCP1", "MCP2"]);
  rt.state.persist();
  const { client, calls } = await connect(
    cfg,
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
  const cfg = supportConfig();
  const rt = boundRuntime(cfg, { now: () => now });
  rt.state.recordSentIds(["MCP1", "MCP2"]);
  rt.state.setConsecutive(PHONE_KEY, 2);
  rt.state.persist();
  const { client } = await connect(
    cfg,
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

test("human message resets the consecutive reply count", async () => {
  const now = 1_700_000_000_000;
  const cfg = supportConfig();
  const rt = boundRuntime(cfg, { now: () => now });
  rt.state.recordSentIds(["MCP1", "MCP2"]);
  rt.state.setConsecutive(PHONE_KEY, 2);
  rt.state.persist();
  const { client } = await connect(
    cfg,
    (call) => {
      if (call.url.includes("/message/find")) {
        return { body: history([humanMsg(now - 3 * 3_600_000), mcpMsg("MCP2", now - 4 * 3_600_000)]) };
      }
      return { body: { messageid: "MCP3" } };
    },
    rt,
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "depois do humano" } });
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

  const chatCfg = supportConfig({
    supportLimits: { ...DEFAULT_SUPPORT_LIMITS, minSendIntervalMs: 0, sendJitterMs: 0, maxSendsPerChatPerDay: 2 },
  });
  const chatRt = boundRuntime(chatCfg, { now: () => now });
  for (let i = 0; i < 2; i++) chatRt.state.recordSend(PHONE_KEY, day, now);
  chatRt.state.setConsecutive(PHONE_KEY, 0);
  chatRt.state.persist();
  const chat = await connect(
    chatCfg,
    (call) => (call.url.includes("/message/find") ? { body: history([customerMsg(now - 1000)]) } : { body: { messageid: "Z" } }),
    chatRt,
  );
  const chatRes: any = await chat.client.callTool({ name: "send_text", arguments: { number: PHONE, text: "cap" } });
  assert.equal(chatRes.isError, true);
  assert.match(chatRes.content[0].text, /CHAT_DAILY_LIMIT/);

  const dayCfg = supportConfig({
    supportLimits: { ...DEFAULT_SUPPORT_LIMITS, minSendIntervalMs: 0, sendJitterMs: 0, maxSendsPerDay: 2 },
  });
  const dayRt = boundRuntime(dayCfg, { now: () => now });
  dayRt.state.recordSend(chatKey("5511888888888"), day, now);
  dayRt.state.recordSend(chatKey("5511777777777"), day, now);
  dayRt.state.persist();
  const daily = await connect(
    dayCfg,
    (call) => (call.url.includes("/message/find") ? { body: history([customerMsg(now - 1000)]) } : { body: { messageid: "Z" } }),
    dayRt,
  );
  const dayRes: any = await daily.client.callTool({ name: "send_text", arguments: { number: PHONE, text: "cap" } });
  assert.equal(dayRes.isError, true);
  assert.match(dayRes.content[0].text, /DAILY_LIMIT/);
});

test("HUMAN_TAKEOVER when last fromMe was not sent by this MCP", async () => {
  const now = 1_700_000_000_000;
  const cfg = supportConfig();
  const { client, calls } = await connect(
    cfg,
    (call) => {
      if (call.url.includes("/message/find")) return { body: history([humanMsg(now - 60_000), customerMsg(now - 120_000)]) };
      return { body: { messageid: "SHOULD_NOT" } };
    },
    boundRuntime(cfg, { now: () => now }),
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "nao enviar" } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /HUMAN_TAKEOVER/);
  assert.equal(calls.filter((c) => c.url.includes("/send/")).length, 0);
});

test("human reply followed by an API notice still triggers HUMAN_TAKEOVER", async () => {
  const now = 1_700_000_000_000;
  const cfg = supportConfig();
  const { client, calls } = await connect(
    cfg,
    (call) => {
      if (call.url.includes("/message/find")) {
        return {
          body: history([
            {
              id: "owner:FLOW1",
              messageid: "FLOW1",
              fromMe: true,
              wasSentByApi: true,
              messageTimestamp: now - 10_000,
            },
            humanMsg(now - 60_000),
            customerMsg(now - 120_000),
          ]),
        };
      }
      return { body: { messageid: "SHOULD_NOT" } };
    },
    boundRuntime(cfg, { now: () => now }),
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "nao enviar" } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /HUMAN_TAKEOVER/);
  assert.equal(calls.filter((c) => c.url.includes("/send/")).length, 0);
});

test("active pause renews takeoverUntil from a newer human message", async () => {
  const now = 1_700_000_000_000;
  const cfg = supportConfig();
  const rt = boundRuntime(cfg, { now: () => now });
  rt.state.setTakeover(PHONE_KEY, now + 60_000);
  rt.state.persist();
  const newer = now - 5_000;
  const { client } = await connect(
    cfg,
    (call) => {
      if (call.url.includes("/message/find")) return { body: history([humanMsg(newer)]) };
      return { body: { messageid: "SHOULD_NOT" } };
    },
    rt,
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "nao" } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /HUMAN_TAKEOVER/);
  const reloaded = new SupportState(cfg.supportLimits.statePath);
  assert.equal(reloaded.takeoverUntil(PHONE_KEY), newer + 2 * 3_600_000);
});

test("MCP-sent fromMe is not treated as human takeover", async () => {
  const now = 1_700_000_000_000;
  const cfg = supportConfig();
  const rt = boundRuntime(cfg, { now: () => now });
  rt.state.recordSentIds(["MCP1"]);
  rt.state.persist();
  const { client } = await connect(
    cfg,
    (call) => {
      if (call.url.includes("/message/find")) return { body: history([mcpMsg("MCP1", now - 1000), customerMsg(now - 2000)]) };
      return { body: { messageid: "MCP2" } };
    },
    rt,
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "segunda" } });
  assert.notEqual(res.isError, true);
});

test("unreadable 200 history fails closed", async () => {
  const cfg = supportConfig();
  const { client, calls } = await connect(cfg, (call) => {
    if (call.url.includes("/message/find")) return { body: { ok: true } };
    return { body: { messageid: "SHOULD_NOT" } };
  });
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "Oi" } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /HISTORY_UNAVAILABLE/);
  assert.equal(calls.filter((c) => c.url.includes("/send/")).length, 0);

  const raw = await connect(supportConfig(), (call) => {
    if (call.url.includes("/message/find")) return { body: null, raw: "not-json" };
    return { body: { messageid: "SHOULD_NOT" } };
  });
  const rawRes: any = await raw.client.callTool({ name: "send_text", arguments: { number: PHONE, text: "Oi" } });
  assert.equal(rawRes.isError, true);
  assert.match(rawRes.content[0].text, /HISTORY_UNAVAILABLE/);

  const noId = await connect(supportConfig(), (call) => {
    if (call.url.includes("/message/find")) return { body: history([{ fromMe: true, text: "x" }]) };
    return { body: { messageid: "SHOULD_NOT" } };
  });
  const noIdRes: any = await noId.client.callTool({ name: "send_text", arguments: { number: PHONE, text: "Oi" } });
  assert.equal(noIdRes.isError, true);
  assert.match(noIdRes.content[0].text, /HISTORY_UNAVAILABLE/);
});

test("empty recognized history may proceed", async () => {
  const { client } = await connect(supportConfig(), (call) => {
    if (call.url.includes("/message/find")) return { body: history([]) };
    return { body: { messageid: "OK1" } };
  });
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "Oi" } });
  assert.notEqual(res.isError, true);
});

test("corrupted state file blocks sends", async () => {
  const cfg = supportConfig();
  writeFileSync(cfg.supportLimits.statePath!, "{not-json");
  const { client, calls } = await connect(
    cfg,
    (call) => (call.url.includes("/message/find") ? { body: history([]) } : { body: { messageid: "X" } }),
    boundRuntime(cfg),
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: PHONE, text: "Oi" } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /STATE_UNAVAILABLE/);
  assert.equal(calls.filter((c) => c.url.includes("/send/")).length, 0);
});

test("restart reads the state file", async () => {
  const cfg = supportConfig();
  const first = boundRuntime(cfg);
  first.state.recordSentIds(["ABC123"]);
  first.state.recordSend(PHONE_KEY, "2026-12-30", 1);
  first.state.persist();
  const second = new SupportState(cfg.supportLimits.statePath);
  assert.equal(second.hasSentId("owner:ABC123"), true);
  assert.equal(second.chatCount(PHONE_KEY, "2026-12-30"), 1);
});

test("two processes sharing the state file do not lose counts", async () => {
  const cfg = supportConfig();
  const path = cfg.supportLimits.statePath!;
  const script = `
    import { updateSupportState } from ${JSON.stringify(new URL("../src/support.js", import.meta.url).href)};
    const path = process.argv[1];
    for (let i = 0; i < 15; i++) {
      await updateSupportState(path, (state) => {
        state.recordSend("chat", "2026-12-30", Date.now());
      });
    }
  `;
  const run = () =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, path], { stdio: "ignore" });
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`child ${code}`))));
    });
  await Promise.all([run(), run()]);
  const state = new SupportState(path);
  assert.equal(state.chatCount("chat", "2026-12-30"), 30);
});

test("group id without suffix and old group format are refused", async () => {
  const { client, calls } = await connect(supportConfig(), () => ({ body: history([]) }));
  for (const number of ["120363012345678901", "120363012345678901-1600000000"]) {
    const res: any = await client.callTool({ name: "send_text", arguments: { number, text: "Oi" } });
    assert.equal(res.isError, true, number);
    assert.match(res.content[0].text, /GROUP_FORBIDDEN/);
  }
  assert.equal(calls.filter((c) => c.url.includes("/send/")).length, 0);
});

test("Brazilian 9th digit shares the conversation cap", async () => {
  const now = 1_700_000_000_000;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
  assert.equal(chatKey("5511999999999"), chatKey("551199999999"));
  const cfg = supportConfig({
    supportLimits: { ...DEFAULT_SUPPORT_LIMITS, minSendIntervalMs: 0, sendJitterMs: 0, maxSendsPerChatPerDay: 1 },
  });
  const rt = boundRuntime(cfg, { now: () => now });
  rt.state.recordSend(chatKey("5511999999999"), day, now);
  rt.state.setConsecutive(chatKey("5511999999999"), 0);
  rt.state.persist();
  const { client } = await connect(
    cfg,
    (call) => (call.url.includes("/message/find") ? { body: history([customerMsg(now - 1000)]) } : { body: { messageid: "Z" } }),
    rt,
  );
  const res: any = await client.callTool({ name: "send_text", arguments: { number: "551199999999", text: "Oi" } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /CHAT_DAILY_LIMIT/);
});

test("@lid resolves to the phone key from history", async () => {
  const now = 1_700_000_000_000;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
  const cfg = supportConfig({
    supportLimits: { ...DEFAULT_SUPPORT_LIMITS, minSendIntervalMs: 0, sendJitterMs: 0, maxSendsPerChatPerDay: 1 },
  });
  const rt = boundRuntime(cfg, { now: () => now });
  rt.state.recordSend(PHONE_KEY, day, now);
  rt.state.setConsecutive(PHONE_KEY, 0);
  rt.state.persist();
  const { client } = await connect(
    cfg,
    (call) => {
      if (call.url.includes("/message/find")) {
        return {
          body: history([
            {
              ...customerMsg(now - 1000),
              chatid: "123456789012345@lid",
              sender_pn: `${PHONE}@s.whatsapp.net`,
            },
          ]),
        };
      }
      return { body: { messageid: "Z" } };
    },
    rt,
  );
  const res: any = await client.callTool({
    name: "send_text",
    arguments: { number: "123456789012345@lid", text: "Oi" },
  });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /CHAT_DAILY_LIMIT/);
});

test("support state persists sent ids to disk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zapzap-mcp-"));
  const path = join(dir, "state.json");
  const first = new SupportState(path);
  first.recordSentIds(["ABC123"]);
  first.recordSend(PHONE_KEY, "2026-12-30", 1);
  first.persist();
  const second = new SupportState(path);
  assert.equal(second.hasSentId("owner:ABC123"), true);
  assert.equal(second.chatCount(PHONE_KEY, "2026-12-30"), 1);
});

test("default runtime uses configured state path", () => {
  const cfg = supportConfig();
  const rt = defaultSupportRuntime(cfg);
  assert.equal(rt.state.filePath, cfg.supportLimits.statePath);
});

async function sendSigned(
  cfg: ReturnType<typeof supportConfig>,
  args: Record<string, unknown>,
  tool = "send_text",
) {
  const { client, calls } = await connect(cfg, (call) => {
    if (call.url.includes("/message/find")) return { body: history([]) };
    return { body: { messageid: "SIG1" } };
  });
  const res: any = await client.callTool({ name: tool, arguments: args });
  return { res, calls };
}

test("support signature prefixes text and rebuilds an existing prefix", async () => {
  const signature = "*Marcelo:*";
  const cases: Array<[string, string]> = [
    ["Oi", "*Marcelo:*\nOi"],
    ["*Marcelo:*\nOi", "*Marcelo:*\nOi"],
    ["*Marcelo:* Oi", "*Marcelo:*\nOi"],
    ["*Marcelo:*\n*Marcelo:* Oi", "*Marcelo:*\nOi"],
    ["  *Marcelo:*\nOi", "*Marcelo:*\nOi"],
  ];
  for (const [input, expected] of cases) {
    const cfg = supportConfig({ supportSignature: signature });
    const { res, calls } = await sendSigned(cfg, { number: PHONE, text: input });
    assert.notEqual(res.isError, true, input);
    const send = calls.find((c) => c.url.includes("/send/text"));
    assert.equal(send?.body.text, expected, input);
  }
});

test("support signature applies to image and video captions and skips audio", async () => {
  const cfg = supportConfig({ supportSignature: "*Marcelo:*" });
  const image = await sendSigned(
    cfg,
    { number: PHONE, type: "image", file_url: "https://cdn.example.test/a.png", caption: "print" },
    "send_media",
  );
  assert.notEqual(image.res.isError, true);
  assert.equal(image.calls.find((c) => c.url.includes("/send/media"))?.body.text, "*Marcelo:*\nprint");

  const video = await sendSigned(
    supportConfig({ supportSignature: "*Marcelo:*" }),
    { number: PHONE, type: "video", file_url: "https://cdn.example.test/a.mp4", caption: "*Marcelo:* clip" },
    "send_media",
  );
  assert.equal(video.calls.find((c) => c.url.includes("/send/media"))?.body.text, "*Marcelo:*\nclip");

  const audio = await sendSigned(
    supportConfig({ supportSignature: "*Marcelo:*" }),
    { number: PHONE, type: "ptt", file_url: "https://cdn.example.test/a.ogg" },
    "send_media",
  );
  assert.notEqual(audio.res.isError, true);
  assert.equal(audio.calls.find((c) => c.url.includes("/send/media"))?.body.text, undefined);
});

test("support signature refuses text or caption over the limit", async () => {
  const cfg = supportConfig({ supportSignature: "*Marcelo:*" });
  const text = await sendSigned(cfg, { number: PHONE, text: "x".repeat(4090) });
  assert.equal(text.res.isError, true);
  assert.match(text.res.content[0].text, /MESSAGE_TOO_LONG/);
  assert.equal(text.calls.filter((c) => c.url.includes("/send/")).length, 0);

  const caption = await sendSigned(
    supportConfig({ supportSignature: "*Marcelo:*" }),
    { number: PHONE, type: "image", file_url: "https://cdn.example.test/a.png", caption: "y".repeat(1020) },
    "send_media",
  );
  assert.equal(caption.res.isError, true);
  assert.match(caption.res.content[0].text, /MESSAGE_TOO_LONG/);
  assert.equal(caption.calls.filter((c) => c.url.includes("/send/")).length, 0);
});

test("signature is not applied outside support mode or without the env", async () => {
  const calls: Call[] = [];
  const plainCfg = { ...config, defaultInstanceId: INSTANCE, supportSignature: "*Marcelo:*" };
  const server = createServer(plainCfg, createHttp(plainCfg, routingFetch(() => ({ body: { messageid: "P" } }), calls)));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const plainRes: any = await client.callTool({
    name: "send_text",
    arguments: { number: PHONE, text: "Oi" },
  });
  assert.notEqual(plainRes.isError, true);
  assert.equal(calls.find((c) => c.url.includes("/send/text"))?.body.text, "Oi");

  const unsigned = await sendSigned(supportConfig(), { number: PHONE, text: "Oi" });
  assert.equal(unsigned.calls.find((c) => c.url.includes("/send/text"))?.body.text, "Oi");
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

