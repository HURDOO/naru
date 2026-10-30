import type { WorkspaceView } from "@naru/contracts";
import type { Handoff, HandoffAttachment } from "@naru/contracts/naru-agent/v1";
import { viewPaneIds } from "@naru/domain";
import { describe, expect, it } from "vitest";
import {
  attachmentProjectId,
  CHECK_ATTACHMENTS_SLOT_ID,
  checkArrangement,
  jobChecks,
  orderJobViews,
  panesWithLooseChecks,
} from "./check-arrangement";

const PROJECT = "a0000000-0000-4000-8000-000000000001";
const WORKTREE = "a0000000-0000-4000-8000-000000000002";
const id = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const JOB = id(900);
const OTHER_JOB = id(901);

function handoff(n: number, patch: Partial<Handoff> = {}, agent = 2): Handoff {
  return {
    id: id(n),
    projectId: PROJECT,
    kind: "manual-test",
    status: "open",
    requestedBy: { kind: "agent", agentSessionId: id(agent) },
    payload: {
      reason: "확인해 주세요",
      blockingTaskIds: [],
      independentWorkToContinue: [],
      options: [],
      recommendation: "진행",
      risks: [],
      preparedEnvironment: [],
      resumeCondition: "확인",
    },
    resolution: null,
    jobGoalId: JOB,
    round: 1,
    createdAt: "2026-10-30T01:00:00.000Z",
    updatedAt: null,
    resolvedAt: null,
    ...patch,
  };
}

function withAttachments(base: Handoff, attachments: HandoffAttachment[]): Handoff {
  return { ...base, payload: { ...base.payload, attachments } };
}

function view(n: number, jobGoalId: string | null): WorkspaceView {
  return {
    id: id(n),
    kind: jobGoalId === null ? "user" : "job",
    jobGoalId,
    name: `작업공간 ${n}`,
    layout: null,
    activePaneId: null,
    version: 1,
    createdAt: "2026-10-30T00:00:00.000Z",
    updatedAt: "2026-10-30T00:00:00.000Z",
  };
}

const panes: Record<string, string> = { [id(2)]: id(102), [id(3)]: id(103), [id(4)]: id(104) };
const paneOfAgent = (agentId: string) => panes[agentId] ?? null;
const paneOfProcess = (processId: string) => (processId === id(700) ? id(170) : null);

