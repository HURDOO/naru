import { describe, expect, it } from "vitest";
import type { AgentSession, Handoff, Instruction } from "@naru/contracts/naru-agent/v1";
import { ROOM_LIMITS, type RoomView, type Talk } from "@naru/contracts/naru-agent/v1/room";
import {
  defaultRecipient,
  foldedRooms,
  handTag,
  noteText,
  placementKey,
  requestDetails,
  roomName,
  roomTurn,
  roomTurns,
  stageSteps,
  talkHeader,
  talkPlacement,
} from "./stream-model";
import { blockedSteps, cardKey, decisionKey, describeChange, returnEvents } from "./return-model";

const BIRCH = "00000000-0000-4000-8000-00000000000b";
const FLINT = "00000000-0000-4000-8000-00000000000f";
const CABIN = "00000000-0000-4000-8000-00000000000c";
const ROOM = "00000000-0000-4000-8000-0000000000aa";
const PROJECT = "00000000-0000-4000-8000-0000000000a1";

let seq = 0;
const at = (minute: number) => `2026-12-08T13:${String(minute).padStart(2, "0")}:00.000Z`;

function agent(id: string, word: string, role: AgentSession["role"] = "worker"): AgentSession {
  return {
    id,
    projectId: PROJECT,
    role,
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
    nameWord: word,
    createdAt: at(0),
    updatedAt: at(0),
  };
}

function talk(
  author: string | null,
  to: string[],
  text: string,
  minute: number,
  kind: Talk["kind"] = "say",
): Talk {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    projectId: PROJECT,
    roomId: ROOM,
    authorAgentSessionId: author,
    to,
    kind,
    text,
    opensFrom: null,
    createdAt: at(minute),
  };
}

function room(overrides: Partial<RoomView> = {}): RoomView {
  return {
    room: {
      id: ROOM,
      projectId: PROJECT,
      title: null,
      stage: null,
      workerLimit: 3,
      limitAsk: null,
      stoppedAt: null,
      createdAt: at(38),
    },
    goal: {
      id: ROOM,
      verbatim: "Pi에 TURN 서버 붙여 줘. 폰끼리 P2P가 자꾸 끊겨.\n자세히는…",
      createdAt: at(38),
    } as Instruction,
    completedAt: null,
    stage: "talk",
    members: [
      { agentSessionId: BIRCH, calledBy: null, joinedAt: at(38) },
      { agentSessionId: FLINT, calledBy: BIRCH, joinedAt: at(41) },
    ],
    agents: [
      agent(BIRCH, "birch"),
      agent(FLINT, "flint"),
      agent(CABIN, "cabin", "project-orchestrator"),
    ],
    watcherAgentSessionIds: [CABIN],
    talk: [],
    earlier: false,
    tasks: [],
    documents: [],
    mergeRequests: [],
    handoffs: [],
    exchanges: 0,
    ...overrides,
  };
}

const nameOf = (id: string) => (id === BIRCH ? "birch" : id === FLINT ? "flint" : "cabin");
const idle = () => false;

