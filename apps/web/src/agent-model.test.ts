import type { AgentEvent, AgentSession, AgentTask, Handoff } from "@naru/contracts/naru-agent/v1";
import { describe, expect, it } from "vitest";
import {
  agentActivity,
  agentIdentity,
  ago,
  cleanupCandidates,
  namedAgents,
  inboxItems,
  orchestratorDeciding,
  inboxKindLabel,
  isLive,
  layoutGraph,
  presenceOf,
  projectOrchestrator,
  taskState,
  taskWaitingFor,
  timelineRows,
} from "./agent-model";
import type { AgentBoard } from "./api";

const PROJECT = "a0000000-0000-4000-8000-000000000001";
const id = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function agent(n: number, patch: Partial<AgentSession> = {}): AgentSession {
  return {
    id: id(n),
    projectId: PROJECT,
    role: "worker",
    runtime: "claude",
    runtimeSessionRef: null,
    parentAgentSessionId: null,
    native: false,
    observation: "transcript",
    conversationWriter: "orchestrator",
    humanHoldSince: null,
    status: "idle",
    paneId: null,
    launchMode: "runner",
    createdAt: `2026-10-16T01:0${n}:00.000Z`,
    updatedAt: `2026-10-16T01:0${n}:00.000Z`,
    ...patch,
  };
}

function task(n: number, patch: Partial<AgentTask> = {}): AgentTask {
  return {
    id: id(100 + n),
    projectId: PROJECT,
    planId: null,
    title: `작업 ${n}`,
    purpose: "",
    completionCriteria: [],
    status: "pending",
    priority: 0,
    assigneeAgentSessionId: null,
    originInstructionId: id(999),
    intentContractId: null,
    dependsOn: [],
    revision: 1,
    createdAt: `2026-10-16T01:1${n}:00.000Z`,
    updatedAt: `2026-10-16T01:1${n}:00.000Z`,
    ...patch,
  };
}

function handoff(patch: Partial<Handoff>): Handoff {
  return {
    id: id(500),
    projectId: PROJECT,
    kind: "product-decision",
    status: "open",
    requestedBy: { kind: "agent", agentSessionId: id(2) },
    payload: {
      reason: "분리할까요?",
      blockingTaskIds: [],
      independentWorkToContinue: [],
      options: [],
      recommendation: "분리",
      risks: [],
      preparedEnvironment: [],
      resumeCondition: "결정",
    },
    resolution: null,
    createdAt: "2026-10-16T01:30:00.000Z",
    resolvedAt: null,
    ...patch,
  };
}

const name = (projectId: string | null) => (projectId === PROJECT ? "alpha" : "전체");

