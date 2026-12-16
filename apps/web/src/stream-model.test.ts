import { bookmark, incoming, joinTalk, parseBookmark, roomDelta } from "./catch-up";
import {
  excerpt,
  readingPreview,
  requestPreview,
  mergeDecision,
  mergeSubject,
  mergeSummary,
  testResult,
} from "./reading-model";
import { roomNow, type TaskRow } from "./room-now";
import { describe, expect, it } from "vitest";
import type { AgentSession, Handoff, Instruction } from "@naru/contracts/naru-agent/v1";
import { ROOM_LIMITS, type RoomView, type Talk } from "@naru/contracts/naru-agent/v1/room";
import type { InboxItem } from "./agent-model";
import {
  defaultRecipient,
  foldedRooms,
  handTag,
  noteText,
  olderWaiting,
  placementKey,
  requestDetails,
  roomName,
  roomTurn,
  roomTurns,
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

it("stitches bounded conversation pages using IDs before delivery-time sorting", () => {
  const first = talk(BIRCH, ["person"], "첫 말", 10);
  const second = talk(null, [BIRCH], "다음 말", 10);
  const last = talk(BIRCH, ["person"], "마침", 10);
  const heard = { ...second, receipts: [{ agentSessionId: BIRCH, deliveredAt: at(12) }] };
  expect(joinTalk([first], [last])).toEqual({ talk: [first, last], gap: true });
  expect(joinTalk([first, second], [heard, last])).toEqual({
    talk: [first, heard, last],
    gap: false,
  });
  expect(joinTalk([], [last])).toEqual({ talk: [last], gap: false });
});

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

  it("leaves all merges on the map and asks separately for an extra worker", () => {
    expect(roomTurn(room({ mergeRequests: [merge] }), idle)).toBeNull();
    const allowed = { ...merge, lead: "ok" as const };
    expect(roomTurn(room({ mergeRequests: [allowed] }), idle)).toBeNull();
    expect(roomTurn(room({ mergeRequests: [{ ...merge, person: "approved" }] }), idle)).toBeNull();
    const limit = roomTurn(
      room({ room: { ...room().room, limitAsk: { by: BIRCH, why: "PDF", at: at(51) } } }),
      idle,
    )!;
    expect(limit.turn.kind).toBe("limit");
    expect(limit.speaker).toBe(BIRCH);
    // A stopped or completed room is nobody's turn.
    expect(roomTurn(room({ mergeRequests: [allowed], completedAt: at(59) }), idle)).toBeNull();
  });

  it("records the message limit as context without inventing a question or burying a report", () => {
    const limited = room({
      exchanges: ROOM_LIMITS.exchanges,
      talk: [talk(BIRCH, [FLINT], "내부 확인", 45)],
    });
    expect(roomTurns(limited, idle)).toEqual([]);
    expect(roomTurn(limited, () => true)).toBeNull();
    expect(roomNow(limited, new Map())).toMatchObject({ actions: [], atExchangeLimit: true });
    const report = talk(BIRCH, ["person"], "독립 작업을 마쳤어요.", 46);
    const reported = { ...limited, talk: [...limited.talk, report] };
    expect(roomTurns(reported, idle)).toMatchObject([{ turn: { kind: "report", talk: report } }]);
    expect(roomNow(reported, new Map()).actions).toEqual([]);
    expect(
      roomNow({ ...limited, exchanges: ROOM_LIMITS.exchanges - 1 }, new Map()).atExchangeLimit,
    ).toBe(false);
    expect(roomNow({ ...limited, completedAt: at(57) }, new Map()).atExchangeLimit).toBe(false);
    expect(
      roomNow({ ...limited, room: { ...limited.room, stoppedAt: at(55) } }, new Map())
        .atExchangeLimit,
    ).toBe(false);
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

  it("folds the person's own merge from the worktree map as what was done, sent to nobody", () => {
    const mapped = {
      ...merge,
      requestedBy: "person",
      person: "approved" as const,
      personAt: at(51),
    };
    const rows = foldedRooms([room({ mergeRequests: [mapped] })], new Map([[ROOM, null]]), 0);
    expect(rows[0]).toMatchObject({ to: [], text: "지도에서 합쳤어요" });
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

  it("reads Naru's notes for the person", () => {
    const view = room();
    expect(noteText(talk(null, ["all"], "stopped", 50, "note"), view, nameOf)).toBe(
      "사람이 이 방을 멈췄어요",
    );
    expect(noteText(talk(BIRCH, ["person"], "PDF 썸네일", 51, "note"), view, nameOf)).toBe(
      "birch가 작업자를 하나 더 부르려 해요 · PDF 썸네일",
    );
    // Naru's English words to a reviewer it called read as what happened.
    const called = `Naru called you to review task ${ROOM}, which its worker moved to review. Read the work.`;
    expect(noteText(talk(null, [FLINT], called, 52, "note"), view, nameOf)).toBe("검토 요청");
    const again = `Task ${ROOM} is in review again after its worker's changes. Read the work.`;
    expect(noteText(talk(null, [FLINT], again, 53, "note"), view, nameOf)).toBe("재검토 요청");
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

  it("keeps urgent, external and terminal instructions intact when ordinary evidence folds", () => {
    const reason =
      "아침에 몇 시에 보낼까요?\n\n" + "긴 근거 ".repeat(60) + "매일 두 번은 보내지 않아요.";
    const item = ask({ reason });
    expect(requestPreview(item)).toEqual({ lead: "아침에 몇 시에 보낼까요?", more: true });
    expect(requestDetails(item).full).toBe(reason);
    for (const kind of ["security-or-external", "terminal-control"] as const) {
      expect(requestPreview({ ...item, kind })).toEqual({ lead: reason, more: false });
    }
    expect(requestPreview(ask({ reason, urgentReason: "먼저 확인" }))).toEqual({
      lead: reason,
      more: false,
    });
  });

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
    const brief = roomNow(view, new Map());
    expect(brief.rows.map((r) => r.state)).toEqual([
      "답변 대기",
      "답변 대기",
      "답변 대기",
      "진행 기록",
    ]);
    expect(brief.featured.map((r) => r.phase)).toEqual(["idle", "answer"]);
    expect(brief.actions).toHaveLength(1);
    expect(brief.counts).toBe("3개 대기");
    expect(brief.recovery?.kind).toBe("check");
    const waiting = room({ handoffs: [question], tasks: [step("criteria")] });
    expect(roomNow(waiting, new Map()).featured[0]?.state).toBe("답변 대기");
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

describe("olderWaiting", () => {
  const OTHER = "00000000-0000-4000-8000-0000000000bb";
  const job = (goalId: string) =>
    ({
      kind: "job",
      key: `job:${goalId}`,
      projectId: PROJECT,
      job: { goal: { id: goalId } },
    }) as unknown as InboxItem;
  const asked = (jobGoalId: string | null) =>
    ({
      kind: "handoff",
      key: `handoff:${jobGoalId}`,
      projectId: PROJECT,
      handoff: { jobGoalId },
      requester: undefined,
    }) as unknown as InboxItem;

  it("counts only what work given before rooms waits on", () => {
    const rooms = new Set([ROOM]);
    // A room's merged work leaves its job finished; the room shows it, so it is not older work.
    expect(olderWaiting([job(ROOM), asked(ROOM)], rooms)).toBe(0);
    expect(olderWaiting([job(OTHER), asked(OTHER), asked(null)], rooms)).toBe(3);
  });
});

describe("returning to a room (AP-D105)", () => {
  it("previews the author's lead without splitting a version, path or grapheme", () => {
    expect(excerpt("# 안내\n\n**v1.2** 파일 a.test.ts 수정\n\n뒷부분")).toBe(
      "v1.2 파일 a.test.ts 수정",
    );
    expect(excerpt("옮김👩🏽‍💻다음", 3)).toBe("옮김👩🏽‍💻…");
    expect(readingPreview("짧은 글")).toEqual({ lead: "짧은 글", more: false });
    expect(readingPreview("한".repeat(1000)).more).toBe(true);
    expect(excerpt("")).toBe("");
  });

  const task = step("t1");
  const reviews = (["correctness", "intent"] as const).map((kind) => ({
    id: kind,
    taskId: "t1",
    runId: null,
    reviewerAgentSessionId: FLINT,
    kind,
    verdict: "pass" as const,
    findings: kind + " 검사 세부 근거".repeat(100),
    createdAt: at(31),
  }));
  const latestTest = { summary: "통과했다고 적은 보고", exitCode: null, createdAt: at(32) };
  const row: TaskRow = {
    ...task,
    task: { ...task.task, title: "읽은 알림 숨기기" },
    reviews,
    latestTest,
    mergeReasons: ["missing-person-approval"],
  };
  const request = {
    ...merge,
    note: "뒤에 놓일 긴 검토 내용".repeat(32),
    lead: "ok" as const,
    leadNote: "긴 허락 이유".repeat(80),
  };
  const view = room({ tasks: [row], mergeRequests: [request] });

  it("remembers IDs rather than prose or delivery order, even at one timestamp", () => {
    const read = talk(BIRCH, ["person"], "안 읽은 부분과 같은 시각", 31);
    const previous = bookmark([read], view);
    const next = talk(BIRCH, ["person"], "작업자가 두 번째로 말했어요", 31);
    const mine = talk(null, [BIRCH], "내 지시", 31);
    const joined = talk(FLINT, [], "", 31, "joined");
    const note = talk(CABIN, [], "합치기", 31, "note");
    const watch = talk(CABIN, ["person"], "순서를 봤어요.", 31, "watch");
    const after = [read, mine, joined, note, next, watch];
    expect(incoming(after, previous, Date.parse(at(44)))).toEqual([next, watch]);
    const raw = JSON.stringify(previous);
    expect(raw).not.toMatch(/[가-힣]/u);
    expect(parseBookmark(raw)).toEqual(previous);
    expect(parseBookmark("{}")).toBeNull();
    expect(parseBookmark("[")).toBeNull();
    expect(parseBookmark(JSON.stringify({ ...previous, steps: [] }))).toBeNull();
    expect(
      parseBookmark(
        JSON.stringify({
          ...previous,
          steps: { task: { status: "ready", reviews: "", test: {} } },
        }),
      ),
    ).toBeNull();
    const result = roomDelta(room({ ...view, talk: after }), previous, Date.parse(at(44)));
    expect(result.report).toEqual(next);
    expect(result.changes).toEqual([]);
    expect(result.count).toBe("2");
    expect(
      roomDelta(room({ ...view, talk: [next, watch], earlier: true }), previous, Date.parse(at(44)))
        .count,
    ).toBe("2+");
  });
  it("prioritizes a failing test over upbeat later prose and remembers recovery without new chat", () => {
    const previous = bookmark(
      [],
      room({
        tasks: [
          {
            ...row,
            task: { ...row.task, status: "running" },
            latestTest: { ...latestTest, exitCode: 0 },
          },
        ],
      }),
    );
    const text = talk(BIRCH, ["person"], "잘 되고 있어요", 41);
    const failure = room({
      talk: [text],
      tasks: [
        {
          ...row,
          task: { ...row.task, status: "failed" },
          latestTest: { summary: "중복 발생", createdAt: at(40), exitCode: 1 },
        },
      ],
    });
    const delta = roomDelta(failure, previous, Date.parse(at(50)));
    expect(delta.headline).toContain("진행 → 실패");
    expect(delta.result).toContain("시험 통과 → 실패");
    expect(delta.changes[0]).toMatchObject({ problem: true, summary: "중복 발생" });
    const success = room({
      talk: [text],
      tasks: [
        {
          ...row,
          task: { ...row.task, status: "done" },
          latestTest: { summary: "중복 없음", createdAt: at(45), exitCode: 0 },
        },
      ],
    });
    expect(roomDelta(success, bookmark([text], failure), Date.parse(at(50)))).toMatchObject({
      messages: [],
      changes: [{ problem: false, action: "실패 → 완료", outcome: "시험 실패 → 통과" }],
    });
    expect(roomDelta(success, bookmark([text], success), Date.parse(at(50))).changes).toEqual([]);
  });

  it("uses a short task name for old walls of text, and keeps the original evidence available", () => {
    expect(mergeSubject(view, request)).toBe("읽은 알림 숨기기");
    expect(mergeSubject(view, { ...request, note: "한 번만 알려요.\n\n검사 내용" })).toBe(
      "한 번만 알려요.",
    );
    const evidence = mergeSummary(view, request);
    expect(evidence.statuses).toBe("정확성·의도 통과 · 총괄 허락");
    expect(evidence.warnings).toEqual([]);
    expect(evidence.testStatus).toBe("결과 미기재");
    expect(evidence.reviews[0]?.findings).toBe(reviews[0]?.findings);
    const now = roomNow(view, new Map());
    expect(now.featured[0]?.state).toBe("워크트리 보관");
    expect(now.actions).toEqual([]);
    expect(now.progress).toHaveLength(1);
    expect(now.counts).toBe("");
  });

  it("keeps pending, held and queued proposals in the map even when released", () => {
    const waiting = {
      ...request,
      lead: "wait" as const,
      leadNote: "선행 작업 대기",
      note: "합칠까요?",
    };
    const pending = { ...waiting, lead: null, leadNote: null };
    const cases = [
      [pending, ["missing-lead-ok"], "checking", "총괄 확인 중", true],
      [waiting, ["lead-wait"], "held", "총괄 보류", false],
      [waiting, [], "held", "총괄 보류", false],
      [pending, ["other-room-first"], "queued", "순서 대기", false],
      [request, ["lead-wait"], "held", "총괄 보류", false],
      [
        { ...pending, overlaps: [{ roomId: "other", requestId: "m2", files: 1, lead: "ok" }] },
        [],
        "queued",
        "순서 대기",
        false,
      ],
    ] as const;
    for (const [proposal, reasons, lead, state, canStandIn] of cases) {
      const check = room({
        mergeRequests: [proposal],
        tasks: [{ ...row, mergeReasons: ["missing-person-approval", ...reasons] }],
        exchanges: ROOM_LIMITS.exchanges,
      });
      expect(mergeDecision(check, proposal)).toEqual({
        lead,
        canStandIn,
        forPerson: false,
        canApprove: false,
      });
      expect(mergeSubject(check, proposal)).not.toContain("합칠까요?");
      expect(roomTurns(check, idle)).toEqual([]);
      expect(roomTurn(check, idle)).toBeNull();
      expect(roomNow(check, new Map())).toMatchObject({
        actions: [],
        progress: [{ state }],
        counts: "1개 대기",
        atExchangeLimit: true,
      });
    }
    expect(mergeDecision(view, request)).toMatchObject({
      forPerson: true,
      canApprove: true,
      canStandIn: false,
    });
    expect(roomTurns(view, idle)).toEqual([]);
    const another = room({
      ...view,
      mergeRequests: [waiting],
      room: { ...view.room, limitAsk: { by: FLINT, at: at(50), why: "자료" } },
    });
    expect(roomTurn(another, idle)).toMatchObject({ more: 0, turn: { kind: "limit" } });
  });

  it("replaces a superseded review label with the current order without adding a second prompt", () => {
    const inReview = { ...row, task: { ...row.task, status: "review" as const } };
    const history = (proposal: RoomView["mergeRequests"][number], reasons: string[] = []) =>
      returnEvents(
        [room({ tasks: [{ ...inReview, mergeReasons: reasons }], mergeRequests: [proposal] })],
        [],
        Date.parse(at(40)),
      );
    expect(history({ ...request, lead: null })).toMatchObject([
      { kind: "lead-check", at: request.createdAt },
    ]);
    expect(history({ ...request, lead: "wait", leadAt: at(52) })).toMatchObject([
      { kind: "lead-hold", at: at(52) },
    ]);
    expect(history({ ...request, lead: null }, ["other-room-first"])).toMatchObject([
      { kind: "merge-order" },
    ]);
    expect(history(request)).toEqual([]);
    expect(history({ ...request, lead: "wait", person: "declined" })).toEqual([]);
  });

  it("shows holds, failing tests, nonpass and stale reviews before opening details", () => {
    const withIssues = room({
      tasks: [
        {
          ...row,
          latestTest: { ...latestTest, exitCode: 2 },
          reviews: [
            reviews[0]!,
            { ...reviews[1]!, verdict: "needs-changes", findings: "두 번 표시돼요.\n\n근거" },
          ],
          mergeReasons: [
            "stale-correctness-commit",
            "intent-review-needs-changes",
            "open-handoff-product-decision",
            "other-room-first",
            "lead-wait",
          ],
        },
      ],
    });
    const evidence = mergeSummary(withIssues, {
      ...request,
      lead: "wait",
      leadNote: "앞선 변경 대기\n\n상세",
    });
    expect(evidence.statuses).not.toContain("통과");
    expect(evidence.warnings.join(" ")).toContain("두 번 표시돼요.");
    expect(evidence.warnings.join(" ")).toContain("다시 검토");
    expect(evidence.warnings.join(" ")).toContain("총괄 보류 · 앞선 변경 대기");
    expect(evidence.warnings.join(" ")).toContain("먼저 답할 질문");
    expect(evidence.warnings.join(" ")).toContain("다른 방이 먼저");
    expect(evidence.warnings.join(" ")).toContain("시험 보고 실패");
    expect(mergeSummary(room(), request).statuses).not.toContain("통과");
    expect(roomNow(withIssues, new Map()).featured[0]?.state).toBe("재검토 필요");
    expect(testResult({ exitCode: 0 })).toBe("통과");
    const pending = room({
      ...withIssues,
      tasks: [
        {
          ...withIssues.tasks[0]!,
          mergeReasons: ["stale-correctness-commit", "intent-review-needs-changes"],
        },
      ],
      mergeRequests: [request],
    });
    expect(mergeSubject(pending, request)).toBe("읽은 알림 숨기기");
    expect(roomTurns(pending, idle)).toEqual([]);
    expect(roomTurn(pending, idle)).toBeNull();
    expect(roomNow(pending, new Map()).actions).toHaveLength(0);
    const withLimit = room({
      ...pending,
      room: { ...pending.room, limitAsk: { by: BIRCH, why: "추가 작업자", at: at(55) } },
    });
    expect(roomTurn(withLimit, idle)).toMatchObject({ more: 0, turn: { kind: "limit" } });
  });

  it("separates recent activity, latest report to the person, their response and work that can start", () => {
    const live = new Map(
      [BIRCH, CABIN].map((id) => [
        id,
        { agentSessionId: id, turnStartedAt: at(41), activity: null },
      ]),
    );
    const done = step("done");
    const ready = step("ready", ["done"]);
    const fixture = room({
      talk: [
        talk(BIRCH, ["person"], "첫 보고", 39),
        talk(BIRCH, ["person"], "새 보고", 40),
        talk(null, [BIRCH], "아침 여덟 시", 41),
        talk(FLINT, [BIRCH], "작업자끼리만", 42),
      ],
      tasks: [
        { ...row, latestTest: { ...latestTest, exitCode: 1 } },
        {
          ...done,
          task: { ...done.task, status: "done" },
          latestTest: { ...latestTest, exitCode: 0, createdAt: at(33) },
        },
        { ...ready, task: { ...ready.task, status: "ready" } },
      ],
    });
    const brief = roomNow(fixture, live);
    expect(brief.active.map((a) => a.agent.id)).toEqual([BIRCH]);
    expect(brief.actions).toEqual([]);
    expect(brief.person?.text).toBe("아침 여덟 시");
    expect(brief.report?.text).toBe("새 보고");
    expect(brief.featured.map((r) => r.state)).toEqual(["작업 중", "완료", "시작 가능"]);
    expect(brief.recentTest?.test.exitCode).toBe(0);
    expect(brief.failed.map((item) => item.task.id)).toEqual(["t1"]);
    expect(roomNow(room(), live).featured).toEqual([]);
    for (const closed of [
      { ...fixture, room: { ...fixture.room, stoppedAt: at(51) } },
      { ...fixture, completedAt: at(52) },
    ]) {
      const ended = roomNow(closed, live);
      expect(ended.active).toHaveLength(0);
      expect(ended.actions).toHaveLength(0);
      expect(ended.rows.some((r) => r.phase === "running" || r.phase === "ready")).toBe(false);
    }
  });
});
