import type { Handoff, SharedProcess } from "@naru/contracts/naru-agent/v1";
import type { InboxItem } from "./agent-model";

/** Requests only a person's hands can do (AP-D074); decisions stay in "나를 기다리는 것". */
const HAND_KINDS: ReadonlySet<Handoff["kind"]> = new Set([
  "terminal-control",
  "security-or-external",
  "manual-test",
]);
const LIVE: ReadonlySet<SharedProcess["status"]> = new Set(["starting", "running"]);

/** One thing waiting for the person's hands, in the order they came. */
export interface HumanTurn {
  readonly key: string;
  readonly item: InboxItem;
  /** What to do, in a line. */
  readonly what: string;
  /** Who waits for it. */
  readonly agentSessionId: string | null;
  readonly projectId: string | null;
  readonly jobGoalId: string | null;
  /** Since when it waits; null for a tool approval (the runtime does not say). */
  readonly since: string | null;
  /** What happens once it is done, in the agent's words; null when it did not say. */
  readonly next: string | null;
  /** The terminal it is about, if any. */
  readonly process: SharedProcess | null;
  /** That terminal ended or was lost to a restart; the agent prepares it again. */
  readonly lost: boolean;
}

/**
 * 사람 차례 (AP-D065, AP-D074): tool approvals an agent is stopped on, then terminal input,
 * outside steps and hands-on checks, oldest first.
 */
export function humanTurns(
  inbox: readonly InboxItem[],
  processes: readonly SharedProcess[],
): HumanTurn[] {
  const turns: HumanTurn[] = [];
  for (const item of inbox) {
    if (item.kind === "approval") {
      turns.push({
        key: item.key,
        item,
        what: `도구 승인: ${item.approval.summary ?? item.approval.kind}`,
        agentSessionId: item.agent.id,
        projectId: item.projectId,
        jobGoalId: null,
        since: null,
        next: null,
        process: null,
        lost: false,
      });
    } else if (item.kind === "handoff" && HAND_KINDS.has(item.handoff.kind)) {
      const { handoff } = item;
      const processId = handoff.payload.attachments?.find(
        (attachment) => attachment.kind === "process",
      );
      const process =
        processId?.kind === "process"
          ? (processes.find((candidate) => candidate.id === processId.processId) ?? null)
          : null;
      turns.push({
        key: item.key,
        item,
        what: firstLine(handoff.payload.reason),
        agentSessionId:
          handoff.requestedBy.kind === "agent" ? handoff.requestedBy.agentSessionId : null,
        projectId: item.projectId,
        jobGoalId: handoff.jobGoalId ?? null,
        since: handoff.updatedAt ?? handoff.createdAt,
        next: handoff.payload.resumeCondition,
        process,
        lost: process !== null && !LIVE.has(process.status),
      });
    }
  }
  // Approvals first: an agent is stopped on them right now. Then the oldest request.
  return turns.sort((a, b) => {
    if ((a.since === null) !== (b.since === null)) return a.since === null ? -1 : 1;
    return (a.since ?? "").localeCompare(b.since ?? "");
  });
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? text
  );
}
