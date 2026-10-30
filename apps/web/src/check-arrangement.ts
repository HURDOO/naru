import type {
  WorkspaceView,
  WorkspaceViewLayoutNode,
  WorkspaceViewSlotNode,
} from "@naru/contracts";
import type { AgentSession, Handoff, HandoffAttachment } from "@naru/contracts/naru-agent/v1";

/**
 * The check arrangement (AP-D048 step 4): opening a job workspace with open check requests shows
 * the requesting agents' chats in front and the attachments beside them. It is worked out on screen
 * only. The workspace's own arrangement is never changed, so it comes back once the requests close.
 */

/** The place for file, document and link attachments; it is not a Pane, so it is never saved. */
export const CHECK_ATTACHMENTS_SLOT_ID = "check-attachments";
/** More chats than this side by side get too narrow; the rest stay in the workspace. */
export const CHECK_CHAT_LIMIT = 3;

/** Blocking requests first, then the oldest (AP-D048). */
export function compareChecks(left: Handoff, right: Handoff): number {
  const blocking = Number(isBlocking(right)) - Number(isBlocking(left));
  if (blocking !== 0) return blocking;
  return left.createdAt.localeCompare(right.createdAt);
}

export function isBlocking(handoff: Handoff): boolean {
  return handoff.payload.blockingTaskIds.length > 0;
}

/** A job's open requests, in the order the person should look at them. */
export function jobChecks(handoffs: readonly Handoff[], jobGoalId: string | null): Handoff[] {
  if (jobGoalId === null) return [];
  return handoffs
    .filter((handoff) => handoff.status === "open" && handoff.jobGoalId === jobGoalId)
    .sort(compareChecks);
}

/**
 * Job workspaces with open requests first, in the order of their first request; the rest keep their
 * order. Workspaces the person made are left alone.
 */
export function orderJobViews(
  views: readonly WorkspaceView[],
  handoffs: readonly Handoff[],
): WorkspaceView[] {
  const first = new Map<string, Handoff>();
  for (const view of views) {
    const check = jobChecks(handoffs, view.jobGoalId ?? null)[0];
    if (check !== undefined) first.set(view.id, check);
  }
  return views
    .map((view, index) => ({ view, index, check: first.get(view.id) }))
    .sort((left, right) => {
      if (left.check !== undefined && right.check !== undefined) {
        return compareChecks(left.check, right.check) || left.index - right.index;
      }
      if (left.check !== undefined) return -1;
      if (right.check !== undefined) return 1;
      return left.index - right.index;
    })
    .map((entry) => entry.view);
}

/**
 * Requests outside any job show on their agent's Pane instead (AP-D048): the Panes whose agent has
 * an open request that no job workspace here shows.
 */
export function panesWithLooseChecks(
  handoffs: readonly Handoff[],
  agents: readonly Pick<AgentSession, "id" | "paneId">[],
  views: readonly WorkspaceView[],
): Set<string> {
  const jobs = new Set(views.flatMap((view) => (view.jobGoalId == null ? [] : [view.jobGoalId])));
  const panes = new Set<string>();
  for (const handoff of handoffs) {
    if (handoff.status !== "open" || handoff.requestedBy.kind !== "agent") continue;
    if (handoff.jobGoalId != null && jobs.has(handoff.jobGoalId)) continue;
    const agentId = handoff.requestedBy.agentSessionId;
    const paneId = agents.find((agent) => agent.id === agentId)?.paneId;
    if (paneId != null) panes.add(paneId);
  }
  return panes;
}

export interface CheckArrangement {
  readonly layout: WorkspaceViewLayoutNode;
  /** The requesting agents' Panes, in front. */
  readonly chatPaneIds: readonly string[];
  /** Shared processes attached to the requests, beside the chats. */
  readonly processPaneIds: readonly string[];
  /** Files, documents and links to show in the attachment place, with their request. */
  readonly attachments: readonly CheckAttachment[];
}

