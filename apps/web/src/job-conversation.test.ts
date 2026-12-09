import type {
  AgentSession,
  Handoff,
  Instruction,
  JobMessage,
  JobReport,
} from "@naru/contracts/naru-agent/v1";
import { describe, expect, it } from "vitest";
import type { JobConversation } from "./api";
import { awaiting, conversationItems, namedOrchestrator } from "./job-conversation";

const PROJECT = "a0000000-0000-4000-8000-000000000001";
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (minute: number) => `2026-12-07T01:${String(minute).padStart(2, "0")}:00.000Z`;

function word(n: number, minute: number, patch: Partial<Instruction> = {}): Instruction {
  return {
    id: id(n),
    scope: { kind: "project", projectId: PROJECT },
    author: { kind: "human" },
    channel: "naru-ui",
    originUserInstructionId: n === 1 ? null : id(1),
    supersedesId: null,
    verbatim: `말 ${n}`,
    forgottenAt: null,
    createdAt: at(minute),
    ...patch,
  };
}

function message(n: number, minute: number, author: string): JobMessage {
  return {
    id: id(100 + n),
    goalId: id(1),
    authorAgentSessionId: author,
    text: `답 ${n}`,
    createdAt: at(minute),
  };
}

function agentOf(n: number, role: AgentSession["role"]): AgentSession {
  return {
    id: id(200 + n),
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
    nameWord: role === "worker" ? "otter" : "maple",
    createdAt: at(0),
    updatedAt: at(0),
  };
}

function conversation(patch: Partial<JobConversation> = {}): JobConversation {
  const goal = word(1, 1);
  return {
    job: { goal, projectIds: [PROJECT], delegatedAt: null, tasks: [], followUps: [], replies: [] },
    words: [goal],
    messages: [],
    receipts: [],
    recipientAgentSessionIds: [],
    agents: [],
    ...patch,
  };
}

describe("job conversation (AP-D069)", () => {
  it("puts words and messages in the order they were said, labelling the goal and rounds", () => {
    const orchestrator = agentOf(1, "project-orchestrator");
    const goal = word(1, 1);
    const reply = word(2, 4);
    const round = word(3, 9);
    const items = conversationItems(
      conversation({
        job: {
          goal,
          projectIds: [PROJECT],
          delegatedAt: null,
          tasks: [],
          followUps: [round],
          replies: [reply],
        },
        words: [goal, reply, round],
        messages: [message(1, 2, orchestrator.id), message(2, 5, orchestrator.id)],
        agents: [orchestrator],
        recipientAgentSessionIds: [orchestrator.id],
      }),
    );
    expect(items.map((item) => item.key)).toEqual([
      `word:${goal.id}`,
      `message:${id(101)}`,
      `word:${reply.id}`,
      `message:${id(102)}`,
      `word:${round.id}`,
    ]);
    expect(items.flatMap((item) => (item.kind === "person" ? [item.label] : []))).toEqual([
      "맡김",
      null,
      "2라운드 · 고칠 점",
    ]);
    // The person's last word waits for an answer; an answered one does not.
    expect(awaiting(items)?.word.id).toBe(round.id);
    expect(awaiting(items.slice(0, 4))).toBeNull();
    expect(awaiting([])).toBeNull();
  });

  it("says a word reached the orchestrator, and who read it first", () => {
    const orchestrator = agentOf(1, "project-orchestrator");
    const worker = agentOf(2, "worker");
    const goal = word(1, 1);
    const [item] = conversationItems(
      conversation({
        agents: [orchestrator, worker],
        recipientAgentSessionIds: [orchestrator.id],
        receipts: [
          { instructionId: goal.id, agentSessionId: worker.id, deliveredAt: null, readAt: at(2) },
          {
            instructionId: goal.id,
            agentSessionId: orchestrator.id,
            deliveredAt: at(3),
            readAt: at(4),
          },
        ],
      }),
    );
    expect(item).toMatchObject({
      kind: "person",
      receipt: { recordedAt: at(1), deliveredAt: at(3), readAt: at(4), readerId: orchestrator.id },
    });

    const [unread] = conversationItems(conversation());
    expect(unread).toMatchObject({
      receipt: { deliveredAt: null, readAt: null, readerId: null },
    });
  });

  it("shows a worker's question where it was asked and a report with its own decisions", () => {
    const orchestrator = agentOf(1, "project-orchestrator");
    const worker = agentOf(2, "worker");
    const question = handoff(1, 3, worker.id);
    const decision = handoff(2, 8, orchestrator.id);
    const report: JobReport = {
      id: id(400),
      goalId: id(1),
      round: 1,
      reportedBy: orchestrator.id,
      summary: "태그 페이지를 만들었습니다.",
      check: { kind: "url", url: "http://192.0.2.10:4321/tags", reach: "lan" },
      checkedAt: at(9),
      testFlow: [{ action: "태그 목록을 연다", expect: "태그가 보인다" }],
      changed: [],
      verified: [],
      notes: [],
      decisionHandoffIds: [decision.id],
      createdAt: at(9),
    };
    const items = conversationItems(
      conversation({
        agents: [orchestrator, worker],
        messages: [message(1, 5, worker.id)],
        handoffs: [question, decision],
        reports: [report],
      }),
    );
    expect(items.map((item) => item.kind)).toEqual(["person", "handoff", "agent", "report"]);
    expect(items.at(-1)).toMatchObject({ kind: "report", decisions: [{ id: decision.id }] });
    // An answer to the person's word ends the wait, whatever kind it is.
    expect(awaiting(items)).toBeNull();
  });
});

