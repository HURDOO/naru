import type { AgentSession, Instruction, JobMessage } from "@naru/contracts/naru-agent/v1";
import { describe, expect, it } from "vitest";
import type { JobConversation } from "./api";
import { awaiting, conversationItems } from "./job-conversation";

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
});