export interface CheckAttachment {
  readonly handoff: Handoff;
  readonly attachment: Exclude<HandoffAttachment, { kind: "process" }>;
}

/**
 * The arrangement for some requests, or null when none of their agents has a Pane here.
 * `paneOfAgent` and `paneOfProcess` answer with Panes of this workspace only.
 */
export function checkArrangement(
  checks: readonly Handoff[],
  paneOfAgent: (agentSessionId: string) => string | null,
  paneOfProcess: (processId: string) => string | null,
): CheckArrangement | null {
  const chatPaneIds: string[] = [];
  const processPaneIds: string[] = [];
  const attachments: CheckAttachment[] = [];
  for (const handoff of checks) {
    if (handoff.requestedBy.kind !== "agent") continue;
    const paneId = paneOfAgent(handoff.requestedBy.agentSessionId);
    if (paneId === null) continue;
    if (!chatPaneIds.includes(paneId)) {
      if (chatPaneIds.length >= CHECK_CHAT_LIMIT) continue;
      chatPaneIds.push(paneId);
    }
    for (const attachment of handoff.payload.attachments ?? []) {
      if (attachment.kind === "process") {
        const processPane = paneOfProcess(attachment.processId);
        if (
          processPane !== null &&
          !processPaneIds.includes(processPane) &&
          !chatPaneIds.includes(processPane)
        ) {
          processPaneIds.push(processPane);
        }
      } else {
        attachments.push({ handoff, attachment });
      }
    }
  }
  if (chatPaneIds.length === 0) return null;
  const chats = row(
    "chats",
    chatPaneIds.map((paneId) => paneNode(paneId)),
    "horizontal",
  )!;
  const side = row(
    "side",
    [
      ...(attachments.length > 0 ? [attachmentSlot()] : []),
      ...processPaneIds.map((paneId) => paneNode(paneId)),
    ],
    "vertical",
  );
  const layout: WorkspaceViewLayoutNode =
    side === null
      ? chats
      : {
          type: "split",
          id: "check-split-main",
          direction: "horizontal",
          ratio: chatShare(chatPaneIds.length),
          first: chats,
          second: side,
        };
  return { layout, chatPaneIds, processPaneIds, attachments };
}

export function isAttachmentSlot(slot: WorkspaceViewSlotNode): boolean {
  return slot.id === CHECK_ATTACHMENTS_SLOT_ID;
}

/** Where an agent works (AP-D049): its worktree if it has one, otherwise its project. */
export function attachmentProjectId(
  handoff: Handoff,
  requester: Pick<AgentSession, "projectId" | "workProjectId"> | undefined,
): string | null {
  return requester?.workProjectId ?? requester?.projectId ?? handoff.projectId;
}

/** One chat gets half; two or three get more, so each stays wide enough to read. */
function chatShare(chats: number): number {
  return Math.min(0.75, Math.max(0.5, chats / (chats + 1)));
}

function paneNode(paneId: string): WorkspaceViewLayoutNode {
  return { type: "pane", paneId };
}

function attachmentSlot(): WorkspaceViewSlotNode {
  // The slot's Pane kind is never used: the attachment place renders instead of a starter.
  return {
    type: "slot",
    id: CHECK_ATTACHMENTS_SLOT_ID,
    pane: { kind: "terminal", launchProfile: "shell" },
  };
}

/** Equal parts in one direction, as a chain of splits with stable ids. */
function row(
  name: string,
  nodes: readonly WorkspaceViewLayoutNode[],
  direction: "horizontal" | "vertical",
  depth = 0,
): WorkspaceViewLayoutNode | null {
  const [first, ...rest] = nodes;
  if (first === undefined) return null;
  if (rest.length === 0) return first;
  return {
    type: "split",
    id: `check-split-${name}-${depth}`,
    direction,
    ratio: 1 / nodes.length,
    first,
    second: row(name, rest, direction, depth + 1)!,
  };
}