describe("the stream (AP-D092)", () => {
  it("names a room by its worker's title, else the first line of the person's words", () => {
    expect(roomName(room())).toBe("Pi에 TURN 서버 붙여 줘. 폰끼리 P2P가 자꾸 끊겨.");
    expect(roomName(room({ room: { ...room().room, title: "coturn 붙이기" } }))).toBe(
      "coturn 붙이기",
    );
  });

  it("makes a room the person's turn when its agents rest after words to the person", () => {
    const report = talk(FLINT, ["person"], "적용 직전이에요.", 54);
    const view = room({ talk: [talk(null, [BIRCH], "Pi에 TURN", 38), report] });
    const turn = roomTurn(view, idle)!;
    expect(turn.turn.kind).toBe("report");
    expect(turn.speaker).toBe(FLINT);
    expect(turn.here).toBe(true);
    // Not while an agent of the room still works, nor after the person answered.
    expect(roomTurn(view, (id) => id === BIRCH)).toBeNull();
    expect(roomTurn(room({ talk: [report, talk(null, [FLINT], "응", 55)] }), idle)).toBeNull();
    // Answering the worker's request after its words counts as the person's answer too.
    const answered = {
      id: "h0",
      kind: "terminal-control",
      status: "resolved",
      requestedBy: { kind: "agent", agentSessionId: FLINT },
      createdAt: at(54),
      resolvedAt: at(56),
      resolution: { decision: "터미널을 돌려줬어요.", chosenOption: null },
      payload: { reason: "sudo", options: [], recommendation: "", attachments: [] },
    } as unknown as Handoff;
    const after = room({ talk: [report], handoffs: [answered] });
    expect(roomTurn(after, idle)).toBeNull();
    expect(foldedRooms([after], new Map([[ROOM, null]]), 0)[0]).toMatchObject({
      to: [FLINT],
      text: "터미널을 돌려줬어요.",
    });
    // Words between agents are not the person's turn.
    expect(roomTurn(room({ talk: [talk(BIRCH, [FLINT], "포트는?", 42)] }), idle)).toBeNull();
  });

  it("puts open requests first, and a terminal request is done in the room", () => {
    const handoff = {
      id: "h1",
      kind: "terminal-control",
      status: "open",
      requestedBy: { kind: "agent", agentSessionId: FLINT },
      createdAt: at(54),
      payload: { reason: "sudo 비밀번호", options: [], recommendation: "", attachments: [] },
    } as unknown as Handoff;
    const view = room({ handoffs: [handoff], talk: [talk(FLINT, ["person"], "다 됐어요", 50)] });
    const turn = roomTurn(view, idle)!;
    expect(turn.turn.kind).toBe("request");
    expect(turn.here).toBe(false);
    expect(handTag(handoff)).toBe("사람 손 · 터미널");
    // A person-only step elsewhere ends on the card.
    const rollback = { ...handoff, kind: "security-or-external" } as Handoff;
    expect(roomTurn(room({ handoffs: [rollback] }), idle)!.here).toBe(true);
    expect(handTag(rollback)).toBe("사람 손");
  });

  it("asks the person about a merge, more workers and agents stopped at their limit", () => {
    const merge = {
      id: "m1",
      taskId: "t1",
      roomId: ROOM,
      requestedBy: BIRCH,
      headCommit: "abc1234",
      note: "쿠키 만료 30일",
      person: null,
      personAt: null,
      lead: null,
      leadBy: null,
      leadNote: null,
      leadAt: null,
      status: "open" as const,
      createdAt: at(50),
      closedAt: null,
    };
    expect(roomTurn(room({ mergeRequests: [merge] }), idle)!.turn.kind).toBe("merge");
    expect(roomTurn(room({ mergeRequests: [{ ...merge, person: "approved" }] }), idle)).toBeNull();
    const limit = roomTurn(
      room({ room: { ...room().room, limitAsk: { by: BIRCH, why: "PDF", at: at(51) } } }),
      idle,
    )!;
    expect(limit.turn.kind).toBe("limit");
    expect(limit.speaker).toBe(BIRCH);
    expect(roomTurn(room({ exchanges: ROOM_LIMITS.exchanges }), idle)!.turn.kind).toBe("exchanges");
    // A stopped or completed room is nobody's turn.
    expect(roomTurn(room({ mergeRequests: [merge], completedAt: at(59) }), idle)).toBeNull();
  });

  it("folds a room the person just answered to one line", () => {
    const view = room({
      talk: [talk(FLINT, ["person"], "포트?", 42), talk(null, [FLINT], "5349로", 43)],
    });
    const rows = foldedRooms([view], new Map([[ROOM, null]]), 0);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.to).toEqual([FLINT]);
    expect(foldedRooms([view], new Map([[ROOM, null]]), Date.parse(at(50)))).toHaveLength(0);
  });

  it("says who spoke to whom: words to the person bright, between agents dim", () => {
    expect(talkHeader(talk(BIRCH, ["person"], "받았어요", 39), nameOf)).toEqual({
      from: "birch",
      to: "나",
      toMe: true,
      mine: false,
    });
    expect(talkHeader(talk(BIRCH, [FLINT], "flint, Pi에", 41), nameOf).toMe).toBe(false);
    expect(talkHeader(talk(null, ["all"], "계속해", 44), nameOf)).toMatchObject({
      from: "나",
      to: "모두",
      mine: true,
    });
  });

  it("shows the stage, a skipped document dim", () => {
    expect(stageSteps("build", 0).map((step) => [step.label, step.state])).toEqual([
      ["이야기 ✓", "done"],
      ["문서 생략", "skip"],
      ["만들기", "now"],
    ]);
    expect(stageSteps("doc", 1)[1]).toEqual({ label: "문서", state: "now" });
    expect(stageSteps("talk", 0)[0]).toEqual({ label: "이야기", state: "now" });
  });

  it("reads Naru's notes for the person", () => {
    const view = room();
    expect(noteText(talk(null, ["all"], "stopped", 50, "note"), view, nameOf)).toBe(
      "사람이 이 방을 멈췄어요",
    );
    expect(noteText(talk(BIRCH, ["person"], "PDF 썸네일", 51, "note"), view, nameOf)).toBe(
      "birch가 작업자를 하나 더 부르려 해요 · PDF 썸네일",
    );
  });

  it("speaks first to the agent that last spoke to the person", () => {
    expect(defaultRecipient(room())).toBe(BIRCH);
    expect(defaultRecipient(room({ talk: [talk(FLINT, ["person"], "필요해요", 54)] }))).toBe(FLINT);
    expect(defaultRecipient(room({ talk: [talk(CABIN, ["person"], "끼어듦", 51)] }))).toBe(BIRCH);
  });
});

