import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentRuntimeEvent } from "./agent-runtime/adapter.js";
import { AntigravityRunner } from "./agent-runtime/antigravity/runner.js";
import { spawnAcpServer, type AcpTransport } from "./agent-runtime/antigravity/acp-client.js";
import {
  NARU_RUNTIME_SOCKET_ENV,
  NARU_RUNTIME_TOKEN_ENV,
  type AntigravityRunnerPlan,
  type NaruMessage,
} from "./agent-runtime/channel-protocol.js";
import { historyMessage } from "./agent-runtime/history-page.js";
import { RunnerChannelClient } from "./agent-runtime/runner-channel.js";
import { ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS } from "./antigravity-hook.js";

/**
 * Host-owned process for one Naru-managed Antigravity agent (AP-D094), as `claude-agent-runner`
 * is for Claude: its terminal is an observation console (lifecycle lines only, never conversation
 * text); the conversation runs over `agy acp`'s pipes and Naru's private channel. It survives Naru
 * restarts and reconnects.
 */
const socketPath = process.env[NARU_RUNTIME_SOCKET_ENV];
const token = process.env[NARU_RUNTIME_TOKEN_ENV];
if (socketPath === undefined || token === undefined) {
  process.stderr.write("NARU_RUNTIME_UNAVAILABLE\n");
  process.exit(1);
}
// The token authenticates this process only; nothing it starts inherits it. The Pane's hook
// bootstrap is the person's Antigravity Pane integration, not this agent's: agy never sees it, so
// the global Naru plugin's hook stays inert in the agent's agy.
delete process.env[NARU_RUNTIME_TOKEN_ENV];
delete process.env[NARU_RUNTIME_SOCKET_ENV];
for (const key of Object.values(ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS)) delete process.env[key];

let runner: AntigravityRunner | null = null;
let starting = false;
const pendingApprovals = new Set<string>();

const console_ = (line: string): void => {
  process.stdout.write(`[naru ${new Date().toISOString().slice(11, 19)}] ${line}\n`);
};

const channel = new RunnerChannelClient({
  socketPath,
  token,
  state: () => ({
    started: runner !== null,
    runtimeSessionRef: runner?.runtimeSessionRef ?? null,
    busy: runner?.busy ?? false,
    pendingApprovals: [...pendingApprovals],
  }),
  onMessage: (message) => void handle(message),
});

async function handle(message: NaruMessage): Promise<void> {
  switch (message.type) {
    case "plan":
      if (!("runtime" in message.plan) || message.plan.runtime !== "antigravity") {
        console_("plan for another runtime");
        await shutdown(1);
        return;
      }
      if (runner === null && !starting) await start(message.plan);
      return;
    case "send":
      try {
        runner?.sendTurn(message.text);
      } catch {
        channel.send({ type: "error", requestId: null, code: "RUNNER_STOPPED" });
      }
      return;
    case "interrupt":
      await runner?.interrupt();
      return;
    case "approval":
      runner?.respondApproval(message.requestId, message.decision);
      return;
    case "history":
      try {
        const page = await (runner?.readHistory(message.cursor) ??
          Promise.resolve({ items: [], nextCursor: null }));
        channel.send(historyMessage(message.requestId, page.items, page.nextCursor));
      } catch {
        channel.send({ type: "error", requestId: message.requestId, code: "HISTORY_FAILED" });
      }
      return;
    case "stop":
    case "rejected":
      console_(message.type === "stop" ? "stop requested by Naru" : "launch rejected by Naru");
      await shutdown(message.type === "stop" ? 0 : 1);
      return;
    case "ack":
    case "writer":
      // Naru gates the writers itself (stop-resume); the runner has no TUI to fence.
      return;
  }
}

/** `agy acp` in the agent's work place, as the person's own agy (their login). */
function connect(plan: AntigravityRunnerPlan): AcpTransport {
  return spawnAcpServer(plan.executable, ["acp"], { cwd: plan.cwd, env: process.env });
}

/**
 * The model the person set for their own agy (`model` in its settings, a model's name). ACP does
 * not apply it by itself (AP-D094). Anything unreadable leaves agy's default.
 */
function personModel(): string | null {
  const home = process.env.HOME;
  if (home === undefined) return null;
  try {
    const settings = JSON.parse(
      readFileSync(join(home, ".gemini", "antigravity-cli", "settings.json"), "utf8"),
    ) as { model?: unknown };
    return typeof settings.model === "string" && settings.model.length <= 200
      ? settings.model
      : null;
  } catch {
    return null;
  }
}

async function start(plan: AntigravityRunnerPlan): Promise<void> {
  starting = true;
  try {
    const next = new AntigravityRunner({
      connect: () => connect(plan),
      plan,
      personModel: personModel(),
    });
    runner = next;
    next.onEvent((event) => {
      observe(event);
      channel.emit(event);
      if (event.type === "exited") void shutdown(event.reason === "stopped" ? 0 : 1);
    });
    await next.start();
    console_(
      `Antigravity agent ready${plan.resumeRef === null ? "" : " (resumed)"} · mode ${plan.mode ?? "agy default"} · observation console (no conversation text)`,
    );
  } catch {
    console_("NARU_ANTIGRAVITY_ACP_UNAVAILABLE");
    channel.emit({ type: "exited", reason: "crashed" });
    await shutdown(1);
  } finally {
    starting = false;
  }
}

function observe(event: AgentRuntimeEvent): void {
  switch (event.type) {
    case "conversation-ready":
      console_("conversation ready");
      return;
    case "turn-started":
      console_("turn started");
      return;
    case "turn-ended":
      console_(`turn ${event.outcome}`);
      return;
    case "approval-requested":
      pendingApprovals.add(event.requestId);
      console_(`waiting for approval in Naru (${event.kind})`);
      return;
    case "approval-resolved":
      pendingApprovals.delete(event.requestId);
      console_("approval resolved");
      return;
    case "exited":
      console_(`runner ${event.reason}`);
      return;
    default:
      return;
  }
}

let exiting = false;
async function shutdown(code: number): Promise<void> {
  if (exiting) return;
  exiting = true;
  await runner?.stop();
  await channel.drain(3_000);
  channel.stop();
  process.exit(code);
}

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGHUP", () => void shutdown(0));
// Ctrl+C typed by an observer-turned-controller must not kill the agent silently.
process.on("SIGINT", () => console_("interrupt the turn from Naru; Ctrl+C is ignored here"));
channel.start();
