import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor, AgentSession } from "@naru/contracts/naru-agent/v1";
import { AgentSocketServer } from "../src/agent-platform/agent-socket.js";
import { AgentPlatformCore, AgentPlatformError } from "../src/agent-platform/core.js";
import { NaruRepository } from "../src/database.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Two projects, an orchestrator in blog, and the person's own Claude Pane with Naru's tools. */
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "naru-pane-tools-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const blog = repository.createProject("/tmp/naru-pane-tools-blog", "blog");
  const shop = repository.createProject("/tmp/naru-pane-tools-shop", "shop");
  const core = new AgentPlatformCore(repository.agentPlatform);
  let ordinal = 0;
  const key = () => `77000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
  const register = (projectId: string, role: AgentSession["role"]) => {
    const id = core.registerAgentSession(
      { actor: HUMAN, idempotencyKey: key() },
      {
        projectId,
        role,
        runtime: "claude",
        native: false,
        observation: "transcript",
        conversationWriter: "orchestrator",
      },
    ).id;
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: id, status: "idle" });
    return id;
  };
  const orchestrator = register(blog.id, "project-orchestrator");
  const workspace = repository.getWorkspace(shop.id);
  const pane = repository.createPane(shop.id, {
    kind: "claude",
    workspaceVersion: workspace.version,
    targetPaneId: workspace.panes[0]?.id ?? null,
    direction: "horizontal",
  });
  const token = core.issuePaneCapability(SYSTEM, pane.id);
  const server = new AgentSocketServer(directory, core);
  const call = async (tool: string, args: Record<string, unknown>, capability = token) =>
    JSON.parse(
      JSON.stringify(
        await server.handle(JSON.stringify({ version: 1, capability, tool, arguments: args })),
      ),
    ) as { ok: boolean; code?: string; result?: Record<string, unknown> };
  return { repository, core, blog, shop, orchestrator, pane, token, call, key };
}

describe("Naru tools in the person's own Pane (AP-D075)", () => {
  it("reaches only the three Pane tools, and nothing with a revoked or unknown credential", async () => {
    const f = fixture();
    expect((await f.call("list_agents", {})).code).toBe("UNKNOWN_TOOL");
    expect((await f.call("post_job_message", { job_id: f.blog.id, text: "x" })).code).toBe(
      "UNKNOWN_TOOL",
    );
    expect((await f.call("read_results", {})).ok).toBe(true);
    expect((await f.call("read_results", {}, "x".repeat(43))).code).toBe("DENIED");
    f.core.revokePaneCapabilities(SYSTEM, f.pane.id);
    expect((await f.call("read_results", {})).code).toBe("DENIED");
  });

  it("hands a goal to a project only when the person sends it, as edited", async () => {
    const f = fixture();
    const asked = await f.call("ask_project", { project: "Blog", text: "태그 페이지를 만들어 줘" });
    expect(asked).toMatchObject({ ok: true, result: { status: "pending" } });
    // Nothing is the person's words yet.
    expect(f.core.listJobs(HUMAN)).toEqual([]);
    const [pending] = f.core.listPendingHandovers(HUMAN);
    expect(pending).toMatchObject({ kind: "ask", projectId: f.blog.id, paneId: f.pane.id });
    const sent = f.core.sendHandover(
      { actor: HUMAN, idempotencyKey: f.key() },
      { handoverId: pending!.id, text: "태그 페이지를 만들어 줘. 많은 순서로." },
    );
    expect(sent.instruction).toMatchObject({
      scope: { kind: "project", projectId: f.blog.id },
      author: { kind: "human" },
      verbatim: "태그 페이지를 만들어 줘. 많은 순서로.",
    });
    expect(f.core.listJobs(HUMAN).map((job) => job.goal.id)).toEqual([sent.instruction.id]);
    expect(f.core.listPendingHandovers(HUMAN)).toEqual([]);
    expect(() =>
      f.core.sendHandover(
        { actor: HUMAN, idempotencyKey: f.key() },
        { handoverId: pending!.id, text: "again" },
      ),
    ).toThrow(AgentPlatformError);
    // The Pane's agent reads what became of it, and the job it started.
    const results = (await f.call("read_results", {})).result as {
      jobs: { job_id: string }[];
      handovers: { status: string; job_id: string | null; to: string }[];
    };
    expect(results.handovers).toEqual([
      expect.objectContaining({ status: "sent", job_id: sent.instruction.id, to: "blog" }),
    ]);
    expect(results.jobs.map((job) => job.job_id)).toEqual([sent.instruction.id]);
    const job = (await f.call("read_results", { job_id: sent.instruction.id })).result;
    expect(job).toMatchObject({
      goal: "태그 페이지를 만들어 줘. 많은 순서로.",
      projects: ["blog"],
    });
  });

  it("says something to an agent by its name, and drops what the person drops", async () => {
    const f = fixture();
    const word = f.core.getAgentSession(HUMAN, f.orchestrator).nameWord!;
    await f.call("talk_to_agent", { agent: `blog-${word}`, text: "계획을 먼저 보여 줘" });
    await f.call("talk_to_agent", { agent: word, text: "이건 보내지 마" });
    const [first, second] = f.core.listPendingHandovers(HUMAN);
    expect(first).toMatchObject({
      kind: "say",
      agentSessionId: f.orchestrator,
      projectId: f.blog.id,
    });
    const sent = f.core.sendHandover(
      { actor: HUMAN, idempotencyKey: f.key() },
      { handoverId: first!.id, text: first!.text },
    );
    expect(sent.instruction.scope).toEqual({
      kind: "agent",
      projectId: f.blog.id,
      agentSessionId: f.orchestrator,
    });
    expect(f.core.dropHandover(HUMAN, second!.id)).toMatchObject({
      status: "dropped",
      instructionId: null,
    });
    // An unknown name, or a project that is not there, is refused with what there is.
    expect((await f.call("talk_to_agent", { agent: "nobody", text: "x" })).code).toBe(
      "AGENT_NOT_FOUND",
    );
    const missing = await f.call("ask_project", { project: "docs", text: "x" });
    expect(missing).toMatchObject({ ok: false, code: "AGENT_NOT_FOUND" });
  });
});