describe("check arrangement (AP-D048 step 4)", () => {
  it("orders a job's open requests: blocking first, then the oldest", () => {
    const old = handoff(1, { createdAt: "2026-10-30T01:00:00.000Z" });
    const blocking = handoff(2, {
      createdAt: "2026-10-30T03:00:00.000Z",
      payload: { ...old.payload, blockingTaskIds: [id(50)] },
    });
    const newer = handoff(3, { createdAt: "2026-10-30T02:00:00.000Z" });
    const closed = handoff(4, { status: "resolved" });
    const elsewhere = handoff(5, { jobGoalId: OTHER_JOB });
    const loose = handoff(6, { jobGoalId: null });
    expect(
      jobChecks([newer, closed, old, elsewhere, blocking, loose], JOB).map((check) => check.id),
    ).toEqual([id(2), id(1), id(3)]);
    expect(jobChecks([loose], null)).toEqual([]);
  });

  it("puts job workspaces that wait for a check first and keeps the rest in order", () => {
    const views = [view(10, id(910)), view(11, OTHER_JOB), view(12, id(912)), view(13, JOB)];
    const checks = [
      handoff(1, { createdAt: "2026-10-30T02:00:00.000Z" }),
      handoff(2, { jobGoalId: OTHER_JOB, createdAt: "2026-10-30T01:00:00.000Z" }),
    ];
    expect(orderJobViews(views, checks).map((candidate) => candidate.id)).toEqual([
      id(11),
      id(13),
      id(10),
      id(12),
    ]);
    // A blocking request goes ahead of an older one.
    const blocking = handoff(3, {
      createdAt: "2026-10-30T05:00:00.000Z",
      payload: { ...checks[0]!.payload, blockingTaskIds: [id(50)] },
    });
    expect(orderJobViews(views, [...checks, blocking]).map((candidate) => candidate.id)).toEqual([
      id(13),
      id(11),
      id(10),
      id(12),
    ]);
  });

  it("marks the Pane of an agent whose request no job workspace here shows", () => {
    const agents = [
      { id: id(2), paneId: id(102) },
      { id: id(3), paneId: id(103) },
      { id: id(4), paneId: null },
    ];
    const views = [view(10, JOB)];
    const marked = panesWithLooseChecks(
      [
        handoff(1, {}, 2),
        handoff(2, { jobGoalId: null }, 3),
        handoff(3, { jobGoalId: OTHER_JOB }, 2),
        handoff(4, { jobGoalId: null }, 4),
        handoff(5, { jobGoalId: null, status: "resolved" }, 3),
      ],
      agents,
      views,
    );
    expect([...marked].sort()).toEqual([id(102), id(103)]);
  });

  it("shows the requesting chat alone when nothing is attached", () => {
    const arrangement = checkArrangement([handoff(1)], paneOfAgent, paneOfProcess);
    expect(arrangement?.layout).toEqual({ type: "pane", paneId: id(102) });
    expect(arrangement?.attachments).toEqual([]);
  });

  it("puts attachments beside the chat: the attachment place over the shared process", () => {
    const check = withAttachments(handoff(1), [
      { kind: "process", processId: id(700), label: "미리보기 서버" },
      { kind: "doc", path: "docs/check-guide.md" },
      { kind: "url", url: "http://127.0.0.1:5173/tags" },
      { kind: "process", processId: id(799) },
    ]);
    const arrangement = checkArrangement([check], paneOfAgent, paneOfProcess)!;
    expect(arrangement.chatPaneIds).toEqual([id(102)]);
    expect(arrangement.processPaneIds).toEqual([id(170)]);
    expect(arrangement.attachments.map((entry) => entry.attachment.kind)).toEqual(["doc", "url"]);
    expect(arrangement.layout).toMatchObject({
      type: "split",
      direction: "horizontal",
      ratio: 0.5,
      first: { type: "pane", paneId: id(102) },
      second: {
        type: "split",
        direction: "vertical",
        first: { type: "slot", id: CHECK_ATTACHMENTS_SLOT_ID },
        second: { type: "pane", paneId: id(170) },
      },
    });
  });

  it("shows two requesting chats side by side, once each, before the attachments", () => {
    const first = withAttachments(handoff(1, {}, 2), [{ kind: "file", path: "src/tags.ts" }]);
    const second = handoff(2, {}, 3);
    const again = handoff(3, {}, 2);
    const arrangement = checkArrangement([first, second, again], paneOfAgent, paneOfProcess)!;
    expect(arrangement.chatPaneIds).toEqual([id(102), id(103)]);
    expect(viewPaneIds(arrangement.layout)).toEqual([id(102), id(103)]);
    expect(arrangement.layout).toMatchObject({
      type: "split",
      first: { type: "split", direction: "horizontal", ratio: 0.5 },
      second: { type: "slot", id: CHECK_ATTACHMENTS_SLOT_ID },
    });
    expect((arrangement.layout as { ratio: number }).ratio).toBeCloseTo(2 / 3);
  });

  it("keeps at most three chats and has nothing to show without a Pane here", () => {
    const four = [handoff(1, {}, 2), handoff(2, {}, 3), handoff(3, {}, 4), handoff(4, {}, 5)];
    const many = checkArrangement(four, (agentId) => panes[agentId] ?? id(105), paneOfProcess)!;
    expect(many.chatPaneIds).toHaveLength(3);
    expect(checkArrangement([handoff(1, {}, 9)], paneOfAgent, paneOfProcess)).toBeNull();
    expect(
      checkArrangement(
        [handoff(1, { requestedBy: { kind: "human" } })],
        paneOfAgent,
        paneOfProcess,
      ),
    ).toBeNull();
  });

  it("reads attachments where the requesting agent works", () => {
    const check = handoff(1);
    expect(attachmentProjectId(check, { projectId: PROJECT, workProjectId: WORKTREE })).toBe(
      WORKTREE,
    );
    expect(attachmentProjectId(check, { projectId: PROJECT, workProjectId: null })).toBe(PROJECT);
    expect(attachmentProjectId(check, undefined)).toBe(PROJECT);
  });
});
