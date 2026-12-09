import { describe, expect, it } from "vitest";
import type { AgentSession, Handoff, SharedProcess } from "@naru/contracts/naru-agent/v1";
import type { InboxItem } from "./agent-model";
import { humanTurns } from "./human-turns";

const agent = { id: "00000000-0000-4000-8000-0000000000a1" } as AgentSession;

function handoff(
  id: string,
  kind: Handoff["kind"],
  createdAt: string,
  extra: Partial<Handoff["payload"]> = {},
): InboxItem {
  return {
    kind: "handoff",
    key: `handoff:${id}`,
    projectId: "p",
    requester: agent,
    handoff: {
      id,
      projectId: "p",
      kind,
      status: "open",
      requestedBy: { kind: "agent", agentSessionId: agent.id },
      payload: {
        reason: `\n${kind} 할 일\n자세한 설명`,
        blockingTaskIds: [],
        independentWorkToContinue: [],
        options: [],
        recommendation: "r",
        risks: [],
        preparedEnvironment: [],
        resumeCondition: `${kind} 다음`,
        ...extra,
      },
      resolution: null,
      jobGoalId: "goal",
      createdAt,
      resolvedAt: null,
    },
  };
}

const process = (status: SharedProcess["status"]) =>
  ({ id: "proc", status, paneId: "pane", projectId: "p" }) as SharedProcess;

describe("사람 차례 (AP-D074)", () => {
  it("lists what only hands can do, approvals first, then oldest, with what comes next", () => {
    const inbox: InboxItem[] = [
      handoff("h2", "security-or-external", "2026-12-07T10:05:00.000Z"),
      handoff("h1", "terminal-control", "2026-12-07T10:00:00.000Z"),
      // A decision is a judgement, not hands: it stays in "나를 기다리는 것".
      handoff("h3", "product-decision", "2026-12-07T09:00:00.000Z"),
      {
        kind: "approval",
        key: "approval:x",
        projectId: "p",
        agent,
        approval: {
          agentSessionId: agent.id,
          requestId: "x",
          kind: "Bash",
          summary: "pnpm deploy",
        },
      },
    ];
    const turns = humanTurns(inbox, []);
    expect(turns.map((turn) => [turn.what, turn.next])).toEqual([
      ["도구 승인: pnpm deploy", null],
      ["terminal-control 할 일", "terminal-control 다음"],
      ["security-or-external 할 일", "security-or-external 다음"],
    ]);
    expect(turns[1]).toMatchObject({ jobGoalId: "goal", agentSessionId: agent.id });
  });

  it("shows a terminal the request names as lost once it ended", () => {
    const item = handoff("h1", "terminal-control", "2026-12-07T10:00:00.000Z", {
      attachments: [{ kind: "process", processId: "proc" }],
    });
    expect(humanTurns([item], [process("running")])[0]).toMatchObject({ lost: false });
    expect(humanTurns([item], [process("unknown")])[0]).toMatchObject({ lost: true });
    expect(humanTurns([item], [])[0]).toMatchObject({ process: null, lost: false });
  });
});
