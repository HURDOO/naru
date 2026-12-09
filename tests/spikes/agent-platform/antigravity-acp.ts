/**
 * Real-model check of what Naru needs from the Antigravity CLI's ACP server (`agy acp`) to run it
 * as a room worker: a session in a given cwd with an HTTP MCP server and a bearer header, an
 * appended system prompt, tool calls reaching that MCP server, permission requests for writes,
 * cancel, and resuming the same conversation from a fresh process. Requires
 * NARU_SPIKE_REAL_MODEL=1 and NARU_SPIKE_AGY. Raw ACP traffic stays in the owner-only experiments
 * directory; stdout prints kinds, counts and booleans only.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(here, "../../..");

if (process.env.NARU_SPIKE_REAL_MODEL !== "1" || !process.env.NARU_SPIKE_AGY) {
  throw new Error("Set NARU_SPIKE_REAL_MODEL=1 and NARU_SPIKE_AGY to run this spike.");
}
const agy = process.env.NARU_SPIKE_AGY;
const runDirectory = resolve(
  process.env.NARU_SPIKE_LOG_DIR ??
    resolve(repositoryRoot, "../../experiments/naru-agent-spikes/antigravity-acp"),
  "runs",
  `acp-${new Date().toISOString().replace(/[:.]/g, "-")}`,
);
const workspace = resolve(runDirectory, "workspace");
mkdirSync(workspace, { recursive: true, mode: 0o700 });
const trafficLog = resolve(runDirectory, "acp-traffic.ndjson");

// ---- A minimal streamable-HTTP MCP server that requires a bearer header. ----
const bearer = randomBytes(18).toString("hex");
interface RpcMessage {
  id?: number | string;
  method?: string;
  params?: {
    update?: { sessionUpdate: string; [key: string]: unknown };
    options?: { optionId: string; kind: string }[];
    toolCall?: { kind?: unknown };
    protocolVersion?: unknown;
    name?: unknown;
    arguments?: unknown;
  };
  result?: Record<string, unknown>;
  error?: unknown;
}
const toolCalls: { name: string; authorized: boolean; args: unknown }[] = [];
let unauthorizedRequests = 0;
const mcp = createServer((request: IncomingMessage, response: ServerResponse) => {
  const authorized = request.headers.authorization === `Bearer ${bearer}`;
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    if (!authorized) {
      unauthorizedRequests += 1;
      response.writeHead(401).end();
      return;
    }
    const message = JSON.parse(body) as RpcMessage;
    const reply = (result: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    };
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    if (message.method === "initialize") {
      reply({
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "naru-spike", version: "0.0.0" },
      });
    } else if (message.method === "tools/list") {
      reply({
        tools: [
          {
            name: "post_to_room",
            description: "Post a short line to the room the person is watching.",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
            },
          },
        ],
      });
    } else if (message.method === "tools/call") {
      toolCalls.push({
        name: typeof message.params?.name === "string" ? message.params.name : "",
        authorized,
        args: message.params?.arguments,
      });
      reply({ content: [{ type: "text", text: "posted" }] });
    } else {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "not found" },
        }),
      );
    }
  });
});
await new Promise<void>((done) => mcp.listen(0, "127.0.0.1", done));
const mcpUrl = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`;

// ---- An ACP client over one `agy acp` process. ----
type Update = { sessionUpdate: string; [key: string]: unknown };
/** What this spike reads of ACP results; everything else stays unknown. */
interface AcpResult {
  sessionId?: string;
  stopReason?: string;
  modes?: { currentModeId?: string; availableModes?: { id: string }[] };
  models?: { availableModels?: unknown[] };
  configOptions?: { id: string }[];
  [key: string]: unknown;
}
class Acp {
  readonly child: ChildProcessWithoutNullStreams;
  readonly updates: Update[] = [];
  readonly permissions: { toolKind: unknown; options: string[]; answered: string }[] = [];
  readonly otherRequests: string[] = [];
  stderrBytes = 0;
  answerPermission: "allow" | "reject" = "allow";
  #next = 1;
  #pending = new Map<
    number | string,
    { resolve: (value: AcpResult) => void; reject: (error: Error) => void }
  >();
  #buffer = "";

