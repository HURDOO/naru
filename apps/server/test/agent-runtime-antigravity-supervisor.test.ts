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
import type { Actor } from "@naru/contracts/naru-agent/v1";
import { AgentPlatformCore } from "../src/agent-platform/core.js";
import type { AntigravityRunnerPlan } from "../src/agent-runtime/channel-protocol.js";
import { ChildProcessRunnerLauncher } from "../src/agent-runtime/child-process-launcher.js";
import {
  RuntimeChannelServer,
  runtimeChannelSocketPath,
} from "../src/agent-runtime/runtime-channel-server.js";
import { ManagedAgentSupervisor } from "../src/agent-runtime/supervisor.js";
import { NaruRepository } from "../src/database.js";
import { fakeAgyScript } from "./fake-agy.js";

const HUMAN: Actor = { kind: "human" };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(check: () => boolean, label: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out: ${label}`);
}

describe("managed Antigravity agent with the real runner process (AP-D094)", () => {
  it("runs turns and approvals over ACP, keeps secrets from agy, and resumes with history", async () => {
    const directory = mkdtempSync(join(tmpdir(), "naru-agy-supervisor-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const work = join(directory, "work");
    const state = join(directory, "agy-state");
    mkdirSync(work);
    mkdirSync(state);
    const executable = join(directory, "agy");
    writeFileSync(executable, fakeAgyScript(process.execPath));
    chmodSync(executable, 0o755);
    const agyLog = join(directory, "agy.log");
    // The person's own agy settings (HOME is the fixture directory): their model, by name.
    mkdirSync(join(directory, ".gemini", "antigravity-cli"), { recursive: true });
    writeFileSync(
      join(directory, ".gemini", "antigravity-cli", "settings.json"),
      JSON.stringify({ model: "Fake (Medium)" }),
    );

    const repository = new NaruRepository(":memory:");
    cleanups.push(() => repository.close());
    const project = repository.createProject(work, "antigravity");
    let ordinal = 0;
    const ctx = () => ({
      actor: HUMAN,
      idempotencyKey: `e0000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`,
    });
    const core = new AgentPlatformCore(repository.agentPlatform);
    const worker = core.registerAgentSession(ctx(), {
      projectId: project.id,
      role: "worker",
      runtime: "antigravity",
      native: false,
      observation: "transcript",
      conversationWriter: "orchestrator",
    }).id;
    const plan = (resumeRef: string | null): AntigravityRunnerPlan => ({
      runtime: "antigravity",
      executable,
      cwd: work,
      resumeRef,
      mode: "auto",
      mcpServers: [],
      instructions: "You are a worker in a Naru room.",
    });

    let supervisor: ManagedAgentSupervisor | null = null;
    const consoleLines: string[] = [];
    const launcher = new ChildProcessRunnerLauncher({
      runnerEnvironment: (agentSessionId) => supervisor!.runnerEnvironment(agentSessionId),
      command: process.execPath,
      args: ["--import", "tsx", join(process.cwd(), "apps/server/src/antigravity-agent-runner.ts")],
      environment: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: directory,
        FAKE_AGY_LOG: agyLog,
        FAKE_AGY_STATE: state,
        // What the Host's antigravity launcher adds; the runner keeps it from agy.
        NARU_ANTIGRAVITY_HOOK_BOOTSTRAP: "bootstrap-fixture",
      },
      onOutput: (_agent, line) => consoleLines.push(line),
    });
    cleanups.push(() => launcher.killAll());
    supervisor = new ManagedAgentSupervisor({
      core,
      launcher,
      channelSocketPath: runtimeChannelSocketPath(directory),
      planFor: (agent) => plan(agent.runtimeSessionRef),
      attention: () => undefined,
    });
    const server = new RuntimeChannelServer(directory, supervisor);
    await server.start();
    cleanups.push(async () => {
      await server.close();
      supervisor?.close();
    });
    const status = () => core.getAgentSession(HUMAN, worker).status;
    const logged = () =>
      existsSync(agyLog)
        ? readFileSync(agyLog, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as Record<string, unknown>)
        : [];

    await supervisor.launch(worker);
    await until(() => core.getAgentSession(HUMAN, worker).runtimeSessionRef !== null, "ready");
    const ref = core.getAgentSession(HUMAN, worker).runtimeSessionRef!;
    const started = logged().find((entry) => entry.event === "start");
    expect(started).toMatchObject({
      runnerToken: false,
      runnerSocket: false,
      hookBootstrap: false,
    });
    expect(String(started?.cwd)).toContain("work");
    expect(
      logged().filter((entry) => entry.event === "set_mode" || entry.event === "set_model"),
    ).toEqual([
      { event: "set_mode", modeId: "auto" },
      { event: "set_model", modelId: "fake-medium" },
    ]);

    supervisor.sendTurn(worker, "please WRITE result.txt", "orchestrator", 1);
    await until(() => supervisor.pendingApprovals(worker).length === 1, "approval asked");
    const [approval] = supervisor.pendingApprovals(worker);
    expect(approval?.kind).toBe("file");
    supervisor.respondApproval(worker, approval!.requestId, "approve", "orchestrator", 1);
    await until(() => status() === "idle" && existsSync(join(work, "result.txt")), "turn ends");

    const history = await supervisor.readHistory(worker, null);
    expect(history.items).toHaveLength(1);
    expect(history.items[0]).toMatchObject({
      items: [{ type: "userMessage" }, { type: "fileChange" }, { type: "agentMessage" }],
    });
    expect(consoleLines.join("\n")).not.toContain("result.txt");

    // Stopped and launched again, the same conversation comes back with what was said.
    supervisor.stop(worker);
    await until(() => status() === "stopped", "stopped");
    await supervisor.launch(worker);
    await until(() => status() === "idle", "relaunched");
    expect(core.getAgentSession(HUMAN, worker).runtimeSessionRef).toBe(ref);
    expect(
      logged()
        .filter((entry) => entry.event === "session")
        .map((entry) => entry.method),
    ).toEqual(["session/new", "session/load"]);
    const again = await supervisor.readHistory(worker, null);
    expect(again.items).toHaveLength(1);
    // The replay brings the words both ways (tool calls of a past turn are not replayed).
    const replayed = (again.items[0] as { items: Record<string, unknown>[] }).items;
    expect(replayed.map((item) => item.type)).toEqual(["userMessage", "agentMessage"]);
    expect(JSON.stringify(replayed[0]?.content)).toContain("WRITE");
    expect(String(replayed[1]?.text)).toContain("ok:");
  });
});