describe("the person's words wait for a busy agent (AP-D095)", () => {
  const order = (lines: readonly Talk[], gone: (id: string) => boolean = () => false) =>
    [...lines]
      .map((each) => ({ each, key: placementKey(talkPlacement(each, gone), each.createdAt) }))
      .sort((left, right) => left.key.localeCompare(right.key))
      .map((line) => line.each.text);

  it("waits at the end until taken in, then stands after what was said meanwhile", () => {
    const progress = talk(BIRCH, ["person"], "TROS는 Radio 개사곡이에요", 1);
    const asked = talk(null, [BIRCH], "Go연세랑도 연결되겠다", 2);
    const meanwhile = talk(BIRCH, ["person"], "음원을 대조하는 중이에요", 3);
    const waiting: Talk = { ...asked, receipts: [{ agentSessionId: BIRCH, deliveredAt: null }] };
    expect(talkPlacement(waiting, () => false)).toMatchObject({
      waiting: true,
      waitingFor: [BIRCH],
    });
    expect(order([progress, waiting, meanwhile])).toEqual([
      "TROS는 Radio 개사곡이에요",
      "음원을 대조하는 중이에요",
      "Go연세랑도 연결되겠다",
    ]);

    const taken: Talk = { ...asked, receipts: [{ agentSessionId: BIRCH, deliveredAt: at(4) }] };
    const answer = talk(BIRCH, ["person"], "GO 연세의 원곡은 진군가예요", 5);
    expect(talkPlacement(taken, () => false)).toMatchObject({ waiting: false, at: at(4) });
    expect(order([progress, taken, meanwhile, answer])).toEqual([
      "TROS는 Radio 개사곡이에요",
      "음원을 대조하는 중이에요",
      "Go연세랑도 연결되겠다",
      "GO 연세의 원곡은 진군가예요",
    ]);
  });

  it("stands where said without receipts, and does not wait for a cleaned-up agent", () => {
    const old = talk(null, [BIRCH], "예전 말", 2);
    expect(talkPlacement(old, () => false)).toEqual({
      at: old.createdAt,
      waitingFor: [],
      waiting: false,
    });
    const toGone: Talk = { ...old, receipts: [{ agentSessionId: FLINT, deliveredAt: null }] };
    expect(talkPlacement(toGone, (id) => id === FLINT).waiting).toBe(false);
    // Two waited for, one took it: it stands where that one took it, the other still listed.
    const both: Talk = {
      ...old,
      receipts: [
        { agentSessionId: BIRCH, deliveredAt: at(6) },
        { agentSessionId: FLINT, deliveredAt: null },
      ],
    };
    expect(talkPlacement(both, () => false)).toEqual({
      at: at(6),
      waitingFor: [FLINT],
      waiting: false,
    });
  });
});

