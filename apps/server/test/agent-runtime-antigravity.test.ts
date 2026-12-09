import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentRuntimeEvent } from "../src/agent-runtime/adapter.js";
import { spawnAcpServer } from "../src/agent-runtime/antigravity/acp-client.js";
import {
  AntigravityRunner,
  approvalSummary,
  mcpServerOf,
  toolActivity,
} from "../src/agent-runtime/antigravity/runner.js";
import type { AntigravityRunnerPlan } from "../src/agent-runtime/channel-protocol.js";
import { AntigravityRunnerPlanSchema } from "../src/agent-runtime/channel-protocol.js";
import { fakeAgyScript } from "./fake-agy.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(check: () => boolean, label: string, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out: ${label}`);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "naru-agy-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, "work");
  const stateDir = join(root, "state");
  mkdirSync(work);
  mkdirSync(stateDir);
  const executable = join(root, "agy");
  writeFileSync(executable, fakeAgyScript(process.execPath));
  chmodSync(executable, 0o755);
  const logFile = join(root, "agy.log");
  const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    FAKE_AGY_LOG: logFile,
    FAKE_AGY_STATE: stateDir,
    ...extra,
  });
  const plan = (resumeRef: string | null): AntigravityRunnerPlan =>
    AntigravityRunnerPlanSchema.parse({
      runtime: "antigravity",
      executable,
      cwd: work,
      resumeRef,
      mode: "auto",
      mcpServers: [
        {
          name: "naru",
          command: process.execPath,
          args: ["/fixture/agent-mcp-cli.js"],
          env: [
            { name: "NARU_AGENT_SOCKET", value: "/fixture/agent.sock" },
            { name: "NARU_AGENT_CAPABILITY", value: "capability-fixture" },
          ],
        },
      ],
      instructions: "You are a worker in a Naru room.",
    });
  const start = async (resumeRef: string | null, extra: Record<string, string> = {}) => {
    const events: AgentRuntimeEvent[] = [];
    const runner = new AntigravityRunner({
      connect: () => spawnAcpServer(executable, ["acp"], { cwd: work, env: env(extra) }),
      plan: plan(resumeRef),
      personModel: "Fake (Medium)",
      openTimeoutMs: 5_000,
    });
    runner.onEvent((event) => events.push(event));
    cleanups.push(() => runner.stop());
    await runner.start();
    return { runner, events };
  };
  const logged = () =>
    existsSync(logFile)
      ? readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];
  return { work, start, logged };
}

const ended = (events: readonly AgentRuntimeEvent[]) =>
  events.filter((event) => event.type === "turn-ended");