  constructor(label: string) {
    this.child = spawn(agy, ["acp", "--disable-telemetry"], {
      cwd: workspace,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stderr.on("data", (chunk: Buffer) => (this.stderrBytes += chunk.length));
    this.child.stdout.on("data", (chunk: Buffer) => {
      this.#buffer += chunk.toString();
      let index;
      while ((index = this.#buffer.indexOf("\n")) >= 0) {
        const line = this.#buffer.slice(0, index).trim();
        this.#buffer = this.#buffer.slice(index + 1);
        if (line) this.#receive(label, line);
      }
    });
  }

  #receive(label: string, line: string): void {
    appendFileSync(trafficLog, `${JSON.stringify({ label, direction: "in", line })}\n`, {
      mode: 0o600,
    });
    const message = JSON.parse(line) as RpcMessage;
    if (message.method === "session/update") {
      if (message.params?.update !== undefined) this.updates.push(message.params.update);
      return;
    }
    if (message.method === "session/request_permission") {
      const options = message.params?.options ?? [];
      const wanted = this.answerPermission === "allow" ? "allow_once" : "reject_once";
      const chosen = options.find((option) => option.kind === wanted) ?? options[0];
      this.permissions.push({
        toolKind: message.params?.toolCall?.kind,
        options: options.map((option) => option.kind),
        answered: chosen?.kind ?? "none",
      });
      this.#send({
        jsonrpc: "2.0",
        id: message.id,
        result: { outcome: { outcome: "selected", optionId: chosen?.optionId } },
      });
      return;
    }
    if (message.method !== undefined && message.id !== undefined) {
      this.otherRequests.push(message.method);
      this.#send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "not supported" },
      });
      return;
    }
    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error !== undefined) {
        const reason = (message.error as { message?: unknown }).message;
        pending?.reject(new Error(typeof reason === "string" ? reason : "ACP error"));
      } else pending?.resolve(message.result ?? {});
    }
  }

  #send(message: unknown): void {
    const line = JSON.stringify(message);
    appendFileSync(trafficLog, `${JSON.stringify({ direction: "out", line })}\n`, { mode: 0o600 });
    this.child.stdin.write(`${line}\n`);
  }

  request(method: string, params: unknown): Promise<AcpResult> {
    const id = this.#next++;
    return new Promise<AcpResult>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.#send({ jsonrpc: "2.0", method, params });
  }

  text(from: number): string {
    return this.updates
      .slice(from)
      .filter((update) => update.sessionUpdate === "agent_message_chunk")
      .map((update) => (update.content as { text?: string } | undefined)?.text ?? "")
      .join("");
  }

  kinds(from: number): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const update of this.updates.slice(from)) {
      counts[update.sessionUpdate] = (counts[update.sessionUpdate] ?? 0) + 1;
    }
    return counts;
  }

  close(): void {
    this.child.stdin.end();
    this.child.kill();
  }
}

const results: Record<string, unknown> = {};
const mcpServers = [
  {
    type: "http",
    name: "naru",
    url: mcpUrl,
    headers: [{ name: "Authorization", value: `Bearer ${bearer}` }],
  },
];
const clientInit = {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "naru-spike", version: "0.0.0" },
};
const timed = async <T>(label: string, work: Promise<T>, ms = 240_000): Promise<T> =>
  Promise.race([
    work,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
  ]);

