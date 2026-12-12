import { afterEach, describe, expect, it } from "vitest";
import type { Actor, AgentSession, SharedProcess } from "@naru/contracts/naru-agent/v1";
import { AgentPlatformCore, AgentPlatformError } from "../src/agent-platform/core.js";
import { AGENT_TOOLS, type AgentToolRuntime } from "../src/agent-platform/tools.js";
import { createServer, type Server } from "node:net";
import { portFree, WorkPreviews } from "../src/agent-runtime/previews.js";
import { NaruRepository } from "../src/database.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };
const agent = (agentSessionId: string): Actor => ({ kind: "agent", agentSessionId });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A project with a worktree Naru made for a task, its team, and previews over stand-ins (AP-D073). */
function fixture() {
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const blog = repository.createProject("/tmp/naru-previews/blog", "blog");
  const shop = repository.createProject("/tmp/naru-previews/shop", "shop");
  const worktree = repository.createProject(
    "/tmp/naru-previews/blog-tags",
    "blog-tags",
    undefined,
    {
      panes: false,
    },
  );
  const core = new AgentPlatformCore(repository.agentPlatform);
  let ordinal = 0;
  const key = () => `75000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
  const ctx = (actor: Actor) => ({ actor, idempotencyKey: key() });
  const register = (projectId: string, role: AgentSession["role"]) => {
    const id = core.registerAgentSession(ctx(HUMAN), {
      projectId,
      role,
      runtime: "claude",
      native: false,
      observation: "transcript",
      conversationWriter: "orchestrator",
    }).id;
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: id, status: "idle" });
    return id;
  };
  const orchestrator = register(blog.id, "project-orchestrator");
  const reviewer = register(blog.id, "reviewer");
  const shopOrchestrator = register(shop.id, "project-orchestrator");
  const goal = core.createHumanInstruction(ctx(HUMAN), {
    scope: { kind: "project", projectId: blog.id },
    verbatim: "태그 페이지를 만들어 줘",
  });
  const task = core.createTask(ctx(agent(orchestrator)), {
    projectId: blog.id,
    title: "태그 목록",
    purpose: "",
    completionCriteria: ["done"],
    originInstructionId: goal.id,
  });
  repository.agentPlatform.insertWorktree({
    projectId: worktree.id,
    parentProjectId: blog.id,
    taskId: task.id,
    branch: "naru/tags",
    createdByAgentSessionId: orchestrator,
    createdAt: new Date().toISOString(),
  });
  const worker = core.spawnAgentSession(ctx(agent(orchestrator)), {
    projectId: blog.id,
    role: "worker",
    taskId: task.id,
  }).id;
  core.updateAgentRuntimeState(SYSTEM, { agentSessionId: worker, status: "idle" });

  const started: SharedProcess[] = [];
  const closed: string[] = [];
  let head = "a".repeat(40);
  const held = new Set<number>();
  const answering = new Set<number>();
  // Core stamps records with the clock; the previews' clock starts there and moves on its own.
  let now = Date.now();
  // A new runtime over the same records is what Naru starting again looks like.
  const makePreviews = () =>
    new WorkPreviews({
      core,
      processes: {
        start: (context, input) => {
          const process = core.startSharedProcess(context, input);
          started.push(process);
          return Promise.resolve(
            core.updateSharedProcessState(SYSTEM, { processId: process.id, status: "running" }),
          );
        },
        closeProcess: (_context, processId) => {
          closed.push(processId);
          return Promise.resolve(
            core.updateSharedProcessState(SYSTEM, { processId, status: "stopped" }),
          );
        },
      },
      project: (projectId) => {
        const project = repository.getProject(projectId);
        return project === undefined
          ? undefined
          : { name: project.name, path: project.path, root: "/tmp/naru-previews" };
      },
      git: { run: () => Promise.resolve(Buffer.from(`${head}\n`)) },
      network: {
        privateAddress: () => "192.0.2.10",
        tailnetAddress: () => null,
        answers: (url) => Promise.resolve(answering.has(Number(new URL(url).port))),
      },
      portFree: (port) => Promise.resolve(!held.has(port)),
      freeWaitMs: 0,
      now: () => now,
    });
  const previews = makePreviews();
  const runtime: AgentToolRuntime = { previews };
  return {
    repository,
    core,
    ctx,
    blog,
    shop,
    worktree,
    goal,
    task,
    orchestrator,
    reviewer,
    shopOrchestrator,
    worker,
    previews,
    makePreviews,
    runtime,
    started,
    closed,
    held,
    answering,
    setHead: (value: string) => (head = value),
    later: (ms: number) => (now += ms),
  };
}

const tool = (name: string) => AGENT_TOOLS.find((candidate) => candidate.name === name)!;

async function expectCode(action: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentPlatformError);
    expect((error as AgentPlatformError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("work place previews (AP-D073)", () => {
  it("serves a worker's work place on a port it keeps through new versions", async () => {
    const f = fixture();
    const first = (await tool("start_preview").run(
      f.core,
      agent(f.worker),
      { command: "pnpm dev --port $PORT --host $HOST", path: "/tags" },
      f.runtime,
    )) as { workProjectId: string; port: number; url: string; commit: string; processId: string };
    expect(first).toMatchObject({
      workProjectId: f.worktree.id,
      port: 43_100,
      url: "http://192.0.2.10:43100/tags",
      commit: "a".repeat(40),
      currentCommit: "a".repeat(40),
      state: "starting",
      name: "blog-tags",
    });
    // Recorded under the project like agents' processes, run in the worktree, and the shell ends
    // with the server, so a server that dies shows as an ended process.
    expect(f.started[0]).toMatchObject({
      projectId: f.blog.id,
      command:
        "cd '/tmp/naru-previews/blog-tags' || exit 1; export PORT=43100 HOST=0.0.0.0; " +
        "pnpm dev --port $PORT --host $HOST; exit",
      ports: [43_100],
      keep: "keep",
      agentSessionId: null,
    });
    f.answering.add(43_100);
    expect(await f.previews.view(f.core.getPreview(SYSTEM, f.worktree.id)!)).toMatchObject({
      state: "running",
    });

    // A new version replaces the last on the same port and address.
    f.setHead("b".repeat(40));
    const second = (await tool("start_preview").run(
      f.core,
      agent(f.worker),
      { command: "pnpm dev --port $PORT --host $HOST", path: "/tags" },
      f.runtime,
    )) as { port: number; url: string; commit: string; processId: string };
    expect(second).toMatchObject({ port: 43_100, url: first.url, commit: "b".repeat(40) });
    expect(second.processId).not.toBe(first.processId);
    expect(f.closed).toEqual([first.processId]);

    // The work place moved on: the preview shows it is behind.
    f.setHead("c".repeat(40));
    const listed = (await tool("list_previews").run(
      f.core,
      agent(f.orchestrator),
      {},
      f.runtime,
    )) as { commit: string; currentCommit: string }[];
    expect(listed).toEqual([
      expect.objectContaining({ commit: "b".repeat(40), currentCommit: "c".repeat(40) }),
    ]);
  });

  it("moves a preview whose port something else took to a port that works", async () => {
    // A preview picked before the internal-network check sat under a Gateway relay's port.
    const f = fixture();
    const first = await f.previews.startPreview(f.ctx(agent(f.worker)), {
      workProjectId: f.worktree.id,
      command: "npm start",
    });
    expect(first.port).toBe(43_100);
    f.held.add(43_100);
    const second = await f.previews.startPreview(f.ctx(agent(f.worker)), {
      workProjectId: f.worktree.id,
      command: "npm start",
    });
    expect(second).toMatchObject({ port: 43_101, url: "http://192.0.2.10:43101/" });
    expect(f.closed).toEqual([first.processId]);
    expect(f.core.getPreview(SYSTEM, f.worktree.id)?.port).toBe(43_101);
    // Otherwise a work place keeps its port: a move must name the port it leaves.
    await expectCode(
      () =>
        Promise.resolve(
          f.core.recordPreviewStarted(f.ctx(SYSTEM), {
            workProjectId: f.worktree.id,
            port: 43_102,
            command: "npm start",
            path: "/",
            processId: second.processId!,
            commit: null,
          }),
        ),
      "AGENT_INVALID_STATE",
    );
  });

  it("gives each work place its own port, skipping ports something else holds", async () => {
    const f = fixture();
    f.held.add(43_100);
    const tags = await f.previews.startPreview(f.ctx(agent(f.worker)), {
      workProjectId: f.worktree.id,
      command: "npm start",
    });
    const blog = await f.previews.startPreview(f.ctx(agent(f.orchestrator)), {
      workProjectId: f.blog.id,
      command: "npm start",
    });
    expect([tags.port, blog.port]).toEqual([43_101, 43_102]);
    expect(blog.path).toBe("/");
  });

  it("starts an ended preview again while its project has open jobs, unless the person turned it off", async () => {
    const f = fixture();
    const preview = await f.previews.startPreview(f.ctx(agent(f.worker)), {
      workProjectId: f.worktree.id,
      command: "npm start",
    });
    expect(await f.previews.keep()).toBe(0); // still running
    f.core.updateSharedProcessState(SYSTEM, { processId: preview.processId!, status: "exited" });
    expect(await f.previews.keep()).toBe(1);
    const again = f.core.getPreview(SYSTEM, f.worktree.id)!;
    expect(again).toMatchObject({ port: preview.port, command: "npm start" });
    expect(again.processId).not.toBe(preview.processId);
    expect((await f.previews.view(again)).autoRestart).toMatchObject({ samePort: true });

    // The person turns it off: it ends and stays off.
    const off = await f.previews.stop(f.worktree.id);
    expect(off.stoppedAt).toEqual(expect.any(String) as string);
    expect(await f.previews.keep()).toBe(0);
    // Starting it again (the person's [다시 띄우기] or an agent) clears that.
    const restarted = await f.previews.restart(f.worktree.id);
    expect(restarted).toMatchObject({ stoppedAt: null, port: preview.port });
    expect(restarted.autoRestart).toBeUndefined();

    // With every job of the project completed, an ended preview stays ended.
    f.core.updateSharedProcessState(SYSTEM, { processId: restarted.processId!, status: "exited" });
    f.core.updateTask(f.ctx(agent(f.orchestrator)), {
      taskId: f.task.id,
      status: "done",
      expectedRevision: f.task.revision,
    });
    f.core.completeJob(f.ctx(HUMAN), { goalId: f.goal.id, retireAgentSessionIds: [] });
    expect(await f.previews.keep()).toBe(0);
  });

  it("shows a preview that does not answer, and stops starting one that ends right after it starts (T10)", async () => {
    const f = fixture();
    const preview = await f.previews.startPreview(f.ctx(agent(f.worker)), {
      workProjectId: f.worktree.id,
      command: "npm start",
    });
    f.later(91_000);
    expect(await f.previews.view(f.core.getPreview(SYSTEM, f.worktree.id)!)).toMatchObject({
      state: "not-answering",
    });

    // It ends right after each start: Naru tries twice more, then waits for someone.
    let processId = preview.processId!;
    const endNow = () =>
      f.core.updateSharedProcessState(SYSTEM, { processId, status: "failed", exitCode: 1 });
    endNow();
    expect(await f.previews.keep()).toBe(1);
    processId = f.core.getPreview(SYSTEM, f.worktree.id)!.processId!;
    endNow();
    expect(await f.previews.keep()).toBe(1);
    processId = f.core.getPreview(SYSTEM, f.worktree.id)!.processId!;
    endNow();
    expect(await f.previews.keep()).toBe(0);
    expect(await f.previews.keep()).toBe(0);
    const failing = await f.previews.view(f.core.getPreview(SYSTEM, f.worktree.id)!);
    expect(failing).toMatchObject({ state: "failing", exitCode: 1 });
    // Naru said so once, for the orchestrator.
    const failed = f.core
      .readEvents(SYSTEM, { afterSeq: 0, limit: 500 })
      .filter((event) => event.type === "preview.failed");
    expect(failed.map((event) => [event.subjectId, event.data.exitCode])).toEqual([
      [f.worktree.id, 1],
    ]);

    // The person (or an agent) starts it again: Naru keeps it running again.
    await f.previews.restart(f.worktree.id);
    processId = f.core.getPreview(SYSTEM, f.worktree.id)!.processId!;
    endNow();
    expect(await f.previews.keep()).toBe(1);
  });

  it("keeps the address when Naru starts again and its terminal did not survive", async () => {
    const f = fixture();
    const before = await f.previews.startPreview(f.ctx(agent(f.worker)), {
      workProjectId: f.worktree.id,
      command: "npm start",
    });
    f.previews.close();
    // After the restart Naru marks processes whose Host session is gone as unknown.
    f.core.updateSharedProcessState(SYSTEM, { processId: before.processId!, status: "unknown" });
    const after = f.makePreviews();
    expect(await after.keep()).toBe(1);
    const view = await after.view(f.core.getPreview(SYSTEM, f.worktree.id)!);
    expect(view).toMatchObject({ port: before.port, url: before.url });
    expect(view.processId).not.toBe(before.processId);
  });

  it("ends a worktree's preview for good before completing its job removes the worktree", async () => {
    const f = fixture();
    const preview = await f.previews.startPreview(f.ctx(agent(f.worker)), {
      workProjectId: f.worktree.id,
      command: "npm start",
    });
    await f.previews.endWorkPlace(f.worktree.id);
    expect(f.closed).toEqual([preview.processId]);
    expect(f.core.getPreview(SYSTEM, f.worktree.id)!.stoppedAt).toEqual(
      expect.any(String) as string,
    );
    // The project still has an open job, and the worktree's preview stays off.
    expect(await f.previews.keep()).toBe(0);
    await f.previews.endWorkPlace(f.worktree.id); // already off: nothing to do
    expect(f.closed).toHaveLength(1);
  });

  it("lets only agents that start processes in the project start its previews", async () => {
    const f = fixture();
    await expectCode(
      () =>
        f.previews.startPreview(f.ctx(agent(f.reviewer)), {
          workProjectId: f.blog.id,
          command: "npm start",
        }),
      "AGENT_ROLE_DENIED",
    );
    await expectCode(
      () =>
        f.previews.startPreview(f.ctx(agent(f.shopOrchestrator)), {
          workProjectId: f.worktree.id,
          command: "npm start",
        }),
      "AGENT_SCOPE_DENIED",
    );
    await expectCode(
      () =>
        f.previews.startPreview(f.ctx(agent(f.worker)), {
          workProjectId: f.worktree.id,
          command: "npm start",
          path: "tags",
        }),
      "AGENT_INVALID_REFERENCE",
    );
    await expectCode(() => f.previews.restart(f.shop.id), "AGENT_NOT_FOUND");
    expect(() =>
      f.core.recordPreviewStopped(f.ctx(agent(f.orchestrator)), { workProjectId: f.blog.id }),
    ).toThrow(AgentPlatformError);
  });
});

describe("a preview port the phone can reach (AP-D073, AP-T33 step 2)", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
    );
  });
  const hold = (host: string) =>
    new Promise<number>((resolve) => {
      const server = createServer();
      servers.push(server);
      server.listen(0, host, () => resolve((server.address() as { port: number }).port));
    });

  it("is not free when another server holds it on the address the phone opens", async () => {
    // A Gateway's Browser Pane relay holds the port on one address only (here 127.0.0.1 stands
    // for the internal-network address): the preview would be shadowed there.
    const held = await hold("127.0.0.1");
    expect(await portFree(held, "127.0.0.1")).toBe(false);
    const other = await hold("127.0.0.1");
    await new Promise((resolve) => servers.pop()!.close(resolve));
    expect(await portFree(other, "127.0.0.1")).toBe(true);
    expect(await portFree(other, null)).toBe(true);
  });
});
