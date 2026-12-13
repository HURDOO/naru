import { afterEach, describe, expect, it } from "vitest";
import type {
  Actor,
  AgentEvent,
  AgentSession,
  HandoffPayload,
} from "@naru/contracts/naru-agent/v1";
import { ROOM_LIMITS } from "@naru/contracts/naru-agent/v1/room";
import { AgentPlatformCore, AgentPlatformError } from "../src/agent-platform/core.js";
import { AGENT_TOOLS } from "../src/agent-platform/tools.js";
import { agentDown } from "../src/agent-platform/room-routes.js";
import { StallMonitor } from "../src/agent-platform/stalls.js";
import { OrchestratorWakeups, type WakeupBatch } from "../src/agent-platform/wakeups.js";
import { roleSettings } from "../src/agent-runtime/claude/agent-panes.js";
import { roleCodexArguments, roleMcpServer } from "../src/agent-runtime/codex/agent-panes.js";
import { parseNumstat } from "../src/agent-runtime/workspace.js";
import { orchestrationGuidance } from "../src/agent-runtime/orchestration-skill.js";
import { wakeupText } from "../src/agent-runtime/supervisor.js";
import { NaruRepository } from "../src/database.js";

/**
 * Rooms (AP-D087~D091), written from what happened on 2026-12-08 (AP-T36 step 2): each case names
 * the day's incident it guards against.
 */

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };
const as = (agentSessionId: string): Actor => ({ kind: "agent", agentSessionId });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** transfer and production, each with its orchestrator (cabin's and castle's roles). */
function fixture() {
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const transfer = repository.createProject("/tmp/naru-rooms-transfer", "transfer");
  const production = repository.createProject("/tmp/naru-rooms-production", "production");
  let tick = Date.parse("2026-12-08T04:00:00.000Z");
  const core = new AgentPlatformCore(repository.agentPlatform, {
    now: () => new Date((tick += 1_000)),
  });
  let ordinal = 0;
  const key = () => `73000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
  const ctx = (actor: Actor) => ({ actor, idempotencyKey: key() });
  const idle = (id: string) =>
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: id, status: "idle" });
  const register = (projectId: string, role: AgentSession["role"]) => {
    const id = core.registerAgentSession(ctx(HUMAN), {
      projectId,
      role,
      runtime: "claude",
      native: false,
      observation: "transcript",
      conversationWriter: "orchestrator",
    }).id;
    idle(id);
    return id;
  };
  const cabin = register(transfer.id, "project-orchestrator");
  const castle = register(production.id, "project-orchestrator");
  /** The person opens a room with a button: their words and the project's first worker. */
  const open = (verbatim: string, projectId = transfer.id) => {
    const room = core.openRoom(ctx(HUMAN), { projectId, verbatim });
    const worker = core.callRoomAgent(ctx(HUMAN), {
      roomId: room.id,
      projectId,
      role: "worker",
      runtime: "claude",
    });
    idle(worker.id);
    return { room, worker: worker.id };
  };
  const events: AgentEvent[] = [];
  core.subscribe((event) => events.push(event));
  const tool = (name: string) => AGENT_TOOLS.find((candidate) => candidate.name === name)!;
  return {
    repository,
    core,
    transfer,
    production,
    ctx,
    idle,
    register,
    cabin,
    castle,
    open,
    events,
    tool,
    now: () => tick,
    advance: (minutes: number) => {
      tick += minutes * 60_000;
    },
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

function payload(overrides: Partial<HandoffPayload> = {}): HandoffPayload {
  return {
    reason: "대시보드에서 이전 버전으로 롤백해 주세요",
    blockingTaskIds: [],
    independentWorkToContinue: [],
    options: [],
    recommendation: "롤백 뒤 원인을 찾을게요",
    risks: [],
    preparedEnvironment: [],
    resumeCondition: "롤백했다고 알려 주시면 이어 갈게요",
    ...overrides,
  };
}

const lastOf = (events: readonly AgentEvent[], type: AgentEvent["type"]) =>
  events.filter((event) => event.type === type).at(-1)!;

describe("returning to rooms (AP-T39)", () => {
  function returning() {
    const f = fixture();
    const working = new Set<string>();
    const approving = new Set<string>();
    const monitor = new StallMonitor({
      core: f.core,
      minutes: 10,
      now: f.now,
      working: (id) => working.has(id),
      awaitingApproval: (id) => approving.has(id),
    });
    const start = (
      { room, worker }: ReturnType<typeof f.open>,
      title: string,
      dependsOn: string[] = [],
    ) => {
      const task = f.core.createTask(f.ctx(as(worker)), {
        projectId: room.projectId,
        title,
        purpose: "",
        completionCriteria: [],
        originInstructionId: room.id,
        dependsOn,
      });
      if (dependsOn.length === 0)
        f.core.updateTask(f.ctx(as(worker)), {
          taskId: task.id,
          expectedRevision: task.revision,
          status: "running",
        });
      return task.id;
    };
    return { ...f, working, approving, monitor, start };
  }

  it("checks B when A has a question and then makes progress, with the person last in B", () => {
    const f = returning();
    const a = f.open("그래프 시안");
    const b = f.open("중복 투표 테스트");
    const taskId = f.start(b, "두 기기에서 확인");
    f.core.say(f.ctx(HUMAN), { roomId: b.room.id, to: ["all"], text: "계속해 줘" });
    f.advance(30);
    f.core.requestHandoff(f.ctx(as(a.worker)), {
      projectId: f.transfer.id,
      kind: "product-decision",
      payload: payload(),
    });
    f.working.add(a.worker);
    expect(f.monitor.tick()).toMatchObject([{ stall: { cause: "assignee-idle", taskId } }]);
    expect(f.monitor.tick()).toEqual([]);
    f.advance(11);
    expect(f.monitor.tick()).toMatchObject([{ stall: { stage: "person", taskId } }]);
    f.advance(11);
    expect(f.monitor.tick()).toEqual([]);
  });

  it("skips only the blocked subgraph, holds and approvals", () => {
    const f = returning();
    const a = f.open("투표");
    const waiting = f.start(a, "인증 결정");
    const child = f.start(a, "로그인", [waiting]);
    f.start(a, "기기 시험", [child]);
    const taskId = f.start(a, "키보드 확인");
    f.core.requestHandoff(f.ctx(as(a.worker)), {
      projectId: f.transfer.id,
      kind: "product-decision",
      payload: payload({ blockingTaskIds: [waiting] }),
    });
    f.advance(11);
    f.approving.add(a.worker);
    expect(f.monitor.tick()).toEqual([]);
    f.approving.clear();
    expect(f.monitor.tick()).toMatchObject([{ stall: { taskId } }]);
  });

  it("keeps a room worker from blocking another room on the initial or next round", () => {
    const f = returning();
    const a = f.open("고를 일");
    const b = f.open("진행할 일");
    const other = f.start(b, "별도 작업");
    const agent = as(a.worker);
    const ask = { projectId: f.transfer.id, kind: "product-decision" as const, payload: payload() };
    const crossed = payload({ blockingTaskIds: [other] });
    expectCode(
      () => f.core.requestHandoff(f.ctx(agent), { ...ask, payload: crossed }),
      "AGENT_SCOPE_DENIED",
    );
    expectCode(
      () => f.core.requestHandoff(f.ctx(agent), { ...ask, jobGoalId: b.room.id }),
      "AGENT_SCOPE_DENIED",
    );
    const open = f.core.requestHandoff(f.ctx(agent), ask);
    expectCode(
      () => f.core.updateHandoff(f.ctx(agent), { handoffId: open.id, payload: crossed }),
      "AGENT_SCOPE_DENIED",
    );
    expect(f.core.getRoomView(HUMAN, b.room.id).handoffs).toEqual([]);
  });

  it("refuses worker integration and routes a missing review to the lead and respects a held reviewer", () => {
    const f = returning();
    const a = f.open("전환 효과 유지");
    const taskId = f.start(a, "끊김 수정");
    const worker = as(a.worker);
    f.core.updateTask(f.ctx(worker), {
      taskId,
      status: "review",
      expectedRevision: f.core.getTaskDetail(HUMAN, taskId).task.revision,
    });
    const reviewer = f.core.callRoomAgent(f.ctx(worker), {
      projectId: f.transfer.id,
      taskId,
      role: "reviewer",
      runtime: "claude",
    });
    expectCode(
      () => f.tool("request_merge").run(f.core, worker, { task_id: taskId, note: "미리 요청" }),
      "AGENT_ROLE_DENIED",
    );
    f.advance(12);
    f.approving.add(reviewer.id);
    expect(f.monitor.tick()).toHaveLength(0);
    f.approving.clear();
    expect(f.monitor.tick()).toMatchObject([{ stall: { cause: "no-review", taskId } }]);
    expect(lastOf(f.events, "project.stalled").data.recipient).toBe("lead");
    expect(f.core.projectProgress(f.transfer.id).stall).toBeNull();
  });

  it("refuses a late A when the meaning changed without a draft", () => {
    const f = fixture();
    const { worker } = f.open("버튼 위치");
    const choice = (description: string) => payload({ options: [{ label: "A", description }] });
    const ask = f.core.requestHandoff(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      kind: "product-decision",
      payload: choice("위"),
    });
    f.core.updateHandoff(f.ctx(as(worker)), { handoffId: ask.id, payload: choice("아래") });
    const old = { handoffId: ask.id, decision: "A", chosenOption: "A", seenRound: 1 };
    expectCode(() => f.core.resolveHandoff(f.ctx(HUMAN), old), "AGENT_REVISION_STALE");
    expectCode(
      () => f.core.resolveHandoff(f.ctx(HUMAN), { handoffId: ask.id, decision: "A" }),
      "AGENT_REVISION_STALE",
    );
    expect(f.core.listOpenHandoffs(HUMAN, f.transfer.id)).toHaveLength(1);
    const current = { ...old, seenRound: 2 };
    expect(f.core.resolveHandoff(f.ctx(HUMAN), current).status).toBe("resolved");
  });

  it("does not repeat a nudge on restart, and only records recovery after evidence", () => {
    const f = returning();
    const a = f.open("서로 다른 두 작업");
    const taskId = f.start(a, "투표 집계");
    const other = f.start(a, "경계값");
    f.advance(11);
    expect(f.monitor.tick()).toHaveLength(2);
    const event = f.events.find((e) => e.type === "project.stalled" && e.subjectId === taskId)!;
    expect(f.core.eventConcernsAgent(event, a.worker)).toBe(true);
    expect(f.core.roomWakeLines(SYSTEM, a.worker, [event]).join(" ")).toContain(taskId);
    const resumed = new StallMonitor({
      core: new AgentPlatformCore(f.repository.agentPlatform, { now: () => new Date(f.now()) }),
      minutes: 10,
      now: f.now,
      working: () => false,
      awaitingApproval: () => false,
    });
    expect(resumed.tick()).toHaveLength(0);
    f.core.updateTask(f.ctx(as(a.worker)), {
      taskId: other,
      expectedRevision: f.core.getTaskDetail(HUMAN, other).task.revision,
      status: "review",
    });
    const history = f.core.getRoomView(HUMAN, a.room.id).recoveries!;
    expect(history.find((row) => row.taskId === taskId)?.progressedAt).toBeNull();
    const first = history.find((row) => row.taskId === other)?.progressedAt;
    expect(first).toBeTruthy();
    f.advance(2);
    f.core.publishArtifact(f.ctx(as(a.worker)), {
      taskId: other,
      kind: "test-result",
      reference: "checks",
      exitCode: 0,
    });
    expect(
      f.core.getRoomView(HUMAN, a.room.id).recoveries?.find((row) => row.taskId === other)
        ?.progressedAt,
    ).toBe(first);
    f.core.stopRoom(f.ctx(HUMAN), { roomId: a.room.id });
    f.advance(40);
    expect(resumed.tick()).toHaveLength(0);
  });

  it("only intervenes in quiet conversations for an actual missed delivery", () => {
    const f = returning();
    const a = f.open("문서");
    f.advance(30);
    expect(f.monitor.tick()).toEqual([]);
    const word = f.core.say(f.ctx(HUMAN), {
      roomId: a.room.id,
      to: ["all"],
      text: "설치 예시를 고쳐 줘",
    });
    f.advance(11);
    expect(f.monitor.tick()).toMatchObject([{ stall: { cause: "not-read", taskId: null } }]);
    f.core.recordTalkDeliveries(SYSTEM, { agentSessionId: a.worker, talkIds: [word.id] });
    f.advance(11);
    expect(f.monitor.tick()).toEqual([]);
    expect(f.core.getRoomView(HUMAN, a.room.id).recoveries?.[0]?.progressedAt).toBeTruthy();
  });

  it("carries only an explicit current project preference and never silently repurposes it", () => {
    const f = fixture();
    const input = { projectId: f.transfer.id, text: "설치 예시는 pnpm", expectedRevision: 0 };
    const ctx = f.ctx(HUMAN);
    const first = f.core.setProjectGuidance(ctx, input);
    const a = f.open("문서");
    const b = f.open("별도 프로젝트", f.production.id);
    expect(f.core.readRoom(as(a.worker), null).projectGuidance).toEqual(first);
    expect(f.core.readRoom(as(b.worker), null).projectGuidance).toBeNull();
    expect(f.core.roomWakeLines(SYSTEM, a.worker, []).join(" ")).toContain("설치 예시는 pnpm");
    expect(f.core.roomWakeLines(SYSTEM, b.worker, []).join(" ")).not.toContain("pnpm");
    expectCode(() => f.core.setProjectGuidance(f.ctx(as(a.worker)), input), "AGENT_ROLE_DENIED");
    expectCode(() => f.core.setProjectGuidance(f.ctx(HUMAN), input), "AGENT_REVISION_STALE");
    f.core.say(f.ctx(HUMAN), { roomId: a.room.id, to: ["all"], text: "왜 그렇게 했어?" });
    expect(f.core.getProjectPlace(HUMAN, f.transfer.id).guidance).toEqual(first);
    f.core.setProjectGuidance(f.ctx(HUMAN), { ...input, text: null, expectedRevision: 1 });
    expect(f.core.setProjectGuidance(ctx, input)).toEqual(first);
    expect(f.core.readRoom(as(a.worker), null).projectGuidance).toMatchObject({
      revision: 2,
      text: null,
    });
    expect(f.core.roomWakeLines(SYSTEM, a.worker, []).join(" ")).not.toContain("pnpm");
  });
});

describe("a room the person opens (AP-D087)", () => {
  it("gives the person's first words to the room's worker, not the orchestrator", () => {
    const f = fixture();
    const { room, worker } = f.open("Pi에 TURN 서버 붙여 줘. 폰끼리 P2P가 자꾸 끊겨.");
    const goalEvent = f.events.find(
      (event) => event.type === "instruction.created" && event.subjectId === room.id,
    )!;
    expect(f.core.eventConcernsAgent(goalEvent, worker)).toBe(true);
    expect(f.core.eventConcernsAgent(goalEvent, f.cabin)).toBe(false);
    expect(f.core.getDelegatedWork(as(worker)).instructions.map((each) => each.id)).toContain(
      room.id,
    );
    expect(f.core.getDelegatedWork(as(f.cabin)).instructions.map((each) => each.id)).not.toContain(
      room.id,
    );
    const lines = f.core.roomWakeLines(SYSTEM, worker, [goalEvent]);
    expect(lines.join("\n")).toContain("Pi에 TURN 서버 붙여 줘");
    expect(f.core.isRoom(room.id)).toBe(true);
  });

  it("lets the person talk to another project's worker in the room directly (12-08: words to production went through cabin)", () => {
    const f = fixture();
    const { room, worker: birch } = f.open("coturn 붙이기");
    const flint = f.core.callRoomAgent(f.ctx(as(birch)), {
      projectId: f.production.id,
      role: "worker",
      runtime: "claude",
      roleLine: "Pi에 coturn 올리기",
    });
    f.idle(flint.id);
    expect(flint.projectId).toBe(f.production.id);
    const flintName = f.core.getAgentSession(SYSTEM, flint.id).nameWord!;
    const talk = f.core.say(f.ctx(HUMAN), {
      roomId: room.id,
      to: [flintName],
      text: "flint, 5349도 열어 줘",
    });
    expect(talk.to).toEqual([flint.id]);
    // The production copy of the event wakes flint; neither orchestrator is woken by it.
    const event = f.events.filter(
      (each) => each.type === "job.message" && each.correlationId === talk.id,
    );
    const inProduction = event.find((each) => each.projectId === f.production.id)!;
    expect(inProduction).toBeDefined();
    expect(f.core.eventConcernsAgent(inProduction, flint.id)).toBe(true);
    expect(f.core.eventConcernsAgent(inProduction, f.castle)).toBe(false);
    expect(f.core.eventConcernsAgent(inProduction, f.cabin)).toBe(false);
    expect(f.core.roomWakeLines(SYSTEM, flint.id, [inProduction]).join("\n")).toContain(
      "5349도 열어 줘",
    );
    // Both orchestrators watch the room.
    const view = f.core.getRoomView(HUMAN, room.id);
    expect([...view.watcherAgentSessionIds].sort()).toEqual([f.cabin, f.castle].sort());
    // flint makes its piece in its own project, serving the room, as its own task.
    const task = f.core.createTask(f.ctx(as(flint.id)), {
      projectId: f.production.id,
      title: "coturn ansible",
      purpose: "Pi에 coturn",
      completionCriteria: [],
      originInstructionId: room.id,
    });
    expect(task.assigneeAgentSessionId).toBe(flint.id);
    expect(f.core.getRoomView(HUMAN, room.id).tasks.map((each) => each.task.id)).toContain(task.id);
  });

  it("sends a card's answer only to that room's worker (12-08: words for PWA went to coturn)", () => {
    const f = fixture();
    const pwa = f.open("PWA 배포");
    const coturn = f.open("coturn 붙이기");
    const maple = f.core.getAgentSession(SYSTEM, pwa.worker).nameWord!;
    const talk = f.core.say(f.ctx(HUMAN), {
      roomId: pwa.room.id,
      to: [maple],
      text: "롤백 눌렀어",
    });
    const event = lastOf(f.events, "job.message");
    expect(event.correlationId).toBe(talk.id);
    expect(f.core.eventConcernsAgent(event, pwa.worker)).toBe(true);
    expect(f.core.eventConcernsAgent(event, coturn.worker)).toBe(false);
    // Naming someone outside the room is refused, never sent somewhere the person did not see.
    const birch = f.core.getAgentSession(SYSTEM, coturn.worker).nameWord!;
    expectCode(
      () => f.core.say(f.ctx(HUMAN), { roomId: pwa.room.id, to: [birch], text: "배포 json 줘" }),
      "AGENT_INVALID_REFERENCE",
    );
  });

  it("shows a person-only request in its room (12-08: the rollback ask was only in the job's words)", () => {
    const f = fixture();
    const { room, worker } = f.open("PWA 배포");
    const handoff = f.core.requestHandoff(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      kind: "security-or-external",
      payload: payload(),
    });
    expect(handoff.jobGoalId).toBe(room.id);
    expect(f.core.getRoomView(HUMAN, room.id).handoffs.map((each) => each.id)).toContain(
      handoff.id,
    );
  });

  it("keeps old jobs as they were: their words go to the orchestrator", () => {
    const f = fixture();
    const goal = f.core.createHumanInstruction(f.ctx(HUMAN), {
      scope: { kind: "project", projectId: f.transfer.id },
      verbatim: "옛 방식의 일",
    });
    const event = f.events.find(
      (each) => each.type === "instruction.created" && each.subjectId === goal.id,
    )!;
    expect(f.core.eventConcernsAgent(event, f.cabin)).toBe(true);
    expect(f.core.isRoom(goal.id)).toBe(false);
  });
});

describe("words in a room (AP-D088, AP-D091)", () => {
  it("lets workers talk with each other, seen by the person, up to a limit", () => {
    const f = fixture();
    const { room, worker: birch } = f.open("coturn 붙이기");
    const flint = f.core.callRoomAgent(f.ctx(as(birch)), {
      projectId: f.production.id,
      role: "worker",
      runtime: "claude",
    }).id;
    f.idle(flint);
    const flintName = f.core.getAgentSession(SYSTEM, flint).nameWord!;
    const birchName = f.core.getAgentSession(SYSTEM, birch).nameWord!;
    for (let turn = 0; turn < ROOM_LIMITS.exchanges; turn += 1) {
      const [from, to] = turn % 2 === 0 ? [birch, flintName] : [flint, birchName];
      f.core.say(f.ctx(as(from)), { roomId: room.id, to: [to], text: `주고받기 ${turn}` });
    }
    expect(f.core.getRoomView(HUMAN, room.id).exchanges).toBe(ROOM_LIMITS.exchanges);
    expectCode(
      () => f.core.say(f.ctx(as(birch)), { roomId: room.id, to: [flintName], text: "하나 더" }),
      "AGENT_INVALID_STATE",
    );
    // Telling the person is never stopped; the person speaking starts the count again.
    f.core.say(f.ctx(as(birch)), { roomId: room.id, to: ["person"], text: "여기까지 왔어요" });
    expect(f.core.getRoomView(HUMAN, room.id)).toMatchObject({
      room: { stoppedAt: null },
      exchanges: ROOM_LIMITS.exchanges,
    });
    f.core.say(f.ctx(HUMAN), { roomId: room.id, to: ["all"], text: "계속해" });
    expect(f.core.getRoomView(HUMAN, room.id).exchanges).toBe(0);
    f.core.say(f.ctx(as(birch)), { roomId: room.id, to: [flintName], text: "다시" });
    // `all` wakes everyone in the room but the speaker.
    const all = f.core.getRoomView(HUMAN, room.id).talk.find((each) => each.text === "계속해")!;
    const event = f.events.find(
      (each) => each.correlationId === all.id && each.projectId === f.transfer.id,
    )!;
    expect(f.core.eventConcernsAgent(event, birch)).toBe(true);
    expect(f.core.eventConcernsAgent(event, f.cabin)).toBe(false);
  });

  it("shows the orchestrator's words in a room as stepping in, and its answers in the place", () => {
    const f = fixture();
    const { room, worker } = f.open("coturn 붙이기");
    const name = f.core.getAgentSession(SYSTEM, worker).nameWord!;
    const watch = f.core.say(f.ctx(as(f.cabin)), {
      roomId: room.id,
      to: [name],
      text: "transfer는 어제 TURN을 5349로 바꿨어요",
    });
    expect(watch.kind).toBe("watch");
    expect(
      f.core.getProjectPlace(HUMAN, f.transfer.id).interventions.map((each) => each.id),
    ).toContain(watch.id);
    // The person asks the orchestrator about now; it wakes at once and answers in the place.
    const asked = f.core.say(f.ctx(HUMAN), {
      roomId: null,
      projectId: f.transfer.id,
      to: ["lead"],
      text: "다음 주에 파일 미리보기 넣고 싶어",
    });
    expect(asked.to).toEqual([f.cabin]);
    const event = lastOf(f.events, "job.message");
    expect(f.core.eventConcernsAgent(event, f.cabin)).toBe(true);
    const answer = f.tool("say").run(f.core, as(f.cabin), {
      to: ["person"],
      text: "새 일로 열게요.",
      opens_room_from: asked.id,
    }) as { opensFrom: string | null; roomId: string | null };
    expect(answer.roomId).toBeNull();
    expect(answer.opensFrom).toBe(asked.id);
    // [새 일로 열기] carries the person's words over unchanged.
    const opened = f.core.openRoom(f.ctx(HUMAN), {
      projectId: f.transfer.id,
      verbatim: "ignored",
      fromTalkId: asked.id,
    });
    expect(f.core.getRoomView(HUMAN, opened.id).goal.verbatim).toBe(
      "다음 주에 파일 미리보기 넣고 싶어",
    );
  });

  it("keeps the orchestrator out of rooms' work (12-08: castle wrote ansible itself)", () => {
    const f = fixture();
    const { room } = f.open("coturn 붙이기");
    // It does not join rooms or share documents in them.
    expectCode(
      () =>
        f.core.shareRoomDocument(f.ctx(as(f.cabin)), {
          roomId: room.id,
          path: "docs/plans/x.md",
          title: "x",
        }),
      "AGENT_SCOPE_DENIED",
    );
    // It runs read-only: Claude denies its write tools, Codex is read-only and never asks.
    const settings = roleSettings("project-orchestrator", { hooks: {} }) as {
      permissions: { deny: string[] };
    };
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"]),
    );
    expect(roleSettings("worker", { hooks: {} })).toEqual({ hooks: {} });
    const args = roleCodexArguments("project-orchestrator", [
      "--sandbox",
      "workspace-write",
      "--ask-for-approval",
      "on-request",
    ]);
    expect(args).toEqual(["--sandbox", "read-only", "--ask-for-approval", "never"]);
    expect(roleCodexArguments("worker", ["--sandbox", "workspace-write"])).toEqual([
      "--sandbox",
      "workspace-write",
    ]);
    // Never asking would refuse every Naru tool call (real Codex, 2026-12-09): Naru's are approved.
    const server = { command: "node", args: ["mcp.js"] };
    expect(roleMcpServer("project-orchestrator", server)).toEqual({
      ...server,
      default_tools_approval_mode: "approve",
    });
    expect(roleMcpServer("worker", server)).toEqual(server);
  });

  it("refuses the old job tool in a room and points to `say`", () => {
    const f = fixture();
    const { room, worker } = f.open("coturn 붙이기");
    expectCode(
      () => f.core.postJobMessage(f.ctx(as(worker)), { goalId: room.id, text: "다 했어요" }),
      "AGENT_INVALID_STATE",
    );
  });
});

describe("workers in a room (AP-D089, AP-D091)", () => {
  it("lets a room's worker call workers up to the limit, then asks the person", () => {
    const f = fixture();
    const { room, worker } = f.open("파일 미리보기");
    for (let count = 1; count < ROOM_LIMITS.workers; count += 1) {
      f.idle(
        f.core.callRoomAgent(f.ctx(as(worker)), {
          projectId: f.transfer.id,
          role: "worker",
          runtime: "claude",
        }).id,
      );
    }
    // A reviewer does not count.
    f.core.callRoomAgent(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      role: "reviewer",
      runtime: "claude",
    });
    expectCode(
      () =>
        f.core.callRoomAgent(f.ctx(as(worker)), {
          projectId: f.transfer.id,
          role: "worker",
          runtime: "claude",
          why: "PDF 썸네일을 따로 맡길게요",
        }),
      "AGENT_INVALID_STATE",
    );
    const asked = f.core.getRoomView(HUMAN, room.id).room.limitAsk;
    expect(asked?.by).toBe(worker);
    expect(asked?.why).toBe("PDF 썸네일을 따로 맡길게요");
    const answer = f.core.answerWorkerLimit(f.ctx(HUMAN), { roomId: room.id, allow: true });
    expect(answer.workerLimit).toBe(ROOM_LIMITS.workers + 1);
    expect(answer.limitAsk).toBeNull();
    const woke = lastOf(f.events, "job.message");
    expect(f.core.eventConcernsAgent(woke, worker)).toBe(true);
    f.core.callRoomAgent(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      role: "worker",
      runtime: "claude",
    });
  });

  it("resumes the right channel outside a clipped tail without changing receipts or crossing rooms", () => {
    const f = fixture();
    const { room, worker } = f.open("새로고침");
    const { room: other } = f.open("다른 방");
    const first = f.core.say(f.ctx(HUMAN), { roomId: room.id, to: [worker], text: "첫 지시" });
    const place = f.core.say(f.ctx(HUMAN), {
      roomId: null,
      projectId: f.transfer.id,
      to: ["all"],
      text: "다른 대화",
    });
    const replies = Array.from({ length: 105 }, (_, n) =>
      f.core.say(f.ctx(as(worker)), {
        roomId: room.id,
        to: ["person"],
        text: "확인 " + n,
      }),
    );
    const scope = { roomId: room.id };
    const page = f.core.conversationFrom(HUMAN, first.id, scope);
    expect(page).toHaveLength(101);
    expect(page[0]).toMatchObject({
      id: first.id,
      receipts: [{ agentSessionId: worker, deliveredAt: null }],
    });
    expect(page.at(-1)?.id).toBe(replies[99]!.id);
    expect(f.core.conversationFrom(HUMAN, page.at(-1)!.id, scope).map((t) => t.id)).toEqual(
      replies.slice(99).map((t) => t.id),
    );
    expect(f.core.conversationFrom(HUMAN, place.id, { projectId: f.transfer.id })).toMatchObject([
      { id: place.id },
    ]);
    expectCode(() => f.core.conversationFrom(HUMAN, place.id, scope), "AGENT_NOT_FOUND");
    expectCode(
      () => f.core.conversationFrom(HUMAN, first.id, { roomId: other.id }),
      "AGENT_NOT_FOUND",
    );
    expectCode(() => f.core.conversationFrom(as(worker), first.id, scope), "AGENT_ROLE_DENIED");
  });

  it("gives a room's worker what only orchestrators had, and only in its room", () => {
    const f = fixture();
    const { room, worker } = f.open("쿠키 정리");
    const task = f.core.createTask(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      title: "쿠키 정리",
      purpose: "",
      completionCriteria: [],
      originInstructionId: room.id,
    });
    expect(task.assigneeAgentSessionId).toBe(worker);
    expect(f.core.authorizeWorktree(as(worker), task.id).id).toBe(task.id);
    // A worker outside rooms still cannot.
    const plain = f.register(f.transfer.id, "worker");
    expectCode(() => f.core.authorizeWorktree(as(plain), task.id), "AGENT_ROLE_DENIED");
  });
});

describe("merging a room's task (AP-D090)", () => {
  function merging() {
    const f = fixture();
    const { room, worker } = f.open("쿠키 정리");
    const task = f.core.createTask(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      title: "쿠키 정리",
      purpose: "",
      completionCriteria: [],
      originInstructionId: room.id,
    });
    f.core.recordWorktree(f.ctx(as(worker)), {
      taskId: task.id,
      worktreeProjectId: f.repository.createProject(
        "/tmp/naru-rooms-transfer-cookie",
        "transfer · cookie",
      ).id,
      branch: "naru/cookie-1234abcd",
    });
    const reviewer = f.core.callRoomAgent(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      role: "reviewer",
      runtime: "claude",
      taskId: task.id,
    }).id;
    f.idle(reviewer);
    const workProjectId = f.core.getRoomView(HUMAN, room.id).tasks[0]!.workProjectId!;
    f.core.updateTask(f.ctx(as(worker)), {
      taskId: task.id,
      expectedRevision: task.revision,
      status: "review",
    });
    const pair = {
      headCommit: "abc1234def5678".padEnd(40, "0"),
      targetBranch: "main",
      targetCommit: "5".repeat(40),
    };
    const prepare = (requestId: string | null = null, headCommit = pair.headCommit) =>
      f.core.requestMerge(f.ctx(HUMAN), {
        workProjectId,
        pair: { ...pair, headCommit },
        requestId,
        fileDigests: [],
      });
    const intentVersion = f.core.readRoom(as(reviewer), room.id).tasks[0]!.intentVersion;
    for (const kind of ["correctness", "intent"] as const) {
      f.core.submitReview(f.ctx(as(reviewer)), {
        reviewedCommit: "abc1234def5678".padEnd(40, "0"),
        intentVersion,
        taskId: task.id,
        kind,
        verdict: "pass",
        findings: "ok",
      });
    }
    return { ...f, room, worker, task, reviewer, intentVersion, prepare, workProjectId, pair };
  }

  it("finishes reviewed work in place and keeps the worktree after closing the room", () => {
    const f = merging();
    const { core, room, ctx, worker, task } = f;
    expect(core.getRoomView(HUMAN, room.id).mergeRequests).toEqual([]);
    expect(core.getTaskDetail(HUMAN, task.id).task.status).toBe("done");
    expectCode(
      () =>
        core.requestMerge(ctx(as(worker)), {
          pair: f.pair,
          workProjectId: f.workProjectId,
          requestId: null,
          fileDigests: [],
        }),
      "AGENT_ROLE_DENIED",
    );
    core.publishArtifact(ctx(as(worker)), {
      taskId: task.id,
      kind: "commit",
      reference: f.pair.headCommit,
    });
    expect(core.jobCompletionPlan(HUMAN, room.id)).toMatchObject({
      openTasks: 0,
      worktrees: [{ mergeCommit: null }],
    });
    core.completeJob(ctx(HUMAN), { goalId: room.id, retireAgentSessionIds: [] });
    expect(core.roomBranches(HUMAN)).toMatchObject([
      { completed: true, merged: false, request: null, branch: "naru/cookie-1234abcd" },
    ]);
    expectCode(() => f.prepare(), "AGENT_INVALID_STATE");
    expectCode(() => core.roomBranches(as(worker)), "AGENT_ROLE_DENIED");
    const completedAt = core.getRoomView(HUMAN, room.id).completedAt!;
    const afterClose = (roomCompletedAt: string) =>
      core.requestMerge(ctx(HUMAN), {
        pair: f.pair,
        workProjectId: f.workProjectId,
        roomCompletedAt,
        requestId: null,
        fileDigests: [],
      });
    expectCode(() => afterClose("2020-01-01T00:00:00.000Z"), "AGENT_REVISION_STALE");
    const request = afterClose(completedAt);
    core.answerMerge(ctx(as(f.cabin)), { requestId: request.id, as: "lead", approve: true });
    expect(core.mergeGate(HUMAN, task.id).reasons).toEqual(["missing-person-approval"]);
    expect(core.getRoomView(HUMAN, room.id).completedAt).toBe(completedAt);
    core.reopenJob(ctx(HUMAN), { goalId: room.id, verbatim: "이어서 확인해 줘" });
    const next = core.getRoomView(HUMAN, room.id);
    expect(next.talk.at(-1)).toMatchObject({
      kind: "say",
      text: "이어서 확인해 줘",
      to: [worker],
      receipts: [{ agentSessionId: worker, deliveredAt: null }],
    });
    expect(core.mergeGate(HUMAN, task.id).reasons).toContain("stale-intent-instructions");
    expectCode(
      () => core.answerMerge(ctx(HUMAN), { requestId: request.id, as: "person", approve: true }),
      "AGENT_REVISION_STALE",
    );
  });

  it("points the orchestrator and the worker to a reviewer instead of the person (12-11: the worker asked the person for a review-only agent)", () => {
    const f = fixture();
    const { room, worker } = f.open("쿠키 정리");
    const task = f.core.createTask(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      title: "쿠키 정리",
      purpose: "",
      completionCriteria: [],
      originInstructionId: room.id,
    });
    for (const actor of [f.cabin, worker]) {
      let caught: unknown;
      try {
        f.core.submitReview(f.ctx(as(actor)), {
          taskId: task.id,
          kind: "correctness",
          verdict: "pass",
          findings: "ok",
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AgentPlatformError);
      expect((caught as AgentPlatformError).code).toBe("AGENT_ROLE_DENIED");
      expect((caught as AgentPlatformError).message).toContain("update_task");
    }
    // A room at its worker limit still gets its reviewer without asking the person.
    for (let i = 1; i < ROOM_LIMITS.workers; i += 1) {
      f.core.callRoomAgent(f.ctx(as(worker)), {
        projectId: f.transfer.id,
        role: "worker",
        runtime: "claude",
      });
    }
    const reviewer = f.core.callRoomAgent(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      role: "reviewer",
      runtime: "claude",
      taskId: task.id,
    });
    expect(reviewer.role).toBe("reviewer");
    expect(f.core.listOpenHandoffs(HUMAN, f.transfer.id)).toEqual([]);
    // The guidance says who calls reviewers, and that the orchestrator does not review.
    expect(orchestrationGuidance("worker", "")).toContain("only\n  reviewers give them");
    // Codex keeps to "no new agents unless the person asks" (2026-12-11): Naru calls the reviewer.
    expect(orchestrationGuidance("worker", "")).toContain("Naru then calls a reviewer");
    expect(orchestrationGuidance("project-orchestrator", "")).toContain(
      "You do not review a room's work",
    );
  });

  it("blocks intent findings and invalidates both reviews and approvals after human input changes", () => {
    const f = merging();
    const { core, task, room, reviewer, ctx, intentVersion } = f;
    const headCommit = "abc1234def5678".padEnd(40, "0");
    const request = f.prepare();
    core.answerMerge(ctx(HUMAN), { requestId: request.id, as: "person", approve: true });
    core.answerMerge(ctx(as(f.cabin)), { requestId: request.id, as: "lead", approve: true });
    expect(core.mergeGate(HUMAN, task.id).open).toBe(true);
    const review = {
      taskId: task.id,
      kind: "intent" as const,
      findings: "전환 효과를 삭제했어요",
      reviewedCommit: headCommit,
      intentVersion,
    };
    core.submitReview(ctx(as(reviewer)), { ...review, verdict: "needs-changes" });
    expect(core.mergeGate(HUMAN, task.id).reasons).toContain("intent-review-needs-changes");
    expectCode(() => core.authorizeMerge(HUMAN, task.id), "AGENT_INVALID_STATE");
    core.say(ctx(HUMAN), {
      roomId: room.id,
      to: ["all"],
      text: "효과를 유지하면서 끊김을 고쳐 주세요",
    });
    expectCode(
      () => core.submitReview(ctx(as(reviewer)), { ...review, verdict: "pass" }),
      "AGENT_REVISION_STALE",
    );
    const current = core.readRoom(as(reviewer), null).tasks[0]!.intentVersion;
    for (const kind of ["intent", "correctness"] as const) {
      core.submitReview(ctx(as(reviewer)), {
        ...review,
        kind,
        intentVersion: current,
        verdict: "pass",
        findings: "새 요구 확인",
      });
    }
    expect(core.mergeGate(HUMAN, task.id).reasons).toContain("stale-merge-instructions");
    expectCode(
      () => core.answerMerge(ctx(HUMAN), { requestId: request.id, as: "person", approve: true }),
      "AGENT_REVISION_STALE",
    );
  });

  it("needs the person's approval and the orchestrator's OK for the commit asked", () => {
    const f = merging();
    expect(f.core.mergeGate(HUMAN, f.task.id).reasons).toEqual(["no-merge-request"]);
    const request = f.prepare();
    expect(f.core.mergeGate(HUMAN, f.task.id).reasons).toEqual([
      "missing-person-approval",
      "missing-lead-ok",
    ]);
    // The ask wakes the orchestrator at once.
    expect(f.core.eventConcernsAgent(lastOf(f.events, "job.message"), f.cabin)).toBe(true);
    f.core.answerMerge(f.ctx(HUMAN), { requestId: request.id, as: "person", approve: true });
    expect(f.core.eventConcernsAgent(lastOf(f.events, "job.message"), f.worker)).toBe(false);
    // Another project's orchestrator cannot answer; this project's does, with the tool.
    expectCode(
      () =>
        f.core.answerMerge(f.ctx(as(f.castle)), {
          requestId: request.id,
          as: "lead",
          approve: true,
        }),
      "AGENT_ROLE_DENIED",
    );
    f.tool("answer_merge").run(f.core, as(f.cabin), { request_id: request.id, ok: true });
    expect(f.core.mergeGate(HUMAN, f.task.id)).toEqual({ open: true, reasons: [] });
    expectCode(() => f.core.authorizeMerge(as(f.worker), f.task.id), "AGENT_ROLE_DENIED");
    expect(f.core.authorizeMerge(HUMAN, f.task.id).branch).toBe("naru/cookie-1234abcd");
    // Only the approved commit merges; a new commit needs a new ask.
    expectCode(() => f.core.assertMergeHead(f.task.id, "fff0000"), "AGENT_INVALID_STATE");
    f.core.assertMergeHead(f.task.id, "abc1234def5678".padEnd(40, "0"));
    f.core.recordMerge(f.ctx(HUMAN), {
      taskId: f.task.id,
      commit: "0123456789ab",
      summary: "merged",
    });
    const view = f.core.getRoomView(HUMAN, f.room.id);
    expect(view.mergeRequests.at(-1)?.status).toBe("merged");
    expect(view.tasks[0]?.task.status).toBe("done");
  });

  it("rejects late approval and a proxy override during a lead hold, then reuses the same ask", () => {
    const f = merging();
    const request = f.prepare();
    const answer = (approve: boolean) =>
      f.core.answerMerge(f.ctx(as(f.cabin)), {
        requestId: request.id,
        as: "lead",
        approve,
        note: approve ? "검토 완료" : "다른 작업 대기",
      });
    answer(true);
    answer(false);
    for (const role of ["person", "lead"] as const) {
      expectCode(
        () =>
          f.core.answerMerge(f.ctx(HUMAN), {
            requestId: request.id,
            as: role,
            approve: true,
          }),
        "AGENT_INVALID_STATE",
      );
    }
    const held = f.core.getRoomView(HUMAN, f.room.id);
    expect(held.mergeRequests).toMatchObject([
      { id: request.id, lead: "wait", person: null, leadNote: "다른 작업 대기" },
    ]);
    expect(f.core.mergeGate(HUMAN, f.task.id).reasons).toEqual([
      "missing-person-approval",
      "lead-wait",
    ]);
    expectCode(() => f.core.authorizeMerge(HUMAN, f.task.id), "AGENT_INVALID_STATE");
    expectCode(() => f.prepare(request.id), "AGENT_INVALID_STATE");
    answer(true);
    expect(f.core.mergeGate(HUMAN, f.task.id).reasons).toEqual(["missing-person-approval"]);
    f.core.answerMerge(f.ctx(HUMAN), { requestId: request.id, as: "person", approve: true });
    expect(f.core.mergeGate(HUMAN, f.task.id).open).toBe(true);
  });

  it("settles old review-only work on close, without writing on read or assuming mismatched commits passed", () => {
    const restoreReview = () => {
      const f = merging();
      const current = f.core.getTaskDetail(HUMAN, f.task.id).task;
      f.repository.agentPlatform.updateTask(
        { ...current, status: "review", revision: current.revision + 1 },
        current.revision,
      );
      return f;
    };
    const f = restoreReview();
    expect(f.core.jobCompletionPlan(HUMAN, f.room.id)).toMatchObject({
      openTasks: 0,
      worktrees: [{ mergeCommit: null }],
    });
    expect(f.core.getTaskDetail(HUMAN, f.task.id).task.status).toBe("review");
    f.core.completeJob(f.ctx(HUMAN), { goalId: f.room.id, retireAgentSessionIds: [] });
    expect(f.core.getTaskDetail(HUMAN, f.task.id).task.status).toBe("done");
    expect(f.core.getRoomView(HUMAN, f.room.id).mergeRequests).toEqual([]);

    const changed = restoreReview();
    changed.core.submitReview(changed.ctx(as(changed.reviewer)), {
      taskId: changed.task.id,
      kind: "intent",
      findings: "다른 변경",
      verdict: "pass",
      reviewedCommit: "a".repeat(40),
      intentVersion: changed.intentVersion,
    });
    expect(changed.core.jobCompletionPlan(HUMAN, changed.room.id).openTasks).toBe(1);
    expectCode(
      () =>
        changed.core.completeJob(changed.ctx(HUMAN), {
          goalId: changed.room.id,
          retireAgentSessionIds: [],
        }),
      "AGENT_INVALID_STATE",
    );
  });

  it("carries a lead hold to a newly selected archive without granting a proxy override", () => {
    const f = merging();
    const old = f.prepare();
    const answer = (id: string, approve: boolean) =>
      f.core.answerMerge(f.ctx(as(f.cabin)), { requestId: id, as: "lead", approve });
    answer(old.id, false);
    f.core.completeJob(f.ctx(HUMAN), { goalId: f.room.id, retireAgentSessionIds: [] });
    const roomCompletedAt = f.core.getRoomView(HUMAN, f.room.id).completedAt!;
    const archived = f.core.requestMerge(f.ctx(HUMAN), {
      pair: f.pair,
      workProjectId: f.workProjectId,
      roomCompletedAt,
      requestId: old.id,
      fileDigests: [],
    });
    expect(archived).toMatchObject({ lead: "wait", leadBy: f.cabin, person: null });
    expectCode(() => answer(old.id, true), "AGENT_INVALID_STATE");
    expectCode(
      () => f.core.answerMerge(f.ctx(HUMAN), { requestId: archived.id, as: "lead", approve: true }),
      "AGENT_INVALID_STATE",
    );
    answer(archived.id, true);
    expect(f.core.mergeGate(HUMAN, f.task.id).reasons).toEqual(["missing-person-approval"]);
  });

  it("cannot inherit pre-map approvals even when both old answers and reviews agree", () => {
    const f = merging();
    const old = {
      id: f.ctx(HUMAN).idempotencyKey,
      taskId: f.task.id,
      roomId: f.room.id,
      requestedBy: f.worker,
      headCommit: f.pair.headCommit,
      note: f.task.title,
      intentVersion: f.intentVersion,
      person: "approved",
      personAt: f.task.createdAt,
      lead: "ok",
      leadBy: f.cabin,
      leadNote: null,
      leadAt: f.task.createdAt,
      status: "open",
      createdAt: f.task.createdAt,
      closedAt: null,
    } as const;
    f.repository.agentPlatform.rooms.insertMergeRequest(old);
    expect(f.core.mergeGate(HUMAN, f.task.id).reasons).toEqual(["missing-worktree-selection"]);
    expectCode(() => f.core.authorizeMerge(HUMAN, f.task.id), "AGENT_INVALID_STATE");
    expect(f.prepare(old.id)).toMatchObject({
      lead: null,
      person: null,
      workProjectId: f.workProjectId,
    });
  });

  it("lets the person answer for an orchestrator that is down, and a decline keeps it closed", () => {
    const f = merging();
    const request = f.prepare();
    f.core.answerMerge(f.ctx(HUMAN), { requestId: request.id, as: "lead", approve: true });
    expectCode(
      () => f.core.answerMerge(f.ctx(HUMAN), { requestId: request.id, as: "lead", approve: true }),
      "AGENT_INVALID_STATE",
    );
    f.core.answerMerge(f.ctx(HUMAN), { requestId: request.id, as: "person", approve: false });
    expect(f.core.mergeGate(HUMAN, f.task.id).reasons).toEqual(["person-declined"]);
    // A declined request remains separate until the person asks again on a reviewed pair.
    expectCode(() => f.prepare(request.id, "beef123".padEnd(40, "0")), "AGENT_REVISION_STALE");
    const fresh = f.prepare(request.id);
    expect(fresh.id).not.toEqual(request.id);
    expect(f.core.mergeGate(HUMAN, f.task.id).reasons).toEqual([
      "missing-person-approval",
      "missing-lead-ok",
    ]);
  });
});

describe("stopping (AP-D091)", () => {
  it("stops a whole room, and the person's next words lift it", () => {
    const f = fixture();
    const { room, worker } = f.open("coturn 붙이기");
    const flint = f.core.callRoomAgent(f.ctx(as(worker)), {
      projectId: f.production.id,
      role: "worker",
      runtime: "claude",
    }).id;
    f.idle(flint);
    const result = f.core.stopRoom(f.ctx(HUMAN), { roomId: room.id });
    expect([...result.agentSessionIds].sort()).toEqual([worker, flint].sort());
    expect(f.core.getRoomView(HUMAN, room.id).room.stoppedAt).not.toBeNull();
    const name = f.core.getAgentSession(SYSTEM, worker).nameWord!;
    f.core.say(f.ctx(HUMAN), { roomId: room.id, to: [name], text: "다시 해 보자" });
    expect(f.core.getRoomView(HUMAN, room.id).room.stoppedAt).toBeNull();
  });

  it("stops a whole project, its orchestrator too", () => {
    const f = fixture();
    const { worker } = f.open("coturn 붙이기");
    const result = f.core.stopProject(f.ctx(HUMAN), { projectId: f.transfer.id });
    expect([...result.agentSessionIds].sort()).toEqual([f.cabin, worker].sort());
  });
});

describe("the orchestrator's wakeups (AP-D091)", () => {
  it("lets workers talk without polling the lead, then delivers a named escalation", async () => {
    const f = fixture();
    const batches: WakeupBatch[] = [];
    const wakeups = new OrchestratorWakeups(
      f.core,
      {
        deliver: (batch) => {
          batches.push(batch);
          return Promise.resolve();
        },
      },
      { minIntervalMs: 0 },
    );
    cleanups.push(() => wakeups.close());
    wakeups.register(f.cabin);
    await flush();
    wakeups.turnCompleted(f.cabin);
    await flush();
    const start = batches.length;
    const { worker, room } = f.open("기록");
    f.core.say(f.ctx(as(worker)), { roomId: room.id, to: ["person"], text: "계획" });
    await flush();
    expect(batches).toHaveLength(start);
    f.core.say(f.ctx(as(worker)), {
      roomId: room.id,
      to: [f.core.getAgentSession(SYSTEM, f.cabin).nameWord!],
      text: "다른 방과 겹칩니다",
    });
    await flush();
    expect(batches).toHaveLength(start + 1);
    expect(batches.at(-1)?.events).toHaveLength(1);
  });
  it("hears rooms' goings-on in batches and what is for it at once", async () => {
    const f = fixture();
    const clock = { value: 10_000_000 };
    const timers: (() => void)[] = [];
    const batches: WakeupBatch[] = [];
    const wakeups = new OrchestratorWakeups(
      f.core,
      {
        deliver: (batch) => {
          batches.push(batch);
          return Promise.resolve();
        },
      },
      {
        now: () => clock.value,
        watchIntervalMs: 90_000,
        maxWatchTurnsPerHour: 12,
        setTimer: (callback) => {
          timers.push(callback);
          return { cancel: () => undefined };
        },
      },
    );
    cleanups.push(() => wakeups.close());
    const settle = async () => {
      for (let round = 0; round < 5; round += 1) {
        await flush();
        clock.value += 10_000;
        wakeups.turnCompleted(f.cabin);
      }
      await flush();
    };
    wakeups.register(f.cabin);
    await settle();
    const start = batches.length;

    // A room opening is watched; the first such batch goes.
    const { room, worker } = f.open("쿠키 정리");
    await flush();
    expect(batches.length).toBe(start + 1);
    expect(batches.at(-1)!.events.map((event) => event.type)).toEqual(["instruction.created"]);
    clock.value += 10_000;
    wakeups.turnCompleted(f.cabin);
    await flush();

    // Within 90 seconds of that turn, the room's goings-on wait for a timer.
    f.core.say(f.ctx(as(worker)), { roomId: room.id, to: ["person"], text: "계획이에요" });
    await flush();
    expect(batches.length).toBe(start + 1);
    expect(timers.length).toBeGreaterThan(0);

    // Words for it come at once, with what waited.
    const name = f.core.getAgentSession(SYSTEM, f.cabin).nameWord!;
    f.core.say(f.ctx(as(worker)), { roomId: room.id, to: [name], text: "합쳐도 될까요?" });
    await flush();
    expect(batches.length).toBe(start + 2);
    const last = batches.at(-1)!;
    // The worker joining, its words to the person, and its words to the orchestrator.
    expect(last.events.filter((event) => event.type === "job.message")).toHaveLength(3);
    const text = wakeupText(last, f.core.roomWakeLines(SYSTEM, f.cabin, last.events));
    expect(text).toContain("합쳐도 될까요?");
    expect(text).not.toContain("계획이에요");

    // After the interval, watched words go on their own.
    clock.value += 10_000;
    wakeups.turnCompleted(f.cabin);
    await flush();
    f.core.say(f.ctx(as(worker)), { roomId: room.id, to: ["person"], text: "만들었어요" });
    await flush();
    expect(batches.length).toBe(start + 2);
    clock.value += 90_000;
    for (const timer of timers.splice(0)) timer();
    await flush();
    expect(batches.length).toBe(start + 3);
  });
});

describe("a room's changes", () => {
  it("reads git's numstat, binary files without counts", () => {
    expect(parseNumstat("6\t2\tconfig/turn.ts\n-\t-\tlogo.png\n\n")).toEqual([
      { path: "config/turn.ts", added: 6, removed: 2 },
      { path: "logo.png", added: null, removed: null },
    ]);
  });
});

describe("the person's words wait for a busy worker (AP-D095)", () => {
  // 2026-12-09: pearl was 6 minutes into a turn when the person asked about Go연세; its next line
  // was still the earlier work, read as an off-topic answer. The words waited, unseen.
  it("shows them waiting until a turn carries them, after what the worker said meanwhile", async () => {
    const f = fixture();
    const { room, worker } = f.open("원곡 조사 더 해봐");
    let busy = true;
    const timers: (() => void)[] = [];
    const delivered: WakeupBatch[] = [];
    const wakeups = new OrchestratorWakeups(
      f.core,
      {
        deliver: (batch) => {
          delivered.push(batch);
          return Promise.resolve();
        },
        ready: () => !busy,
      },
      {
        setTimer: (callback) => {
          timers.push(callback);
          return { cancel: () => undefined };
        },
      },
    );
    cleanups.push(() => wakeups.close());
    wakeups.register(worker);
    await flush();

    const asked = f.core.say(f.ctx(HUMAN), {
      roomId: room.id,
      to: [worker],
      text: "Go연세랑도 연결되겠다",
    });
    const meanwhile = f.core.say(f.ctx(as(worker)), {
      roomId: room.id,
      to: ["person"],
      text: "음원을 대조하는 중이에요",
    });
    const waiting = f.core.getRoomView(HUMAN, room.id).talk;
    expect(waiting.find((talk) => talk.id === asked.id)?.receipts).toEqual([
      { agentSessionId: worker, deliveredAt: null },
    ]);
    // An agent's words carry no receipts.
    expect(waiting.find((talk) => talk.id === meanwhile.id)?.receipts).toBeUndefined();
    expect(delivered).toEqual([]);

    // The running turn ends; the next one carries the person's words.
    busy = false;
    for (const run of timers.splice(0)) run();
    await flush();
    expect(delivered.length).toBeGreaterThan(0);
    const taken = f.core.getRoomView(HUMAN, room.id).talk.find((talk) => talk.id === asked.id)
      ?.receipts?.[0];
    expect(taken?.agentSessionId).toBe(worker);
    expect(taken?.deliveredAt).not.toBeNull();
    expect(taken!.deliveredAt! > meanwhile.createdAt).toBe(true);

    // Words for everyone wait for each member; the place's words for its orchestrator.
    const all = f.core.say(f.ctx(HUMAN), { roomId: room.id, to: ["all"], text: "다들 잠깐" });
    expect(
      f.core.getRoomView(HUMAN, room.id).talk.find((talk) => talk.id === all.id)?.receipts,
    ).toEqual([{ agentSessionId: worker, deliveredAt: null }]);
    const place = f.core.say(f.ctx(HUMAN), {
      roomId: null,
      projectId: f.transfer.id,
      to: ["lead"],
      text: "지금 어디까지 왔어?",
    });
    expect(
      f.core.getProjectPlace(HUMAN, f.transfer.id).talk.find((talk) => talk.id === place.id)
        ?.receipts,
    ).toEqual([{ agentSessionId: f.cabin, deliveredAt: null }]);
  });
});

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("starting a room's agent again (2026-12-11)", () => {
  it("counts an agent still starting a minute after its launch as down, so words start it again", () => {
    const agent = {
      retiredAt: null,
      native: false,
      runtime: "codex",
      status: "starting",
      updatedAt: "2026-12-11T09:00:00.000Z",
    } as unknown as AgentSession;
    const at = (iso: string) => Date.parse(iso);
    expect(agentDown(agent, at("2026-12-11T09:00:30.000Z"))).toBe(false);
    expect(agentDown(agent, at("2026-12-11T09:01:01.000Z"))).toBe(true);
    expect(agentDown({ ...agent, status: "failed" }, at("2026-12-11T09:00:01.000Z"))).toBe(true);
    expect(agentDown({ ...agent, status: "active" }, at("2026-12-11T10:00:00.000Z"))).toBe(false);
    expect(agentDown({ ...agent, native: true, status: "failed" }, 0)).toBe(false);
  });
});

describe("a room worker's own worktree (2026-12-11)", () => {
  it("makes the worktree the worker's work place, but keeps the place its conversation began in", () => {
    const f = fixture();
    const { room, worker } = f.open("그래프 두 안");
    const task = f.core.createTask(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      title: "그래프 두 안",
      purpose: "",
      completionCriteria: [],
      originInstructionId: room.id,
    });
    const worktree = f.repository.createProject(
      "/tmp/naru-rooms-transfer-chart",
      "transfer · chart",
    );
    f.core.recordWorktree(f.ctx(as(worker)), {
      taskId: task.id,
      worktreeProjectId: worktree.id,
      branch: "naru/chart-1234abcd",
    });
    f.core.updateTask(f.ctx(as(worker)), {
      taskId: task.id,
      expectedRevision: f.core.getTaskDetail(HUMAN, task.id).task.revision,
      status: "running",
    });
    // Drafts, previews and requests name the worktree (a request's draft_seq was not found).
    expect(f.core.agentWorkPlace(worker)).toBe(worktree.id);
    // The session still starts where its Codex conversation began: a restart that moved it to
    // the worktree died on every resume (2026-12-11, the demo seed's workers).
    expect(f.core.getAgentSession(HUMAN, worker).workProjectId ?? null).toBeNull();
    // A request may show a draft of that worktree (12-11: "not one of your work place's drafts").
    const draft = f.core.recordDraft(SYSTEM, {
      workProjectId: worktree.id,
      seq: 1,
      ref: "refs/naru/drafts/1",
      commit: "c".repeat(40),
      tree: "t".repeat(40),
      head: null,
      picture: "none",
      agentSessionId: worker,
    });
    const asked = f.core.requestHandoff(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      kind: "security-or-external",
      payload: payload(),
      draftId: draft.id,
    });
    expect(asked.draftId).toBe(draft.id);
  });

  it("calls a room task's reviewer when the worker moves it to review (12-11: Codex would not start one unasked)", () => {
    const f = fixture();
    const { room, worker } = f.open("README 메모");
    const task = f.core.createTask(f.ctx(as(worker)), {
      projectId: f.transfer.id,
      title: "README 메모",
      purpose: "",
      completionCriteria: [],
      originInstructionId: room.id,
    });
    const move = (status: "running" | "review") => {
      f.core.updateTask(f.ctx(as(worker)), {
        taskId: task.id,
        expectedRevision: f.core.getTaskDetail(HUMAN, task.id).task.revision,
        status,
      });
      return f.events.filter((event) => event.type === "task.updated").at(-1)!;
    };
    expect(f.core.roomReviewFor(move("running"))).toBeNull();
    const need = f.core.roomReviewFor(move("review"));
    expect(need).toMatchObject({ roomId: room.id, taskId: task.id, runtime: "claude" });
    expect(need?.reviewer).toBeNull();
    const reviewer = f.core.callRoomAgent(f.ctx(SYSTEM), {
      roomId: room.id,
      projectId: f.transfer.id,
      role: "reviewer",
      runtime: need!.runtime,
      taskId: task.id,
    });
    // Nobody called it, so Naru tells it what to review.
    const told = f.events.filter(
      (event) => event.type === "job.message" && f.core.eventConcernsAgent(event, reviewer.id),
    );
    expect(f.core.roomWakeLines(SYSTEM, reviewer.id, told).join("\n")).toContain(
      `review task ${task.id}`,
    );
    // Back to running and to review again: the reviewer there is told, no second one.
    move("running");
    const again = f.core.roomReviewFor(move("review"));
    expect(again?.reviewer).toBe(reviewer.id);
    const before = told.length;
    f.core.remindRoomReviewer(f.ctx(SYSTEM), {
      roomId: room.id,
      reviewer: reviewer.id,
      taskId: task.id,
    });
    expect(
      f.events.filter(
        (event) => event.type === "job.message" && f.core.eventConcernsAgent(event, reviewer.id),
      ).length,
    ).toBe(before + 1);
  });
});