const first = new Acp("first");
try {
  await timed("initialize", first.request("initialize", clientInit), 30_000);
  const session = await timed(
    "session/new",
    first.request("session/new", {
      cwd: workspace,
      mcpServers,
      _meta: {
        antigravity: {
          systemPrompt: {
            append:
              "You are a worker in a Naru room. Your name in this room is neon. Use the naru tools to talk to the room.",
          },
        },
      },
    }),
    60_000,
  );
  const sessionId = session.sessionId ?? "";
  results.newSessionKeys = Object.keys(session);
  results.modes = session.modes?.availableModes?.map((mode) => mode.id) ?? null;
  results.currentMode = session.modes?.currentModeId ?? null;
  results.models = session.models?.availableModels?.length ?? null;
  results.configOptions = Array.isArray(session.configOptions)
    ? session.configOptions.map((option) => option.id)
    : null;

  // 1. A Naru tool call through the HTTP MCP server, and the appended system prompt.
  let mark = first.updates.length;
  let started = Date.now();
  const turn1 = await timed(
    "prompt 1",
    first.request("session/prompt", {
      sessionId,
      prompt: [
        {
          type: "text",
          text: "Use the naru tool post_to_room once with the text 'hello from the spike'. Then answer with one line: your name in this room, nothing else.",
        },
      ],
    }),
  );
  results.turn1 = {
    stopReason: turn1.stopReason,
    seconds: Math.round((Date.now() - started) / 1000),
    updateKinds: first.kinds(mark),
    toolCallsAtMcp: toolCalls.length,
    toolCallsAuthorized: toolCalls.every((call) => call.authorized),
    unauthorizedRequests,
    saidNeon: /neon/i.test(first.text(mark)),
    permissionsAsked: first.permissions.length,
  };

  // 2. A write asks for permission; the answer is "allow once".
  mark = first.updates.length;
  const permissionsBefore = first.permissions.length;
  started = Date.now();
  const turn2 = await timed(
    "prompt 2",
    first.request("session/prompt", {
      sessionId,
      prompt: [
        {
          type: "text",
          text: "Create a file named note.txt in the current directory containing exactly the text: spike. Then answer with the word written.",
        },
      ],
    }),
  );
  results.turn2 = {
    stopReason: turn2.stopReason,
    seconds: Math.round((Date.now() - started) / 1000),
    updateKinds: first.kinds(mark),
    permissions: first.permissions.slice(permissionsBefore),
    fileWritten:
      existsSync(resolve(workspace, "note.txt")) &&
      readFileSync(resolve(workspace, "note.txt"), "utf8").trim() === "spike",
  };

  // 3. Cancel a long turn after its first output.
  mark = first.updates.length;
  started = Date.now();
  const long = first.request("session/prompt", {
    sessionId,
    prompt: [
      {
        type: "text",
        text: "Write the numbers from 1 to 400, one per line, with no other text.",
      },
    ],
  });
  await timed(
    "first chunk",
    new Promise<void>((done) => {
      const poll = setInterval(() => {
        if (first.updates.length > mark) {
          clearInterval(poll);
          done();
        }
      }, 100);
    }),
    120_000,
  );
  first.notify("session/cancel", { sessionId });
  const cancelled = await timed("cancelled prompt", long, 60_000);
  results.cancel = {
    stopReason: cancelled.stopReason,
    seconds: Math.round((Date.now() - started) / 1000),
  };
  results.firstProcess = {
    stderrBytes: first.stderrBytes,
    otherRequests: first.otherRequests,
  };
  first.close();

  // 4. A fresh process resumes the same conversation.
  const second = new Acp("second");
  try {
    await timed("initialize 2", second.request("initialize", clientInit), 30_000);
    let resumedWith = "session/resume";
    try {
      await timed(
        "session/resume",
        second.request("session/resume", { sessionId, cwd: workspace, mcpServers }),
        60_000,
      );
    } catch (error) {
      resumedWith = `session/load (resume failed: ${(error as { message?: string }).message ?? "error"})`;
      await timed(
        "session/load",
        second.request("session/load", { sessionId, cwd: workspace, mcpServers }),
        60_000,
      );
    }
    const replayed = second.updates.length;
    mark = second.updates.length;
    const turn4 = await timed(
      "prompt 4",
      second.request("session/prompt", {
        sessionId,
        prompt: [
          {
            type: "text",
            text: "What was the name of the file you created earlier in this conversation? Answer with the file name only.",
          },
        ],
      }),
    );
    results.resume = {
      method: resumedWith,
      replayedUpdates: replayed,
      stopReason: turn4.stopReason,
      remembered: /note\.txt/.test(second.text(mark)),
    };
    try {
      await timed("session/close", second.request("session/close", { sessionId }), 30_000);
      results.closed = true;
    } catch (error) {
      results.closed = `failed: ${(error as { message?: string }).message ?? "error"}`;
    }
  } finally {
    second.close();
  }

  // 5. A third process loads the conversation (history replay) and changes mode and model.
  const third = new Acp("third");
  try {
    await timed("initialize 3", third.request("initialize", clientInit), 30_000);
    const loaded = await timed(
      "session/load",
      third.request("session/load", { sessionId, cwd: workspace, mcpServers }),
      60_000,
    );
    // Replayed updates may trail the response by a moment.
    await new Promise((done) => setTimeout(done, 1_000));
    results.load = {
      responseKeys: Object.keys(loaded ?? {}),
      replayedKinds: third.kinds(0),
      replayedUserText: /note\.txt/.test(
        third.updates
          .filter((update) => update.sessionUpdate === "user_message_chunk")
          .map((update) => (update.content as { text?: string } | undefined)?.text ?? "")
          .join(""),
      ),
    };
    const attempt = async (method: string, params: unknown) => {
      try {
        await timed(method, third.request(method, params), 30_000);
        return "ok";
      } catch (error) {
        return `failed: ${(error as { message?: string }).message ?? "error"}`;
      }
    };
    results.setMode = await attempt("session/set_mode", { sessionId, modeId: "accept-edits" });
    results.setConfigModel = await attempt("session/set_config_option", {
      sessionId,
      configId: "model",
      value: "gemini-4-neon-medium",
    });
    results.setModel = await attempt("session/set_model", {
      sessionId,
      modelId: "gemini-4-neon-medium",
    });
    results.list = await attempt("session/list", { cwd: workspace });
  } finally {
    third.close();
  }

  // 6. A stdio MCP server with env (Naru's own bridge, `agent-mcp-cli`, is stdio).
  const stdioLog = resolve(runDirectory, "stdio-mcp-calls.ndjson");
  const fourth = new Acp("fourth");
  try {
    await timed("initialize 4", fourth.request("initialize", clientInit), 30_000);
    const stdioSession = await timed(
      "session/new stdio",
      fourth.request("session/new", {
        cwd: workspace,
        mcpServers: [
          {
            name: "naru",
            command: process.execPath,
            args: [resolve(here, "antigravity-acp-stdio-mcp.mjs")],
            env: [
              { name: "SPIKE_MCP_LOG", value: stdioLog },
              { name: "SPIKE_MCP_KEY", value: randomBytes(8).toString("hex") },
            ],
          },
        ],
      }),
      60_000,
    );
    const turn6 = await timed(
      "prompt 6",
      fourth.request("session/prompt", {
        sessionId: stdioSession.sessionId,
        prompt: [
          {
            type: "text",
            text: "Use the naru tool post_to_room once with the text 'stdio check'. Then answer with the word sent.",
          },
        ],
      }),
    );
    const calls = existsSync(stdioLog)
      ? readFileSync(stdioLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { tool: string; keyArrived: boolean })
      : [];
    results.stdioMcp = {
      stopReason: turn6.stopReason,
      calls: calls.length,
      envArrived: calls.length > 0 && calls.every((call) => call.keyArrived),
      permissionsAsked: fourth.permissions.length,
    };
  } finally {
    fourth.close();
  }
} catch (error) {
  results.error = (error as Error).message ?? String(error);
} finally {
  first.close();
  mcp.close();
}

console.log(JSON.stringify(results, null, 2));
console.log(`raw traffic kept in the owner-only run directory (${runDirectory.length} chars path)`);
process.exit(0);