describe("a request's details (F3)", () => {
  const ask = (payload: Partial<Handoff["payload"]>, round?: number): Handoff =>
    ({
      id: "h1",
      kind: "manual-test",
      status: "open",
      requestedBy: { kind: "agent", agentSessionId: FLINT },
      createdAt: at(10),
      round,
      payload: {
        reason: "로그인 화면을 확인해 주세요.",
        blockingTaskIds: [],
        independentWorkToContinue: [],
        options: [],
        recommendation: "그대로 써요",
        risks: [],
        preparedEnvironment: [],
        resumeCondition: "답을 받으면",
        ...payload,
      },
    }) as unknown as Handoff;

  it("keeps urgent actions addressable with stable keys and distinct draft input per revision", () => {
    const first = ask({ options: [{ label: "A", description: "상단" }] }, 1);
    const second = { ...ask({ urgentReason: "마감 임박" }), id: "h2", createdAt: at(11) };
    const next = ask({ options: [{ label: "A", description: "하단" }] }, 2);
    const view = room({ handoffs: [first, second] });
    const actions = roomTurns(view, idle);
    expect(actions).toHaveLength(2);
    expect(actions[0]?.turn).toMatchObject({ kind: "request", handoff: { id: "h2" } });
    expect(cardKey(view, actions[1]!)).toBe(
      cardKey(view, roomTurns(room({ handoffs: [next] }), idle)[0]!),
    );
    expect(decisionKey(first, null)).not.toEqual(decisionKey(next, null));
    expect(decisionKey(first, "one")).not.toEqual(decisionKey(first, "two"));
    expect(describeChange(first, next)).toEqual(["A · 상단 → 하단"]);
  });

  it("lists only blocked dependants, and reading history never clears a pending intervention", () => {
    const question = ask({ blockingTaskIds: ["criteria"] });
    const step = (id: string, dependsOn: string[] = []) => ({
      task: {
        id,
        projectId: PROJECT,
        planId: null,
        title: id,
        purpose: "",
        completionCriteria: [],
        status: "running" as const,
        priority: 1,
        assigneeAgentSessionId: BIRCH,
        originInstructionId: ROOM,
        intentContractId: null,
        dependsOn,
        revision: 1,
        createdAt: at(1),
        updatedAt: at(2),
      },
      workProjectId: null,
    });
    const view = room({
      handoffs: [question],
      tasks: [
        step("preview", ["login"]),
        step("login", ["criteria"]),
        step("criteria"),
        step("tests"),
      ],
      recoveries: [
        {
          id: "wait",
          scope: "task:tests",
          recipient: "worker",
          agentSessionId: BIRCH,
          since: at(3),
          lastNoteAt: at(5),
          lastProgressAt: at(2),
          progressedAt: null,
          taskId: "tests",
          cause: "assignee-idle",
          minutes: 3,
          stage: "person",
        },
      ],
    });
    expect(blockedSteps(view, question)).toEqual(["preview", "login", "criteria"]);
    expect(returnEvents([view], [], Date.parse(at(26)))).toMatchObject([
      { kind: "check", id: "wait" },
    ]);
    expect(roomTurns(view, idle)).toHaveLength(1);
    expect(returnEvents([{ ...view, completedAt: at(35) }], [], Date.parse(at(26)))).toEqual([]);
  });

  it("distinguishes saved, delivered and read responses and never treats another worker as the reader", () => {
    const resolved = {
      ...ask({}),
      status: "resolved" as const,
      resolvedAt: at(15),
      resolution: { decision: "공동 1위 유지", chosenOption: null },
    };
    const receipt = {
      handoffId: resolved.id,
      agentSessionId: FLINT,
      deliveredAt: at(17),
      readAt: at(21),
    };
    const view = room({ handoffs: [resolved], handoffReceipts: [receipt] });
    expect(returnEvents([view], [], Date.parse(at(20)))).toMatchObject([
      { kind: "read", at: at(21) },
    ]);
    expect(returnEvents([view], [], Date.parse(at(21)))).toEqual([]);
    expect(
      returnEvents([{ ...view, handoffReceipts: [{ ...receipt, readAt: null }] }], [], 0),
    ).toMatchObject([{ kind: "delivered" }]);
    expect(
      returnEvents([{ ...view, handoffReceipts: [{ ...receipt, agentSessionId: BIRCH }] }], [], 0),
    ).toMatchObject([{ kind: "answered" }]);
  });

  it("surfaces a later external intervention ahead of an earlier product choice", () => {
    const first = { ...ask({}), kind: "product-decision" as const };
    const second = {
      ...ask({ reason: "롤백 확인" }),
      kind: "security-or-external" as const,
      id: "h2",
      createdAt: at(22),
    };
    const next = roomTurn(room({ handoffs: [first, second] }), idle);
    expect(next?.turn).toMatchObject({ kind: "request", handoff: { id: "h2" } });
    expect(next?.more).toBe(1);
  });

  it("opens what the agent wrote past the card's first paragraph, what to check and to open", () => {
    const details = requestDetails(
      ask(
        {
          reason:
            "로그인 화면을 확인해 주세요.\n\n쿠키 만료를 30일로 바꿨고, 기억하기를 끄면 세션만 남아요.",
          checklist: ["기억하기를 켜고 로그인", " ", "창을 닫았다 열기"],
          attachments: [
            { kind: "url", url: "http://lan.example.test:43104/login" },
            { kind: "file", path: "src/auth/cookie.ts", label: "쿠키 설정" },
          ],
          preparedEnvironment: ["테스트 계정 test@example.test"],
          risks: ["옛 세션은 한 번 로그아웃돼요"],
          independentWorkToContinue: ["회원가입 문구"],
        },
        2,
      ),
    );
    expect(details.full).toContain("쿠키 만료를 30일로");
    expect(details.round).toBe(2);
    expect(details.checklist).toEqual(["기억하기를 켜고 로그인", "창을 닫았다 열기"]);
    expect(details.attachments.map((each) => each.kind)).toEqual(["url", "file"]);
    expect(details.prepared).toEqual(["테스트 계정 test@example.test"]);
    expect(details.risks).toEqual(["옛 세션은 한 번 로그아웃돼요"]);
    expect(details.continuing).toEqual(["회원가입 문구"]);
    expect(details.recommendation).toBe("그대로 써요");
  });

  it("leaves out the words the card already shows and a recommendation that only names an option", () => {
    const details = requestDetails(
      ask({
        options: [
          { label: "A", description: "목록형", draftId: "d1" },
          { label: "B", description: "카드형" },
        ],
        recommendation: "A",
      }),
    );
    expect(details.full).toBeNull();
    expect(details.round).toBe(1);
    expect(details.recommendation).toBeNull();
    expect(details.options).toEqual([
      { label: "A", description: "목록형", recommended: true },
      { label: "B", description: "카드형", recommended: false },
    ]);
    expect(details.attachments).toEqual([]);
  });
});
