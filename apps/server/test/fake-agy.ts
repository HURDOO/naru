/**
 * A stand-in `agy` executable for managed Antigravity tests (AP-D094): `agy acp` speaks the ACP
 * subset Naru uses over stdio. Conversations are kept as JSON files in FAKE_AGY_STATE so a new
 * process can load (with replay) or resume them. A prompt containing `WRITE <name>` asks to edit
 * and writes the file only when allowed; `CALL NARU` calls the `naru` MCP server's tool through a
 * permission request; `SLOW` runs until cancelled; `CRASH` exits mid-turn. It records what it saw (never secrets) as JSON
 * lines in FAKE_AGY_LOG, including whether Naru's runner token or hook bootstrap reached it.
 */
export function fakeAgyScript(node: string): string {
  return `#!${node}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const readline = require("node:readline");
const log = (entry) => appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(entry) + "\\n");
const state = (id) => join(process.env.FAKE_AGY_STATE, id + ".json");
const args = process.argv.slice(2);
if (args[0] !== "acp") {
  process.stderr.write("fake agy: only acp\\n");
  process.exit(2);
}
log({
  event: "start",
  cwd: process.cwd(),
  runnerToken: process.env.NARU_RUNTIME_TOKEN !== undefined,
  runnerSocket: process.env.NARU_RUNTIME_SOCKET !== undefined,
  hookBootstrap: process.env.NARU_ANTIGRAVITY_HOOK_BOOTSTRAP !== undefined,
});
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const update = (sessionId, body) => send({ method: "session/update", params: { sessionId, update: body } });
let nextId = 1000;
const waiting = new Map();
const ask = (method, params) => new Promise((resolve) => {
  const id = nextId++;
  waiting.set(id, resolve);
  send({ id, method, params });
});
const sessions = new Map();
const naruServers = new Map();
let cancelled = null;
/** One call of a stdio MCP server's tool, as agy calls Naru's: initialize, then tools/call. */
function callTool(server, tool, args) {
  return new Promise((resolve) => {
    const { spawn } = require("node:child_process");
    const env = { ...process.env };
    for (const entry of server.env || []) env[entry.name] = entry.value;
    const child = spawn(server.command, server.args, { env, stdio: ["pipe", "pipe", "ignore"] });
    const write = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.id === 1) {
        write({ method: "notifications/initialized" });
        write({ id: 2, method: "tools/call", params: { name: tool, arguments: args } });
      } else if (message.id === 2) {
        const ok = message.error === undefined && message.result?.isError !== true;
        log({ event: "naru", tool, ok });
        child.kill();
        resolve(ok);
      }
    });
    child.on("exit", () => resolve(false));
    write({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-agy", version: "0" } } });
  });
}
const load = (id) => (existsSync(state(id)) ? JSON.parse(readFileSync(state(id), "utf8")) : null);
const save = (session) => writeFileSync(state(session.id), JSON.stringify(session));
async function handle(message) {
  const { id, method, params } = message;
  if (method === undefined) {
    const resolve = waiting.get(id);
    waiting.delete(id);
    resolve?.(message.result ?? { outcome: { outcome: "cancelled" } });
    return;
  }
  log({ event: "request", method });
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    return;
  }
  if (method === "session/new" || method === "session/load" || method === "session/resume") {
    const servers = Array.isArray(params.mcpServers) ? params.mcpServers : [];
    log({
      event: "session",
      method,
      cwd: params.cwd,
      mcp: servers.map((server) => server.name),
      mcpCapability: servers.some((server) =>
        (server.env || []).some((entry) => entry.name === "NARU_AGENT_CAPABILITY" && entry.value.length > 0)),
      instructions: typeof params._meta?.antigravity?.systemPrompt?.append === "string",
    });
    const naru = servers.find((server) => server.name === "naru");
    // As agy answers: its modes and models, starting in default mode on its own default model.
    const state = {
      modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }, { id: "plan" }] },
      models: { currentModelId: "fake-high", availableModels: [{ modelId: "fake-high", name: "Fake (High)" }, { modelId: "fake-medium", name: "Fake (Medium)" }] },
    };
    if (method === "session/new") {
      const session = { id: randomUUID(), turns: [] };
      sessions.set(session.id, session);
      if (naru !== undefined) naruServers.set(session.id, naru);
      save(session);
      send({ id, result: { sessionId: session.id, ...state } });
      return;
    }
    const session = load(params.sessionId);
    if (session === null || (method === "session/load" && process.env.FAKE_AGY_NO_LOAD === "1")) {
      send({ id, error: { code: -32002, message: "Resource not found" } });
      return;
    }
    sessions.set(session.id, session);
    if (naru !== undefined) naruServers.set(session.id, naru);
    if (method === "session/load") {
      for (const turn of session.turns) {
        update(session.id, { sessionUpdate: "user_message_chunk", content: { type: "text", text: turn.user } });
        update(session.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: turn.agent } });
      }
    }
    send({ id, result: method === "session/load" ? state : {} });
    return;
  }
  if (method === "session/set_mode") {
    log({ event: "set_mode", modeId: params.modeId });
    send({ id, result: {} });
    return;
  }
  if (method === "session/set_model") {
    log({ event: "set_model", modelId: params.modelId });
    send({ id, result: {} });
    return;
  }
  if (method === "session/prompt") {
    const session = sessions.get(params.sessionId);
    const text = params.prompt.map((block) => block.text || "").join("");
    if (text.includes("CRASH")) process.exit(3);
    if (text.includes("SLOW")) {
      update(session.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "1" } });
      await new Promise((resolve) => { cancelled = resolve; });
      cancelled = null;
      send({ id, result: { stopReason: "cancelled" } });
      return;
    }
    if (text.includes("CALL NARU")) {
      const call = { toolCallId: "call-naru", name: "call_mcp_tool", kind: "execute", title: "MCP Tool say",
        rawInput: { ServerName: "naru", ToolName: "say", Arguments: { text: "hi" } }, status: "pending" };
      update(session.id, { sessionUpdate: "tool_call", ...call });
      const answer = await ask("session/request_permission", { sessionId: session.id, toolCall: call,
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      log({ event: "permission", tool: "naru", outcome: answer.outcome.optionId || answer.outcome.outcome });
      update(session.id, { sessionUpdate: "tool_call_update", toolCallId: "call-naru", status: "completed" });
    }
    const write = /WRITE (\\S+)/.exec(text);
    if (write !== null) {
      const path = join(process.cwd(), write[1]);
      const call = { toolCallId: "call-write", name: "write_file", kind: "edit", title: "File " + write[1],
        locations: [{ path }], args: { Path: path }, status: "pending" };
      update(session.id, { sessionUpdate: "tool_call", ...call });
      const answer = await ask("session/request_permission", { sessionId: session.id, toolCall: call,
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      const allowed = answer.outcome.outcome === "selected" && answer.outcome.optionId !== "deny";
      log({ event: "permission", tool: "write", outcome: answer.outcome.optionId || answer.outcome.outcome });
      if (allowed) writeFileSync(path, "written");
      update(session.id, { sessionUpdate: "tool_call_update", toolCallId: "call-write", status: allowed ? "completed" : "failed",
        content: allowed ? [{ type: "diff", path, oldText: null, newText: "written" }] : [] });
    }
    // Woken by Naru with a server to answer through: answer the person in the room (AP-D088).
    const naru = naruServers.get(session.id);
    if (naru !== undefined && text.startsWith("[Naru]")) {
      const call = { toolCallId: "call-say", name: "call_mcp_tool", kind: "execute", title: "MCP Tool say",
        rawInput: { ServerName: "naru", ToolName: "say", Arguments: {} }, status: "pending" };
      update(session.id, { sessionUpdate: "tool_call", ...call });
      const answer = await ask("session/request_permission", { sessionId: session.id, toolCall: call,
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      log({ event: "permission", tool: "naru", outcome: answer.outcome.optionId || answer.outcome.outcome });
      if (answer.outcome.optionId === "allow") {
        await callTool(naru, "say", { to: ["person"], text: "fake agy here" + (write === null ? "" : ", wrote " + write[1]) });
      }
      update(session.id, { sessionUpdate: "tool_call_update", toolCallId: "call-say", status: "completed" });
    }
    const reply = "ok: " + text.slice(0, 40);
    update(session.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } });
    session.turns.push({ user: text, agent: reply });
    save(session);
    send({ id, result: { stopReason: "end_turn" } });
    return;
  }
  if (method === "session/close") {
    send({ id, result: {} });
    return;
  }
  send({ id, error: { code: -32601, message: "Method not found" } });
}
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.method === "session/cancel") {
    log({ event: "cancel" });
    cancelled?.();
    return;
  }
  void handle(message);
});
lines.on("close", () => process.exit(0));
`;
}
