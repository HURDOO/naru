import { afterEach, describe, expect, it } from "vitest";
import type {
  Actor,
  AgentEvent,
  HandoffAttachment,
  HandoffPayload,
} from "@naru/contracts/naru-agent/v1";
import { HandoffPayloadSchema } from "@naru/contracts/naru-agent/v1";
import { AgentPlatformCore, AgentPlatformError } from "../src/agent-platform/core.js";
import { AGENT_TOOLS, type AgentToolRuntime } from "../src/agent-platform/tools.js";
import { OrchestratorWakeups, type WakeupBatch } from "../src/agent-platform/wakeups.js";
import { AgentWorkspace } from "../src/agent-runtime/workspace.js";
import { NaruRepository } from "../src/database.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };
const agent = (agentSessionId: string): Actor => ({ kind: "agent", agentSessionId });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A project with its orchestrator, a goal and its task with a worktree, and a worker for it. */
function fixture() {
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const project = repository.createProject("/tmp/naru-checks/blog", "blog");
  const worktree = repository.createProject("/tmp/naru-checks/blog-tags-0001", "tags", undefined, {
    panes: false,
  });
  let tick = Date.parse("2026-10-25T03:00:00.000Z");
  const core = new AgentPlatformCore(repository.agentPlatform, {
    now: () => new Date((tick += 1_000)),
  });
  let ordinal = 0;
  const key = () => `73000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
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
  const goal = (verbatim: string) =>
    core.createHumanInstruction(ctx(HUMAN), {
      scope: { kind: "project", projectId: project.id },
      verbatim,
    });
  const tags = goal("태그 페이지를 만들어 줘");
  const task = (title: string, origin: string, assignee?: string) =>
    core.createTask(ctx(agent(orchestrator)), {
      projectId: project.id,
      title,
      purpose: "",
      completionCriteria: ["done"],
      originInstructionId: origin,
      ...(assignee === undefined ? {} : { assigneeAgentSessionId: assignee }),
    });
  const list = task("태그 목록", tags.id);
  repository.agentPlatform.insertWorktree({
    projectId: worktree.id,
    parentProjectId: project.id,
    taskId: list.id,
    branch: "naru/tags-0001",
    createdByAgentSessionId: orchestrator,
    createdAt: new Date(tick).toISOString(),
  });
  const spawn = (role: "worker" | "reviewer", taskId?: string) => {
    const spawned = core.spawnAgentSession(ctx(agent(orchestrator)), {
      projectId: project.id,
      role,
      ...(taskId === undefined ? {} : { taskId }),
    });
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: spawned.id, status: "idle" });
    return spawned.id;
  };
  const worker = spawn("worker", list.id);
  const preview = core.startSharedProcess(ctx(agent(worker)), {
    projectId: project.id,
    taskId: list.id,
    purpose: "preview",
    command: "pnpm dev",
    ports: [4321],
    keep: "keep",
  });
  const events: AgentEvent[] = [];
  core.subscribe((event) => events.push(event));
  /** The person checks a worker's piece once both its reviews passed (AP-D057). */
  const passReviews = (taskId: string = list.id) => {
    const reviewer = spawn("reviewer", taskId);
    for (const kind of ["correctness", "intent"] as const) {
      core.submitReview(ctx(agent(reviewer)), { taskId, kind, verdict: "pass", findings: "ok" });
    }
  };
  return {
    repository,
    core,
    project,
    worktree,
    ctx,
    orchestrator,
    tags,
    goal,
    task,
    list,
    spawn,
    worker,
    preview,
    events,
    passReviews,
  };
}

function payload(overrides: Partial<HandoffPayload> = {}): HandoffPayload {
  return {
    reason: "태그 목록 화면을 확인해 주세요",
    blockingTaskIds: [],
    independentWorkToContinue: [],
    options: [],
    recommendation: "목록과 정렬만 보면 됩니다",
    risks: [],
    preparedEnvironment: [],
    resumeCondition: "진행을 누르면 리뷰로 넘깁니다",
    ...overrides,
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

describe("check requests (AP-D050)", () => {
  it("hold a worker's check of its piece until both reviews passed (AP-D057)", () => {
    const f = fixture();
    const check = () =>
      f.core.requestHandoff(f.ctx(agent(f.worker)), {
        projectId: f.project.id,
        kind: "manual-test",
        payload: payload(),
      });
    expectCode(check, "AGENT_INVALID_STATE");
    // Choosing between drafts is a question and goes at once.
    expect(
      f.core.requestHandoff(f.ctx(agent(f.worker)), {
        projectId: f.project.id,
        kind: "product-decision",
        payload: payload({
          reason: "시안 둘 중 고르기",
          options: [
            { label: "A", description: "목록형" },
            { label: "B", description: "카드형" },
          ],
        }),
      }).status,
    ).toBe("open");
    const reviewer = f.spawn("reviewer", f.list.id);
    f.core.submitReview(f.ctx(agent(reviewer)), {
      taskId: f.list.id,
      kind: "correctness",
      verdict: "pass",
      findings: "ok",
    });
    expectCode(check, "AGENT_INVALID_STATE");
    f.core.submitReview(f.ctx(agent(reviewer)), {
      taskId: f.list.id,
      kind: "intent",
      verdict: "pass",
      findings: "ok",
    });
    expect(check().status).toBe("open");
    // The orchestrator's checks of the whole job are not held.
    expect(
      f.core.requestHandoff(f.ctx(agent(f.orchestrator)), {
        projectId: f.project.id,
        kind: "manual-test",
        payload: payload({ blockingTaskIds: [f.list.id] }),
      }).status,
    ).toBe("open");
  });

  it("carry a checklist and attachments, in the job of the worker's task", () => {
    const f = fixture();
    f.passReviews();
    const attachments: HandoffAttachment[] = [
      { kind: "process", processId: f.preview.id, label: "미리보기 서버" },
      { kind: "file", path: "src/pages/tags.astro" },
      { kind: "url", url: "http://127.0.0.1:4321/tags" },
    ];
    const handoff = f.core.requestHandoff(f.ctx(agent(f.worker)), {
      projectId: f.project.id,
      kind: "manual-test",
      payload: payload({ checklist: ["태그가 많은 순서", "빈 태그 숨김"], attachments }),
    });
    expect(handoff).toMatchObject({
      jobGoalId: f.tags.id,
      round: 1,
      updatedAt: null,
      payload: { checklist: ["태그가 많은 순서", "빈 태그 숨김"], attachments },
    });
    expect(f.core.getHandoff(HUMAN, handoff.id)).toEqual(handoff);
  });

  it("finds the job from what is named, blocked or worked on, and leaves orchestrators unlinked", () => {
    const f = fixture();
    const search = f.goal("검색을 고쳐 줘");
    const searchTask = f.task("검색", search.id);
    const ask = (actor: string, extra: { jobGoalId?: string; blocking?: string[] } = {}) =>
      f.core.requestHandoff(f.ctx(agent(actor)), {
        projectId: f.project.id,
        kind: "product-decision",
        payload: payload({ blockingTaskIds: extra.blocking ?? [] }),
        ...(extra.jobGoalId === undefined ? {} : { jobGoalId: extra.jobGoalId }),
      }).jobGoalId;
    expect(ask(f.orchestrator)).toBeNull();
    expect(ask(f.orchestrator, { jobGoalId: search.id })).toBe(search.id);
    expect(ask(f.orchestrator, { blocking: [searchTask.id] })).toBe(search.id);
    // A worker started without a task belongs to the one job it was given work in.
    const helper = f.spawn("worker");
    expect(ask(helper)).toBeNull();
    f.task("검색 고치기", search.id, helper);
    expect(ask(helper)).toBe(search.id);
    f.task("태그 색", f.tags.id, helper);
    expect(ask(helper)).toBeNull();
    // A task made from a delegation of a job is that job's.
    const delegation = f.core.delegate(f.ctx(agent(f.orchestrator)), {
      scope: { kind: "project", projectId: f.project.id },
      verbatim: "정렬",
      originUserInstructionId: f.tags.id,
    });
    expect(ask(f.orchestrator, { blocking: [f.task("정렬", delegation.id).id] })).toBe(f.tags.id);
    // Not a job, or another project's: not found.
    expectCode(() => ask(f.orchestrator, { jobGoalId: delegation.id }), "AGENT_INVALID_REFERENCE");
  });

  it("accepts only its own project's processes and safe paths and links", () => {
    const f = fixture();
    const other = f.repository.createProject("/tmp/naru-checks/other", "other");
    const elsewhere = f.core.startSharedProcess(f.ctx(HUMAN), {
      projectId: other.id,
      purpose: "x",
      command: "true",
      ports: [],
      keep: "keep",
    });
    expectCode(
      () =>
        f.core.requestHandoff(f.ctx(agent(f.worker)), {
          projectId: f.project.id,
          kind: "manual-test",
          payload: payload({ attachments: [{ kind: "process", processId: elsewhere.id }] }),
        }),
      "AGENT_NOT_FOUND",
    );
    const parse = (attachment: unknown) =>
      HandoffPayloadSchema.safeParse(payload({ attachments: [attachment as HandoffAttachment] }))
        .success;
    expect(parse({ kind: "file", path: "src/a.ts" })).toBe(true);
    expect(parse({ kind: "file", path: "../secret" })).toBe(false);
    expect(parse({ kind: "file", path: "/etc/hosts" })).toBe(false);
    expect(parse({ kind: "doc", path: "docs/a\nb.md" })).toBe(false);
    expect(parse({ kind: "url", url: "https://example.test/a" })).toBe(true);
    expect(parse({ kind: "url", url: "javascript:alert(1)" })).toBe(false);
  });

  it("goes to its next round only by its own agent while it is open", () => {
    const f = fixture();
    f.passReviews();
    const handoff = f.core.requestHandoff(f.ctx(agent(f.worker)), {
      projectId: f.project.id,
      kind: "manual-test",
      payload: payload({ checklist: ["정렬"] }),
    });
    const next = payload({
      checklist: ["정렬", "빈 태그"],
      recommendation: "빈 태그를 숨겼습니다",
    });
    expectCode(
      () =>
        f.core.updateHandoff(f.ctx(agent(f.orchestrator)), {
          handoffId: handoff.id,
          payload: next,
        }),
      "AGENT_ROLE_DENIED",
    );
    expectCode(
      () => f.core.updateHandoff(f.ctx(HUMAN), { handoffId: handoff.id, payload: next }),
      "AGENT_ROLE_DENIED",
    );
    const context = f.ctx(agent(f.worker));
    const updated = f.core.updateHandoff(context, { handoffId: handoff.id, payload: next });
    expect(updated).toMatchObject({
      round: 2,
      kind: "manual-test",
      jobGoalId: f.tags.id,
      status: "open",
      payload: next,
      createdAt: handoff.createdAt,
    });
    expect(updated.updatedAt).not.toBeNull();
    // A retry is the same round.
    expect(f.core.updateHandoff(context, { handoffId: handoff.id, payload: next }).round).toBe(2);
    expect(f.events.filter((event) => event.type === "handoff.updated")).toEqual([
      expect.objectContaining({ subjectId: handoff.id, data: { kind: "manual-test", round: 2 } }),
    ]);
    // [진행] closes it; then it cannot change.
    f.core.resolveHandoff(f.ctx(HUMAN), { handoffId: handoff.id, decision: "진행", seenRound: 2 });
    expectCode(
      () => f.core.updateHandoff(f.ctx(agent(f.worker)), { handoffId: handoff.id, payload: next }),
      "AGENT_INVALID_STATE",
    );
  });
});

describe("check request tools (AP-D050)", () => {
  const tool = (name: string) => AGENT_TOOLS.find((candidate) => candidate.name === name)!;
  const fields = {
    reason: "확인해 주세요",
    blocking_task_ids: [],
    independent_work_to_continue: [],
    options: [],
    recommendation: "보면 됩니다",
    risks: [],
    prepared_environment: [],
    resume_condition: "진행",
  };

  it("checks file attachments where the agent works before recording, and updates rounds", async () => {
    const f = fixture();
    f.passReviews();
    const checked: string[] = [];
    const workspace = new AgentWorkspace({
      core: f.core,
      repository: f.repository,
      pathPolicy: {} as never,
      git: {} as never,
      registerProject: () => Promise.reject(new Error("unused")),
      checkViewPath: (root, kind, path) => {
        checked.push(`${kind} ${root} ${path}`);
        return path.includes("missing") ? Promise.reject(new Error("missing")) : Promise.resolve();
      },
    });
    const runtime = { workspace } as unknown as AgentToolRuntime;
    const handoff = (await tool("request_human_handoff").run(
      f.core,
      agent(f.worker),
      {
        ...fields,
        kind: "manual-test",
        project_id: f.project.id,
        checklist: ["정렬"],
        attachments: [
          { kind: "file", path: "src/tags.ts" },
          { kind: "doc", path: "docs/tags.md", label: "설명" },
        ],
      },
      runtime,
    )) as { id: string; jobGoalId: string; payload: HandoffPayload };
    expect(checked).toEqual([
      "files /tmp/naru-checks/blog-tags-0001 src/tags.ts",
      "docs /tmp/naru-checks/blog-tags-0001 docs/tags.md",
    ]);
    expect(handoff.jobGoalId).toBe(f.tags.id);
    // Nothing is recorded when a path cannot be read, or a document is outside docs/.
    await expect(
      Promise.resolve().then(() =>
        tool("request_human_handoff").run(
          f.core,
          agent(f.worker),
          {
            ...fields,
            kind: "manual-test",
            project_id: f.project.id,
            attachments: [{ kind: "file", path: "missing.ts" }],
          },
          runtime,
        ),
      ),
    ).rejects.toThrow();
    await expect(
      Promise.resolve().then(() =>
        tool("request_human_handoff").run(
          f.core,
          agent(f.worker),
          {
            ...fields,
            kind: "manual-test",
            project_id: f.project.id,
            attachments: [{ kind: "doc", path: "README.md" }],
          },
          runtime,
        ),
      ),
    ).rejects.toThrow(/docs\//u);
    expect(f.core.listOpenHandoffs(HUMAN, f.project.id)).toHaveLength(1);

    const updated = (await tool("update_handoff").run(
      f.core,
      agent(f.worker),
      { ...fields, handoff_id: handoff.id, checklist: ["정렬", "빈 태그"] },
      runtime,
    )) as { round: number; payload: HandoffPayload };
    expect(updated.round).toBe(2);
    expect(updated.payload.checklist).toEqual(["정렬", "빈 태그"]);
    expect(updated.payload.attachments).toBeUndefined();
  });
});

/** One Naru process's wakeups for an agent; `ready` false is a runtime not connected yet. */
function wakeupsFor(core: AgentPlatformCore, agentSessionId: string, ready = true) {
  const batches: WakeupBatch[] = [];
  const timers: (() => void)[] = [];
  const wakeups = new OrchestratorWakeups(
    core,
    {
      deliver: (batch) => {
        batches.push(batch);
        return Promise.resolve();
      },
      ready: () => ready,
    },
    {
      minIntervalMs: 0,
      now: () => Date.now(),
      setTimer: (callback) => {
        timers.push(callback);
        return { cancel: () => undefined };
      },
    },
  );
  wakeups.register(agentSessionId);
  return {
    wakeups,
    batches,
    /** Ends the turn in flight and lets the next one go. */
    turnEnded: async () => {
      wakeups.turnCompleted(agentSessionId);
      await flush();
    },
    types: () => batches.flatMap((batch) => batch.events.map((event) => event.type)),
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("people's hands (AP-D074)", () => {
  const terminal = (f: ReturnType<typeof fixture>) =>
    f.core.requestHandoff(f.ctx(agent(f.worker)), {
      projectId: f.project.id,
      kind: "terminal-control",
      payload: payload({
        reason: "배포에 비밀번호가 필요합니다",
        resumeCondition: "입력하면 배포를 이어 갑니다",
        attachments: [{ kind: "process", processId: f.preview.id }],
      }),
    });

  it("gives an orchestrator's request to its project's only open job unless it names one", () => {
    const f = fixture();
    const ask = () =>
      f.core.requestHandoff(f.ctx(agent(f.orchestrator)), {
        projectId: f.project.id,
        kind: "security-or-external",
        payload: payload({ reason: "배포 대시보드에서 승인을 눌러 주세요" }),
      });
    expect(ask().jobGoalId).toBe(f.tags.id);
    // With two open jobs it cannot tell which: it belongs to none until named.
    const search = f.goal("검색을 고쳐 줘");
    expect(ask().jobGoalId).toBeNull();
    expect(
      f.core.requestHandoff(f.ctx(agent(f.orchestrator)), {
        projectId: f.project.id,
        kind: "security-or-external",
        payload: payload({ reason: "검색 색인 재생성 승인" }),
        jobGoalId: search.id,
      }).jobGoalId,
    ).toBe(search.id);
  });

  it("wakes the agent whose own process failed or was lost to a restart", async () => {
    const f = fixture();
    const own = wakeupsFor(f.core, f.worker);
    await flush();
    await own.turnEnded();
    const before = own.batches.length;
    // Another agent's process ending, and its own ending normally, are not its to act on.
    const other = f.spawn("worker");
    const theirs = f.core.startSharedProcess(f.ctx(agent(other)), {
      projectId: f.project.id,
      purpose: "watch",
      command: "pnpm test --watch",
      ports: [],
      keep: "keep",
    });
    f.core.updateSharedProcessState(SYSTEM, { processId: theirs.id, status: "failed" });
    await flush();
    expect(own.batches).toHaveLength(before);
    // Its terminal lost to a Host restart wakes it to prepare it again.
    f.core.updateSharedProcessState(SYSTEM, { processId: f.preview.id, status: "unknown" });
    await flush();
    expect(own.batches.slice(before).flatMap((batch) => batch.events.map((e) => e.type))).toEqual([
      "shared_process.updated",
    ]);
    own.wakeups.close();
  });

  it("records when the answer reached the requesting agent and when it read it (T7)", async () => {
    const f = fixture();
    const own = wakeupsFor(f.core, f.worker);
    await flush();
    await own.turnEnded();
    const request = terminal(f);
    // Read before the answer: nothing to receive yet.
    f.core.getHandoff(agent(f.worker), request.id);
    f.core.resolveHandoff(f.ctx(HUMAN), { handoffId: request.id, decision: "입력했습니다" });
    await flush();
    expect(own.types()).toContain("handoff.resolved");
    // Another agent reading it is not the requester receiving it.
    f.core.getHandoff(agent(f.orchestrator), request.id);
    let receipts = f.core.getJobConversation(HUMAN, f.tags.id).handoffReceipts;
    expect(receipts).toEqual([
      {
        handoffId: request.id,
        agentSessionId: f.worker,
        deliveredAt: expect.any(String) as string,
        readAt: null,
      },
    ]);
    f.core.getHandoff(agent(f.worker), request.id);
    receipts = f.core.getJobConversation(HUMAN, f.tags.id).handoffReceipts;
    expect(receipts[0]!.readAt).toEqual(expect.any(String));
    own.wakeups.close();
  });

  it("keeps an answer across restarts and applies it once (T9)", async () => {
    const f = fixture();
    // Saved, then Naru restarts before its runtime took the turn.
    const first = wakeupsFor(f.core, f.worker, false);
    await flush();
    const request = terminal(f);
    f.core.resolveHandoff(f.ctx(HUMAN), { handoffId: request.id, decision: "입력했습니다" });
    await flush();
    expect(first.batches).toHaveLength(0);
    first.wakeups.close();

    // The next Naru delivers it.
    const second = wakeupsFor(f.core, f.worker);
    await flush();
    expect(second.types()).toContain("handoff.resolved");
    expect(second.batches.at(-1)!.resent).toBeUndefined();
    const delivered = f.core.getJobConversation(HUMAN, f.tags.id).handoffReceipts[0]!.deliveredAt;
    expect(delivered).toEqual(expect.any(String));
    second.wakeups.close();

    // Delivered, then Naru restarts before the turn ended: sent again, marked as sent before.
    const third = wakeupsFor(f.core, f.worker);
    await flush();
    expect(third.types()).toContain("handoff.resolved");
    expect(third.batches.at(-1)!.resent).toBe(true);
    expect(f.core.getJobConversation(HUMAN, f.tags.id).handoffReceipts[0]!.deliveredAt).toBe(
      delivered,
    );
    third.wakeups.close();

    // The same answer is not applied twice.
    expectCode(
      () => f.core.resolveHandoff(f.ctx(HUMAN), { handoffId: request.id, decision: "다시" }),
      "AGENT_INVALID_STATE",
    );
  });
});
