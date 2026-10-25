import { afterEach, describe, expect, it } from "vitest";
import type { Actor, AgentSession } from "@naru/contracts/naru-agent/v1";
import { viewPaneIds } from "@naru/domain";
import {
  AgentPlatformCore,
  AgentPlatformError,
  jobWorkspaceName,
} from "../src/agent-platform/core.js";
import { JobWorkspaceSync } from "../src/agent-runtime/job-workspaces.js";
import { NaruRepository } from "../src/database.js";
import { AppError } from "../src/errors.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };
const agent = (agentSessionId: string): Actor => ({ kind: "agent", agentSessionId });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A project with its orchestrator, a goal with one task and a worktree Naru made for it. */
function fixture() {
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const project = repository.createProject("/tmp/naru-job-ws/blog", "blog");
  const worktree = repository.createProject("/tmp/naru-job-ws/blog-tags-0001", "tags", undefined, {
    panes: false,
  });
  let tick = Date.parse("2026-10-25T01:00:00.000Z");
  const core = new AgentPlatformCore(repository.agentPlatform, {
    now: () => new Date((tick += 1_000)),
  });
  let ordinal = 0;
  const key = () => `72000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
  const ctx = (actor: Actor) => ({ actor, idempotencyKey: key() });
  const orchestrator = core.registerAgentSession(ctx(HUMAN), {
    projectId: project.id,
    role: "project-orchestrator",
    runtime: "claude",
    native: false,
    observation: "transcript",
    conversationWriter: "orchestrator",
  }).id;
  core.updateAgentRuntimeState(SYSTEM, { agentSessionId: orchestrator, status: "idle" });
  const goal = core.createHumanInstruction(ctx(HUMAN), {
    scope: { kind: "project", projectId: project.id },
    verbatim: "  태그 페이지를 만들어 줘\n목록과 상세 둘 다",
  });
  const task = core.createTask(ctx(agent(orchestrator)), {
    projectId: project.id,
    title: "태그 목록",
    purpose: "",
    completionCriteria: ["tests pass"],
    originInstructionId: goal.id,
  });
  repository.agentPlatform.insertWorktree({
    projectId: worktree.id,
    parentProjectId: project.id,
    taskId: task.id,
    branch: "naru/tags-0001",
    createdByAgentSessionId: orchestrator,
    createdAt: new Date(tick).toISOString(),
  });
  const spawn = (role: AgentSession["role"], input: { projectId?: string; taskId?: string }) => {
    const spawned = core.spawnAgentSession(ctx(agent(orchestrator)), {
      projectId: input.projectId ?? project.id,
      role,
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
    });
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: spawned.id, status: "idle" });
    return spawned;
  };
  const sync = () =>
    repository.syncJobWorkspaceViews(project.id, core.jobWorkspaceMembers(SYSTEM, project.id));
  const jobViews = () =>
    (repository.getWorkspace(project.id).views ?? []).filter((view) => view.kind === "job");
  return {
    repository,
    core,
    project,
    worktree,
    ctx,
    orchestrator,
    goal,
    task,
    spawn,
    sync,
    jobViews,
  };
}

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentPlatformError);
    expect((error as AgentPlatformError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("where a new agent works (AP-D049)", () => {
  it("starts a worker given a task in that task's worktree, and its Panes run there", () => {
    const f = fixture();
    const worker = f.spawn("worker", { taskId: f.task.id });
    expect(worker).toMatchObject({
      projectId: f.project.id,
      taskId: f.task.id,
      workProjectId: f.worktree.id,
    });
    const pane = f.repository.createAgentPane(worker.id, "worker");
    expect(pane.projectId).toBe(f.project.id);
    expect(f.repository.getPaneContext(pane.id)?.projectPath).toBe(
      "/tmp/naru-job-ws/blog-tags-0001",
    );

    // A process it starts runs where it works; the orchestrator's stays in the project.
    const process = f.core.startSharedProcess(f.ctx(agent(worker.id)), {
      projectId: f.project.id,
      purpose: "preview",
      command: "pnpm dev",
      ports: [4321],
      keep: "keep",
    });
    const terminal = f.repository.createSharedProcessPane(process.id, "preview");
    expect(f.repository.getPaneContext(terminal.id)?.projectPath).toBe(
      "/tmp/naru-job-ws/blog-tags-0001",
    );
    const own = f.core.startSharedProcess(f.ctx(agent(f.orchestrator)), {
      projectId: f.project.id,
      purpose: "check",
      command: "pnpm test",
      ports: [],
      keep: "keep",
    });
    const ownTerminal = f.repository.createSharedProcessPane(own.id, "check");
    expect(f.repository.getPaneContext(ownTerminal.id)?.projectPath).toBe("/tmp/naru-job-ws/blog");
  });

  it("reads a worktree given as the project as its parent project, worked in there", () => {
    const f = fixture();
    const reviewer = f.spawn("reviewer", { projectId: f.worktree.id });
    expect(reviewer).toMatchObject({
      projectId: f.project.id,
      taskId: f.task.id,
      workProjectId: f.worktree.id,
    });
  });

  it("keeps the project for a task without a worktree, an agent without a task and orchestrators", () => {
    const f = fixture();
    const plain = f.core.createTask(f.ctx(agent(f.orchestrator)), {
      projectId: f.project.id,
      title: "문서",
      purpose: "",
      completionCriteria: ["done"],
      originInstructionId: f.goal.id,
    });
    expect(f.spawn("worker", { taskId: plain.id })).toMatchObject({
      taskId: plain.id,
      workProjectId: null,
    });
    expect(f.spawn("specialist", {})).toMatchObject({ taskId: null, workProjectId: null });
    expectCode(
      () =>
        f.core.spawnAgentSession(f.ctx(HUMAN), {
          projectId: f.project.id,
          role: "project-orchestrator",
          taskId: f.task.id,
        }),
      "AGENT_INVALID_REFERENCE",
    );
    // Another project's task is not found from here.
    const other = f.repository.createProject("/tmp/naru-job-ws/other", "other");
    expectCode(
      () =>
        f.core.spawnAgentSession(f.ctx(HUMAN), {
          projectId: other.id,
          role: "worker",
          taskId: f.task.id,
        }),
      "AGENT_NOT_FOUND",
    );
  });
});

describe("job workspaces (AP-D049)", () => {
  it("appears with the job's first Pane, gains new ones once and leaves when the job completes", () => {
    const f = fixture();
    expect(f.sync()).toBe(false);
    expect(f.jobViews()).toEqual([]);

    const worker = f.spawn("worker", { taskId: f.task.id });
    // No Pane yet: nothing to show.
    expect(f.sync()).toBe(false);
    const workerPane = f.repository.createAgentPane(worker.id, "worker");
    expect(f.sync()).toBe(true);
    let [view] = f.jobViews();
    expect(view).toMatchObject({
      kind: "job",
      jobGoalId: f.goal.id,
      name: "태그 페이지를 만들어 줘",
      layout: { type: "pane", paneId: workerPane.id },
      activePaneId: workerPane.id,
    });
    expect(f.sync()).toBe(false);

    // A process of the job's task goes below; a reviewer of the task beside the worker.
    const process = f.core.startSharedProcess(f.ctx(agent(worker.id)), {
      projectId: f.project.id,
      taskId: f.task.id,
      purpose: "preview",
      command: "pnpm dev",
      ports: [4321],
      keep: "keep",
    });
    const processPane = f.repository.createSharedProcessPane(process.id, "preview");
    const reviewer = f.spawn("reviewer", { taskId: f.task.id });
    const reviewerPane = f.repository.createAgentPane(reviewer.id, "reviewer");
    expect(f.sync()).toBe(true);
    [view] = f.jobViews();
    expect(viewPaneIds(view!.layout)).toEqual([workerPane.id, reviewerPane.id, processPane.id]);
    expect(view!.layout).toMatchObject({ type: "split", direction: "vertical" });

    // The person takes the process out; Naru does not put it back.
    const saved = f.repository.saveWorkspaceView(f.project.id, view!.id, {
      version: view!.version,
      name: "태그 작업",
      layout: {
        type: "split",
        id: crypto.randomUUID(),
        direction: "horizontal",
        ratio: 0.5,
        first: { type: "pane", paneId: workerPane.id },
        second: { type: "pane", paneId: reviewerPane.id },
      },
      activePaneId: reviewerPane.id,
    });
    expect(f.sync()).toBe(false);
    [view] = f.jobViews();
    expect(viewPaneIds(view!.layout)).toEqual([workerPane.id, reviewerPane.id]);
    expect(view!.name).toBe("태그 작업");
    expect(saved.views?.find((candidate) => candidate.id === view!.id)?.kind).toBe("job");

    // Only the job's completion removes it; the Panes stay.
    expect(() => f.repository.deleteWorkspaceView(f.project.id, view!.id, view!.version)).toThrow(
      AppError,
    );
    f.core.updateTask(f.ctx(agent(f.orchestrator)), {
      taskId: f.task.id,
      status: "done",
      expectedRevision: f.core.getTaskDetail(HUMAN, f.task.id).task.revision,
    });
    const plan = f.core.jobCompletionPlan(HUMAN, f.goal.id);
    // Started for the task without a delegation, they still belong to the job.
    expect(plan.agents.map((item) => item.agent.id).sort()).toEqual(
      [worker.id, reviewer.id].sort(),
    );
    f.core.completeJob(f.ctx(HUMAN), { goalId: f.goal.id, retireAgentSessionIds: [] });
    expect(f.sync()).toBe(true);
    expect(f.jobViews()).toEqual([]);
    expect(f.repository.getWorkspace(f.project.id).panes.map((pane) => pane.id)).toEqual(
      expect.arrayContaining([workerPane.id, reviewerPane.id, processPane.id]),
    );
  });

  it("shows an agent of two jobs in both and leaves orchestrators out", () => {
    const f = fixture();
    f.repository.createAgentPane(f.orchestrator, "orchestrator");
    const reviewer = f.spawn("reviewer", { taskId: f.task.id });
    const pane = f.repository.createAgentPane(reviewer.id, "reviewer");
    const second = f.core.createHumanInstruction(f.ctx(HUMAN), {
      scope: { kind: "project", projectId: f.project.id },
      verbatim: "검색을 고쳐 줘",
    });
    f.core.delegate(f.ctx(agent(f.orchestrator)), {
      scope: { kind: "agent", projectId: f.project.id, agentSessionId: reviewer.id },
      originUserInstructionId: second.id,
      verbatim: "검색 변경을 리뷰해 줘",
    });
    f.sync();
    const views = f.jobViews();
    expect(views.map((view) => view.name)).toEqual(["태그 페이지를 만들어 줘", "검색을 고쳐 줘"]);
    for (const view of views) expect(viewPaneIds(view.layout)).toEqual([pane.id]);
  });

  it("syncs a project on its events", async () => {
    const f = fixture();
    const sync = new JobWorkspaceSync({ core: f.core, repository: f.repository, sweepMs: 60_000 });
    sync.start();
    cleanups.push(() => sync.close());
    const worker = f.spawn("worker", { taskId: f.task.id });
    f.repository.createAgentPane(worker.id, "worker");
    f.core.updateAgentRuntimeState(SYSTEM, { agentSessionId: worker.id, status: "active" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.jobViews()).toHaveLength(1);
  });
});

describe("job workspace names", () => {
  it("uses the goal's first line within the name limit", () => {
    expect(jobWorkspaceName("\n  태그   페이지  \n둘째 줄")).toBe("태그 페이지");
    expect(jobWorkspaceName("   ")).toBe("맡긴 일");
    const long = jobWorkspaceName("가".repeat(80));
    expect(long).toHaveLength(60);
    expect(long.endsWith("…")).toBe(true);
    // A character outside the basic plane is never cut in half.
    expect(jobWorkspaceName("😀".repeat(40)).length).toBeLessThanOrEqual(60);
    expect(jobWorkspaceName("😀".repeat(40))).not.toMatch(/\uD83D(?!\uDE00)/u);
  });
});