describe("agent view model", () => {
  it("names agents stably by role and creation order", () => {
    const orchestrator = agent(1, { role: "project-orchestrator" });
    const first = agent(2);
    const second = agent(3);
    const all = [second, orchestrator, first];
    expect(agentIdentity(orchestrator, all, name)).toMatchObject({
      name: "alpha 오케스트레이터",
      glyph: "◆",
    });
    expect(agentIdentity(first, all, name).name).toBe("작업자 1");
    expect(agentIdentity(second, all, name).name).toBe("작업자 2");
    expect(
      agentIdentity(agent(4, { role: "main-orchestrator", projectId: null }), all, name).name,
    ).toBe("메인 오케스트레이터");
  });

  it("names an agent project-word with its role beside it (AP-D070)", () => {
    const orchestrator = agent(1, { role: "project-orchestrator", nameWord: "maple" });
    const worker = agent(2, { nameWord: "otter" });
    const all = [orchestrator, worker];
    expect(agentIdentity(orchestrator, all, name)).toMatchObject({
      name: "alpha-maple",
      role: "오케스트레이터",
      glyph: "◆",
    });
    expect(agentIdentity(worker, all, name)).toMatchObject({
      name: "alpha-otter",
      role: "작업자",
      glyph: "O",
    });
    // A word is the whole name of an agent without a project.
    expect(
      agentIdentity(
        agent(3, { role: "main-orchestrator", projectId: null, nameWord: "cedar" }),
        all,
        name,
      ).name,
    ).toBe("cedar");
    // Agents from before the names keep role and number.
    expect(agentIdentity(agent(4), [agent(4)], name)).toMatchObject({
      name: "작업자 1",
      role: "작업자",
    });
  });

  it("tells two orchestrators of one project apart and shows the lead (AP-D037, AP-D038)", () => {
    const name = () => "blog";
    const older = agent(1, { role: "project-orchestrator", updatedAt: "2026-10-16T02:00:00.000Z" });
    const newer = agent(2, { role: "project-orchestrator", updatedAt: "2026-10-16T01:30:00.000Z" });
    expect(agentIdentity(older, [older], name).name).toBe("blog 오케스트레이터");
    expect(agentIdentity(older, [older, newer], name).name).toBe("blog 오케스트레이터 1");
    expect(agentIdentity(newer, [older, newer], name).name).toBe("blog 오케스트레이터 2");
    // A cleaned-up one no longer counts.
    const retired = { ...older, retiredAt: "2026-10-16T03:00:00.000Z" };
    expect(agentIdentity(newer, [retired, newer], name).name).toBe("blog 오케스트레이터");

    expect(projectOrchestrator({ agents: [older] })?.id).toBe(older.id);
    // The one that owns the active plan, else the first; being active more recently does not move it.
    expect(projectOrchestrator({ agents: [newer, older] })?.id).toBe(older.id);
    expect(
      projectOrchestrator({ agents: [older, newer], activePlan: { ownerAgentSessionId: newer.id } })
        ?.id,
    ).toBe(newer.id);
  });

  it("puts approvals first, then stalls, decisions oldest first, intent contracts, finished jobs", () => {
    const worker = agent(2, { paneId: id(900) });
    const orchestrator = agent(3, { role: "project-orchestrator" });
    const reviewing = task(1, { status: "review" });
    const board: AgentBoard = {
      projects: [
        {
          projectId: PROJECT,
          intentContract: null,
          pendingIntentContract: {
            id: id(600),
            projectId: PROJECT,
            version: 1,
            status: "proposed",
            body: {
              principles: ["passkey"],
              allowedChoices: [],
              requireApprovalIf: [],
              forbidden: [],
            },
            sourceInstructionId: id(999),
            approvedByHandoffId: null,
            createdAt: "2026-10-16T01:00:00.000Z",
          },
          activePlan: null,
          tasks: [reviewing],
          openHandoffs: [],
          agents: [worker, orchestrator],
          processes: [],
          pendingApprovals: [
            { agentSessionId: worker.id, requestId: "r1", kind: "command", summary: "pnpm test" },
          ],
          stall: {
            stage: "person",
            since: "2026-10-16T01:50:00.000Z",
            cause: "no-review",
            taskId: reviewing.id,
            minutes: 20,
            lastProgressAt: "2026-10-16T01:30:00.000Z",
          },
        },
      ],
      globalAgents: [],
      openHandoffs: [
        handoff({ id: id(502), createdAt: "2026-10-16T01:40:00.000Z" }),
        handoff({ id: id(501), kind: "manual-test", createdAt: "2026-10-16T01:20:00.000Z" }),
      ],
      globalPendingApprovals: [],
    };
    // A finished job waiting to be completed comes last (AP-D036); an open or completed one not.
    const goal = {
      id: id(990),
      scope: { kind: "project", projectId: PROJECT },
      author: { kind: "human" },
      channel: "naru-ui",
      originUserInstructionId: null,
      supersedesId: null,
      verbatim: "태그 페이지",
      forgottenAt: null,
      createdAt: "2026-10-16T00:30:00.000Z",
    } as const;
    const doneTask = { task: task(9, { status: "done" }), reviews: {}, latestRun: null };
    const jobs = [
      { goal, projectIds: [PROJECT], delegatedAt: null, tasks: [doneTask], completedAt: null },
      {
        goal: { ...goal, id: id(991) },
        projectIds: [PROJECT],
        delegatedAt: null,
        tasks: [doneTask],
        completedAt: "2026-10-16T01:00:00.000Z",
      },
      {
        goal: { ...goal, id: id(992) },
        projectIds: [PROJECT],
        delegatedAt: null,
        tasks: [{ ...doneTask, task: task(8, { status: "running" }) }],
        completedAt: null,
      },
    ];
    const items = inboxItems(board, jobs);
    expect(items.map((item) => item.key)).toEqual([
      `approval:${worker.id}:r1`,
      `stall:${PROJECT}:2026-10-16T01:50:00.000Z`,
      `handoff:${id(501)}`,
      `handoff:${id(502)}`,
      `contract:${id(600)}`,
      `job:${id(990)}`,
    ]);
    expect(inboxKindLabel(items[5]!)).toBe("완료 확인");
    expect(items[1]).toMatchObject({ kind: "stall", task: reviewing, orchestrator });
    expect(presenceOf(worker, true)).toBe("waiting");
    expect(agentActivity(worker, "waiting", items, [])).toBe("명령 실행 승인 기다림 · pnpm test");
  });

  it("marks tasks that wait for the person and lays the graph out by dependency", () => {
    const worker = agent(2);
    const a = task(1, { status: "done" });
    const b = task(2, { status: "running", dependsOn: [a.id], assigneeAgentSessionId: worker.id });
    const c = task(3, { status: "pending", dependsOn: [a.id] });
    const d = task(4, { dependsOn: [b.id, c.id] });
    const project = {
      pendingApprovals: [{ agentSessionId: worker.id, requestId: "r", kind: "command" }],
    };
    expect(taskWaitingFor(b, project, [])).toBe("approval");
    expect(taskState(b, "approval")).toMatchObject({ key: "waiting", label: "나를 기다림 · 승인" });
    expect(
      taskWaitingFor(c, { pendingApprovals: [] }, [
        handoff({ payload: { ...handoff({}).payload, blockingTaskIds: [c.id] } }),
      ]),
    ).toBe("decision");

    const layout = layoutGraph([d, c, b, a], {
      nodeWidth: 100,
      nodeHeight: 50,
      columnGap: 20,
      rowGap: 10,
    });
    expect(layout.levels).toBe(3);
    const at = (taskId: string) => layout.nodes.find((node) => node.task.id === taskId);
    expect(at(a.id)).toMatchObject({ level: 0, x: 0 });
    expect(at(d.id)).toMatchObject({ level: 2, x: 240 });
    expect(layout.edges.map((edge) => [edge.key, edge.kind])).toEqual(
      expect.arrayContaining([
        [`${a.id}->${b.id}`, "active"],
        [`${a.id}->${c.id}`, "done"],
        [`${b.id}->${d.id}`, "wait"],
      ]),
    );
    expect(layout).toMatchObject({ width: 340, height: 110 });
  });

  it("builds who-worked-when from runtime turns, holds, questions and merges", () => {
    const worker = agent(2, { status: "active" });
    const held = agent(3, { humanHoldSince: "2026-10-16T01:50:00.000Z" });
    const assigned = task(1, {
      status: "running",
      assigneeAgentSessionId: worker.id,
      createdAt: "2026-10-16T01:00:00.000Z",
      updatedAt: "2026-10-16T01:00:00.000Z",
    });
    let seq = 0;
    const event = (
      type: AgentEvent["type"],
      at: string,
      subjectId: string,
      data: AgentEvent["data"] = {},
      actor: AgentEvent["actor"] = { kind: "system" },
    ): AgentEvent => ({
      seq: ++seq,
      id: id(700 + seq),
      type,
      projectId: PROJECT,
      actor,
      subjectId,
      correlationId: null,
      data,
      createdAt: at,
    });
    const events = [
      event("agent_session.updated", "2026-10-16T01:10:00.000Z", worker.id, { status: "active" }),
      event("agent_session.updated", "2026-10-16T01:20:00.000Z", worker.id, { status: "idle" }),
      event(
        "handoff.requested",
        "2026-10-16T01:25:00.000Z",
        id(500),
        {},
        {
          kind: "agent",
          agentSessionId: worker.id,
        },
      ),
      event("agent_session.updated", "2026-10-16T01:40:00.000Z", worker.id, { status: "active" }),
    ];
    const end = Date.parse("2026-10-16T02:00:00.000Z");
    const rows = timelineRows(events, [worker, held], [assigned], {
      start: end - 3_600_000,
      end,
    });
    const workerRow = rows.find((row) => row.agent.id === worker.id)!;
    expect(workerRow.segments).toEqual([
      {
        start: Date.parse("2026-10-16T01:10:00.000Z"),
        end: Date.parse("2026-10-16T01:20:00.000Z"),
        kind: "work",
        label: "작업 1",
      },
      { start: Date.parse("2026-10-16T01:40:00.000Z"), end, kind: "work", label: "작업 1" },
    ]);
    expect(workerRow.marks).toEqual([{ at: Date.parse("2026-10-16T01:25:00.000Z"), kind: "ask" }]);
    const heldRow = rows.find((row) => row.agent.id === held.id)!;
    expect(heldRow.segments).toEqual([
      { start: Date.parse("2026-10-16T01:50:00.000Z"), end, kind: "mine", label: "내가 직접" },
    ]);
  });

  it("treats only a running runtime as live", () => {
    expect(
      ["starting", "active", "idle"].map((status) => isLive(agent(1, { status } as never))),
    ).toEqual([true, true, true]);
    expect(
      ["stopped", "failed", "unknown"].map((status) => isLive(agent(1, { status } as never))),
    ).toEqual([false, false, false]);
  });

  it("says how long ago in a compact form", () => {
    const now = Date.parse("2026-10-16T02:00:00.000Z");
    expect(ago("2026-10-16T01:59:30.000Z", now)).toBe("방금");
    expect(ago("2026-10-16T01:48:00.000Z", now)).toBe("12분");
    expect(ago("2026-10-15T23:00:00.000Z", now)).toBe("3시간");
  });
});

