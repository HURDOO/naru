import {
  StallCauseSchema,
  type AgentEvent,
  type AgentTask,
  type StallCause,
} from "@naru/contracts/naru-agent/v1";
import { ROOM_LIMITS, type RoomRecovery, type RoomView } from "@naru/contracts/naru-agent/v1/room";

export interface PendingWord {
  readonly id: string;
  readonly agentSessionId: string;
  readonly createdAt: string;
}

export interface RoomCheck {
  readonly scope: string;
  readonly projectId: string;
  readonly roomId: string;
  readonly cause: StallCause;
  readonly taskId: string | null;
  readonly agentSessionId: string | null;
  readonly lastProgressAt: string;
  readonly recipient: "worker" | "lead";
}

const open = (task: AgentTask) => task.status !== "done" && task.status !== "cancelled";

/** Rebuild one history per pause, including after a server restart. A wakeup is not progress. */
export function roomRecoveries(
  events: readonly AgentEvent[],
  tasks: RoomView["tasks"],
  deliveredAt: (talkId: string, agentId: string) => string | null,
  firstActivity: (taskId: string, seq: number) => string | null,
): RoomRecovery[] {
  const notes = new Map<string, RoomRecovery>();
  for (const event of events) {
    const { scope, lastProgressAt, minutes, agentSessionId, taskId, stage, recipient } = event.data;
    const cause = StallCauseSchema.safeParse(event.data.cause);
    if (
      typeof scope !== "string" ||
      typeof lastProgressAt !== "string" ||
      !cause.success ||
      typeof minutes !== "number"
    )
      continue;
    const key = scope + "@" + lastProgressAt;
    const previous = notes.get(key);
    const progress =
      typeof taskId === "string"
        ? firstActivity(taskId, event.seq)
        : typeof agentSessionId === "string" && scope.startsWith("word:")
          ? deliveredAt(scope.split(":")[1]!, agentSessionId)
          : null;
    // A new question or human answer ends a prior wait but does not prove work resumed.
    if (
      typeof taskId === "string" &&
      progress === null &&
      (tasks.find((item) => item.task.id === taskId)?.lastProgressAt ?? "") > lastProgressAt
    )
      continue;
    notes.set(key, {
      id: previous?.id ?? event.id,
      scope,
      agentSessionId: typeof agentSessionId === "string" ? agentSessionId : null,
      recipient: previous?.recipient ?? (recipient === "worker" ? "worker" : "lead"),
      since: previous?.since ?? event.createdAt,
      lastNoteAt: event.createdAt,
      stage: stage === "person" ? "person" : "orchestrator",
      cause: cause.data,
      taskId: typeof taskId === "string" ? taskId : null,
      minutes,
      lastProgressAt,
      progressedAt: progress != null && progress > lastProgressAt ? progress : null,
    });
  }
  return [...notes.values()].reverse();
}

/** One candidate per independently runnable step. Never infer work from mere silence. */
export function roomChecks(
  view: RoomView,
  unread: readonly PendingWord[],
  busy: (id: string) => boolean,
  pendingContract: (projectId: string) => boolean,
  externalDependency: (taskId: string) => AgentTask | null,
): RoomCheck[] {
  if (
    view.completedAt !== null ||
    view.room.stoppedAt !== null ||
    view.exchanges >= ROOM_LIMITS.exchanges
  )
    return [];
  const result: RoomCheck[] = [];
  const roomId = view.room.id;
  const agents = new Map(view.agents.map((agent) => [agent.id, agent]));
  const unavailable = (id: string) =>
    busy(id) || agents.get(id)?.humanHoldSince != null || Boolean(agents.get(id)?.native);
  const handoffs = view.handoffs.filter((h) => h.status === "open");
  const blocked = new Set(handoffs.flatMap((h) => h.payload.blockingTaskIds));
  const mergeByTask = new Map(
    view.mergeRequests.filter((m) => m.status === "open").map((m) => [m.taskId, m]),
  );
  const taskById = new Map(view.tasks.map(({ task }) => [task.id, task]));
  const assigned = new Set<string>();
  for (const { task, reviews, lastProgressAt, mergeReasons, workProjectId } of view.tasks) {
    if (!open(task)) continue;
    const id = task.assigneeAgentSessionId;
    if (id !== null) assigned.add(id);
    if (
      blocked.has(task.id) ||
      pendingContract(task.projectId) ||
      (id !== null && (unavailable(id) || view.room.limitAsk?.by === id))
    )
      continue;
    const dependencies = task.dependsOn.map((dep) => taskById.get(dep) ?? externalDependency(dep));
    if (dependencies.some((dep) => dep?.status !== "done")) continue;
    const agent = id === null ? undefined : agents.get(id);
    const live =
      agent !== undefined &&
      !agent.retiredAt &&
      ["starting", "active", "idle"].includes(agent.status);
    const waitingReview =
      task.status === "review" &&
      (["intent", "correctness"].some(
        (kind) => reviews?.filter((review) => review.kind === kind).at(-1)?.verdict !== "pass",
      ) ||
        mergeReasons?.some((reason) => reason.startsWith("stale-")));
    // Work reviewed before the map was installed can still be in review. It needs no
    // integration nudge, even after the person decides to keep it separate.
    if (task.status === "review" && !waitingReview && workProjectId !== null) continue;
    const merge = mergeByTask.get(task.id);
    if (
      merge &&
      !waitingReview &&
      (merge.person === null || merge.lead === "wait" || mergeReasons?.includes("other-room-first"))
    )
      continue;
    if (
      waitingReview &&
      view.agents.some((a) => a.taskId === task.id && a.role === "reviewer" && unavailable(a.id))
    )
      continue;
    const cause = waitingReview
      ? "no-review"
      : task.status === "blocked"
        ? "blocked"
        : id === null
          ? "unassigned"
          : live
            ? "assignee-idle"
            : "assignee-down";
    const last = [lastProgressAt ?? task.updatedAt, ...dependencies.map((d) => d?.updatedAt ?? "")]
      .sort()
      .at(-1)!;
    result.push({
      roomId,
      scope: "task:" + task.id,
      projectId: task.projectId,
      taskId: task.id,
      agentSessionId: id,
      lastProgressAt: last,
      cause,
      recipient: cause === "assignee-idle" ? "worker" : "lead",
    });
  }
  // Before a task exists, a concrete undelivered instruction is evidence. A quiet conversation is not.
  for (const word of unread) {
    const id = word.agentSessionId;
    const agent = agents.get(id);
    if (
      assigned.has(id) ||
      unavailable(id) ||
      !agent?.projectId ||
      agent.retiredAt ||
      pendingContract(agent.projectId)
    )
      continue;
    if (handoffs.some((h) => h.requestedBy.kind === "agent" && h.requestedBy.agentSessionId === id))
      continue;
    assigned.add(id);
    result.push({
      roomId,
      scope: "word:" + word.id + ":" + id,
      projectId: agent.projectId,
      taskId: null,
      agentSessionId: id,
      lastProgressAt: word.createdAt,
      cause: "not-read",
      recipient: "lead",
    });
  }
  return result;
}