describe("Antigravity runner over ACP (AP-D094)", () => {
  it("opens a conversation with Naru's tools and guidance and runs a turn", async () => {
    const { start, logged } = fixture();
    const { runner, events } = await start(null);
    const ready = events.find((event) => event.type === "conversation-ready");
    expect(ready).toMatchObject({ runtimeSessionRef: runner.runtimeSessionRef });
    expect(logged().find((entry) => entry.event === "session")).toMatchObject({
      method: "session/new",
      mcp: ["naru"],
      mcpCapability: true,
      instructions: true,
    });
    // The person's choices: auto mode, and the model of their own agy settings.
    expect(
      logged().filter((entry) => entry.event === "set_mode" || entry.event === "set_model"),
    ).toEqual([
      { event: "set_mode", modeId: "auto" },
      { event: "set_model", modelId: "fake-medium" },
    ]);

    runner.sendTurn("hello there");
    expect(runner.busy).toBe(true);
    await until(() => ended(events).length === 1, "turn ended");
    expect(ended(events)[0]).toMatchObject({ outcome: "completed" });
    expect(runner.busy).toBe(false);

    const page = await runner.readHistory("latest");
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      items: [
        { type: "userMessage", content: [{ type: "text", text: "hello there" }] },
        { type: "agentMessage", text: "ok: hello there" },
      ],
    });
  });

  it("allows Naru's own tools itself and asks the person for the rest", async () => {
    const { start, logged, work } = fixture();
    const { runner, events } = await start(null);

    runner.sendTurn("CALL NARU then WRITE note.txt");
    await until(() => events.some((event) => event.type === "approval-requested"), "asked");
    const asked = events.find((event) => event.type === "approval-requested");
    expect(asked).toMatchObject({ kind: "file", sessionAllow: true });
    expect(asked?.type === "approval-requested" && asked.summary).toContain("note.txt");
    expect(logged().filter((entry) => entry.event === "permission")).toEqual([
      { event: "permission", tool: "naru", outcome: "allow" },
    ]);
    expect(events.filter((event) => event.type === "tool-activity")[0]).toMatchObject({
      tool: "naru say",
    });

    const requestId = asked?.type === "approval-requested" ? asked.requestId : "";
    expect(runner.respondApproval(requestId, "approve")).toBe(true);
    await until(() => ended(events).length === 1, "turn ended");
    expect(existsSync(join(work, "note.txt"))).toBe(true);
    expect(events.some((event) => event.type === "approval-resolved")).toBe(true);
    const [turn] = (await runner.readHistory("latest")).items as {
      items: Record<string, unknown>[];
    }[];
    expect(turn!.items.map((item) => item.type)).toEqual([
      "userMessage",
      "mcpToolCall",
      "fileChange",
      "agentMessage",
    ]);
    expect(turn!.items[2]).toMatchObject({ status: "completed" });
  });

  it("writes nothing when the person declines", async () => {
    const { start, work, logged } = fixture();
    const { runner, events } = await start(null);
    runner.sendTurn("WRITE no.txt");
    await until(() => events.some((event) => event.type === "approval-requested"), "asked");
    const asked = events.find((event) => event.type === "approval-requested")!;
    runner.respondApproval(asked.type === "approval-requested" ? asked.requestId : "", "deny");
    await until(() => ended(events).length === 1, "turn ended");
    expect(existsSync(join(work, "no.txt"))).toBe(false);
    expect(logged().filter((entry) => entry.event === "permission")).toEqual([
      { event: "permission", tool: "write", outcome: "deny" },
    ]);
  });

  it("interrupts a running turn and cancels its open approvals", async () => {
    const { start, logged } = fixture();
    const { runner, events } = await start(null);
    runner.sendTurn("SLOW count");
    await until(() => logged().some((entry) => entry.method === "session/prompt"), "prompted");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await runner.interrupt();
    await until(() => ended(events).length === 1, "turn ended");
    expect(ended(events)[0]).toMatchObject({ outcome: "interrupted" });
    expect(logged().some((entry) => entry.event === "cancel")).toBe(true);

    // The next turn after an interrupt completes as usual.
    runner.sendTurn("again");
    await until(() => ended(events).length === 2, "second turn");
    expect(ended(events)[1]).toMatchObject({ outcome: "completed" });
  });

  it("reopens the same conversation in a new process with its history", async () => {
    const { start } = fixture();
    const first = await start(null);
    first.runner.sendTurn("remember the word maple");
    await until(() => ended(first.events).length === 1, "first turn");
    const ref = first.runner.runtimeSessionRef!;
    await first.runner.stop();
    expect(first.events.at(-1)).toEqual({ type: "exited", reason: "stopped" });

    const second = await start(ref);
    expect(second.events[0]).toEqual({ type: "conversation-ready", runtimeSessionRef: ref });
    const replayed = (await second.runner.readHistory("latest")).items as {
      items: Record<string, unknown>[];
    }[];
    expect(replayed).toHaveLength(1);
    expect(replayed[0]!.items[0]).toMatchObject({
      type: "userMessage",
      content: [{ type: "text", text: "remember the word maple" }],
    });
    second.runner.sendTurn("and now");
    await until(() => ended(second.events).length === 1, "resumed turn");
    expect((await second.runner.readHistory("latest")).items).toHaveLength(2);
  });

  it("resumes without a replay when load fails, and starts anew when nothing is left", async () => {
    const { start, logged } = fixture();
    const first = await start(null);
    const ref = first.runner.runtimeSessionRef!;
    await first.runner.stop();

    const resumed = await start(ref, { FAKE_AGY_NO_LOAD: "1" });
    expect(resumed.runner.runtimeSessionRef).toBe(ref);
    expect(
      logged()
        .filter((entry) => entry.event === "session")
        .map((entry) => entry.method),
    ).toEqual(["session/new", "session/load", "session/resume"]);
    await resumed.runner.stop();

    const lost = await start("00000000-0000-4000-8000-000000000000");
    expect(lost.runner.runtimeSessionRef).not.toBe("00000000-0000-4000-8000-000000000000");
    expect(lost.events[0]).toEqual({
      type: "conversation-ready",
      runtimeSessionRef: lost.runner.runtimeSessionRef,
    });
  });

  it("reports a crash and ends the turn it never finished", async () => {
    const { start } = fixture();
    const { runner, events } = await start(null);
    runner.sendTurn("CRASH now");
    await until(() => events.some((event) => event.type === "exited"), "exited");
    expect(ended(events)).toEqual([{ type: "turn-ended", turnId: null, outcome: "interrupted" }]);
    expect(events.at(-1)).toEqual({ type: "exited", reason: "crashed" });
    expect(runner.busy).toBe(false);
    expect(() => runner.sendTurn("after")).toThrow(/stopped/);
  });

  it("gives agy neither Naru's runner token nor the Pane's hook bootstrap", async () => {
    const { start, logged } = fixture();
    // The runner entry strips these from its own environment; the runner passes on only that.
    await start(null);
    expect(logged().find((entry) => entry.event === "start")).toMatchObject({
      runnerToken: false,
      runnerSocket: false,
      hookBootstrap: false,
    });
  });

  it("names tool activity and approvals from ACP tool calls", () => {
    expect(
      toolActivity({
        name: "call_mcp_tool",
        kind: "execute",
        rawInput: { ServerName: "naru", ToolName: "say", Arguments: {} },
      }),
    ).toEqual({ tool: "naru say", target: null });
    expect(
      toolActivity({ name: "run_command", kind: "execute", args: { CommandLine: "pnpm   test" } }),
    ).toEqual({ tool: "run_command", target: "pnpm test" });
    expect(
      approvalSummary({ title: "File a.txt", kind: "edit", locations: [{ path: "/w/a.txt" }] }),
    ).toBe("File a.txt: /w/a.txt");
    expect(mcpServerOf({ args: { ServerName: "other" } })).toBe("other");
    expect(mcpServerOf({ name: "read_file" })).toBeNull();
  });
});