describe("cleaning up agents (AP-D033)", () => {
  it("offers only agents and processes that no longer run and nobody holds", () => {
    const process = (n: number, status: "running" | "exited" | "failed", held = false) => ({
      id: id(400 + n),
      projectId: PROJECT,
      taskId: null,
      runId: null,
      agentSessionId: null,
      purpose: `dev ${n}`,
      command: "pnpm dev",
      ports: [],
      keep: "run" as const,
      paneId: null,
      humanHoldSince: held ? "2026-10-16T02:00:00.000Z" : null,
      status,
      exitCode: null,
      createdAt: "2026-10-16T01:00:00.000Z",
      updatedAt: "2026-10-16T01:00:00.000Z",
    });
    const board: AgentBoard = {
      projects: [
        {
          projectId: PROJECT,
          intentContract: null,
          pendingIntentContract: null,
          activePlan: null,
          tasks: [],
          openHandoffs: [],
          agents: [
            agent(1, { status: "unknown" }),
            agent(2, { status: "active" }),
            agent(3, { status: "stopped", humanHoldSince: "2026-10-16T02:00:00.000Z" }),
            agent(4, { status: "failed" }),
          ],
          processes: [process(1, "running"), process(2, "exited"), process(3, "failed", true)],
          pendingApprovals: [],
        },
      ],
      globalAgents: [agent(5, { role: "main-orchestrator", projectId: null, status: "idle" })],
      openHandoffs: [],
      globalPendingApprovals: [],
      retiredAgents: [agent(6, { status: "stopped", retiredAt: "2026-10-16T03:00:00.000Z" })],
    };
    const candidates = cleanupCandidates(board);
    expect(candidates.agents.map((item) => item.id)).toEqual([id(1), id(4)]);
    expect(candidates.processes.map((item) => item.id)).toEqual([id(402)]);
    // Numbers count cleaned-up agents too, so the remaining ones keep their names.
    const named = namedAgents(board);
    expect(named.map((item) => item.id)).toContain(id(6));
    expect(agentIdentity(agent(4), named, () => "alpha").name).toBe("작업자 4");
  });
});