describe("another project in the same job (AP-D077)", () => {
  const OTHER = "a0000000-0000-4000-8000-000000000002";
  const asker = agentOf(1, "project-orchestrator");
  const joined = { ...agentOf(2, "project-orchestrator"), projectId: OTHER, nameWord: "lotus" };

  it("shows what was asked of the other project without ending the person's wait", () => {
    const goal = word(1, 1);
    const request = word(9, 4, {
      scope: { kind: "project", projectId: OTHER },
      author: { kind: "agent", agentSessionId: asker.id },
      verbatim: "태그 API를 만들어 주세요",
    });
    const items = conversationItems(conversation({ requests: [request] }));
    expect(items.map((item) => item.kind)).toEqual(["person", "request"]);
    expect(items[1]).toMatchObject({ projectId: OTHER, request: { id: request.id } });
    expect(awaiting(items)?.word.id).toBe(goal.id);
  });

  it("routes words that name exactly one joined orchestrator to it", () => {
    expect(namedOrchestrator("lotus야 /api/tags로 해 줘", [joined])?.id).toBe(joined.id);
    expect(namedOrchestrator("other-lotus, 이렇게", [joined])?.id).toBe(joined.id);
    // A word inside another word is not a name; nobody named stays with the job's own.
    expect(namedOrchestrator("lotusflower 이야기", [joined])).toBeUndefined();
    expect(namedOrchestrator("디자인은 그대로", [joined])).toBeUndefined();
    const second = { ...joined, id: id(299), nameWord: "maple" };
    expect(namedOrchestrator("lotus랑 maple 둘 다", [joined, second])).toBeUndefined();
  });
});

describe("changes outside the job (AP-D071)", () => {
  it("shows them in order without ending the person's wait", () => {
    const goal = word(1, 1);
    const items = conversationItems(
      conversation({
        outsideChanges: [
          {
            seq: 9,
            id: id(500),
            type: "project.changed_outside",
            projectId: PROJECT,
            actor: { kind: "system" },
            subjectId: PROJECT,
            correlationId: null,
            data: { branch: "main", commits: 1, files: 3, paths: "README.md\nsrc/a.ts" },
            createdAt: at(5),
          },
        ],
      }),
    );
    expect(items.map((item) => item.kind)).toEqual(["person", "outside"]);
    expect(items[1]).toMatchObject({
      branch: "main",
      commits: 1,
      files: 3,
      paths: ["README.md", "src/a.ts"],
    });
    expect(awaiting(items)?.word.id).toBe(goal.id);
  });
});

function handoff(n: number, minute: number, agentSessionId: string): Handoff {
  return {
    id: id(300 + n),
    projectId: PROJECT,
    kind: "product-decision",
    status: "open",
    requestedBy: { kind: "agent", agentSessionId },
    payload: {
      reason: `질문 ${n}`,
      blockingTaskIds: [],
      independentWorkToContinue: [],
      options: [
        { label: "A", description: "가" },
        { label: "B", description: "나" },
      ],
      recommendation: "A",
      risks: [],
      preparedEnvironment: [],
      resumeCondition: "결정",
    },
    resolution: null,
    jobGoalId: id(1),
    round: 1,
    createdAt: at(minute),
    updatedAt: null,
    resolvedAt: null,
  };
}