describe("a job is not finished while its orchestrator may add the next task (AP-D047)", () => {
  const goal = {
    id: id(990),
    scope: { kind: "project", projectId: PROJECT },
    author: { kind: "human" },
    channel: "naru-ui",
    originUserInstructionId: null,
    supersedesId: null,
    verbatim: "공유 동기화를 조사해 줘",
    forgottenAt: null,
    createdAt: "2026-10-16T00:30:00.000Z",
  } as const;
  const finished = {
    goal,
    projectIds: [PROJECT],
    delegatedAt: null,
    tasks: [{ task: task(1, { status: "done" }), reviews: {}, latestRun: null }],
    completedAt: null,
  };
  const boardWith = (
    orchestrator: AgentSession,
    patch: Partial<AgentBoard["projects"][number]> = {},
  ): AgentBoard => ({
    projects: [
      {
        projectId: PROJECT,
        intentContract: null,
        pendingIntentContract: null,
        activePlan: null,
        tasks: [],
        openHandoffs: [],
        agents: [orchestrator],
        processes: [],
        pendingApprovals: [],
        ...patch,
      },
    ],
    globalAgents: [],
    openHandoffs: [],
    globalPendingApprovals: [],
  });

  it("asks for completion only once the orchestrator's turn has ended", () => {
    // The orchestrator marked the last task done and, in the same turn, may create the next one.
    const active = boardWith(agent(3, { role: "project-orchestrator", status: "active" }));
    expect(orchestratorDeciding(active, finished)).toBe(true);
    expect(inboxItems(active, [finished])).toEqual([]);
    const starting = boardWith(agent(3, { role: "project-orchestrator", status: "starting" }));
    expect(inboxItems(starting, [finished])).toEqual([]);
    const idle = boardWith(agent(3, { role: "project-orchestrator", status: "idle" }));
    expect(orchestratorDeciding(idle, finished)).toBe(false);
    expect(inboxItems(idle, [finished]).map((item) => item.key)).toEqual([`job:${id(990)}`]);
  });

  it("counts a live runtime turn, and ignores workers and cleaned-up orchestrators", () => {
    const orchestrator = agent(3, { role: "project-orchestrator", status: "idle" });
    const live = boardWith(orchestrator, {
      working: [
        {
          agentSessionId: orchestrator.id,
          turnStartedAt: "2026-10-16T01:00:00.000Z",
          activity: null,
        },
      ],
    });
    expect(orchestratorDeciding(live, finished)).toBe(true);
    expect(orchestratorDeciding(boardWith(agent(2, { status: "active" })), finished)).toBe(false);
    const retired = agent(3, {
      role: "project-orchestrator",
      status: "active",
      retiredAt: "2026-10-16T01:00:00.000Z",
    });
    expect(orchestratorDeciding(boardWith(retired), finished)).toBe(false);
  });

  it("follows the main orchestrator for a goal given everywhere", () => {
    const main = agent(4, { role: "main-orchestrator", projectId: null, status: "active" });
    const global = { ...finished, goal: { ...goal, scope: { kind: "global" } as const } };
    const board: AgentBoard = {
      ...boardWith(agent(3, { role: "project-orchestrator" })),
      globalAgents: [main],
    };
    expect(orchestratorDeciding(board, global)).toBe(true);
    expect(orchestratorDeciding(board, finished)).toBe(false);
  });
});
