import type { Handoff, StallCause } from "@naru/contracts/naru-agent/v1";
import type { RoomView, MergeRequest } from "@naru/contracts/naru-agent/v1/room";
import type { WorkPreviewView } from "./api";
import type { RoomTurn } from "./stream-model";

export const causeText: Record<StallCause, string> = {
  "orchestrator-down": "총괄 연결이 끊겼어요",
  "no-review": "검토 결과를 기다려요",
  "assignee-down": "담당자 연결이 끊겼어요",
  unassigned: "담당자가 없어요",
  "assignee-idle": "담당자가 쉬고 있어요",
  blocked: "작업이 막혔어요",
  "no-activity": "진행 기록이 없어요",
  "not-read": "지시가 전달되지 않았어요",
};

export function cardKey(view: RoomView, turn: RoomTurn): string {
  const t = turn.turn;
  return [
    view.room.id,
    t.kind,
    t.kind === "request" ? t.handoff.id : t.kind === "merge" ? t.merge.id : t.at,
  ].join("-");
}

export function decisionKey(handoff: Handoff, seen: string | null): string {
  return [handoff.id, handoff.round ?? 1, seen ?? "plain"].join(":");
}

export function describeChange(previous: Handoff, next: Handoff): string[] {
  const changes: string[] = [];
  if (previous.payload.reason !== next.payload.reason) changes.push("질문이 바뀌었어요");
  for (const item of previous.payload.options) {
    const now = next.payload.options.find((o) => o.label === item.label);
    if (!now) changes.push(item.label + " 제외");
    else if (item.description !== now.description)
      changes.push(item.label + " · " + item.description + " → " + now.description);
    else if (item.draftId !== now.draftId) changes.push(item.label + " 시안 교체");
  }
  for (const item of next.payload.options) {
    if (!previous.payload.options.some((o) => o.label === item.label))
      changes.push(item.label + " 추가");
  }
  return changes;
}

export interface ReturnEvent {
  readonly id: string;
  readonly roomId: string | null;
  readonly title: string;
  readonly at: string;
  readonly kind:
    | "test"
    | "answered"
    | "delivered"
    | "read"
    | "done"
    | "review"
    | "resumed"
    | "preview"
    | "check"
    | "waiting";
}

export function returnEvents(
  rooms: readonly RoomView[],
  previews: readonly WorkPreviewView[],
  since: number,
): ReturnEvent[] {
  const events: ReturnEvent[] = [];
  for (const view of rooms) {
    const roomId = view.room.id;
    for (const question of view.handoffs) {
      const answer = question.resolution;
      if (question.status !== "resolved" || !answer || !question.resolvedAt) continue;
      const receipt = view.handoffReceipts?.find(
        (r) =>
          r.handoffId === question.id &&
          question.requestedBy.kind === "agent" &&
          question.requestedBy.agentSessionId === r.agentSessionId,
      );
      const words = answer.decision.replace(/\s+/gu, " ").trim();
      events.push({
        id: question.id,
        roomId,
        title:
          (view.room.title ?? "답변") +
          " · " +
          (words.length > 100 ? words.slice(0, 97) + "…" : words),
        kind: receipt?.readAt ? "read" : receipt?.deliveredAt ? "delivered" : "answered",
        at: receipt?.readAt ?? receipt?.deliveredAt ?? question.resolvedAt,
      });
    }
    for (const { task, latestTest } of view.tasks) {
      if (latestTest) {
        const result =
          latestTest.exitCode === null
            ? "결과 미기재"
            : latestTest.exitCode === 0
              ? "통과"
              : "실패";
        events.push({
          id: "test-" + task.id,
          roomId,
          title:
            task.title +
            " · " +
            result +
            (latestTest.summary ? " · " + latestTest.summary.slice(0, 120) : ""),
          at: latestTest.createdAt,
          kind: "test",
        });
      }
      if (task.status === "done" || task.status === "review") {
        events.push({
          id: task.id,
          roomId,
          title: task.title,
          at: task.updatedAt,
          kind: task.status,
        });
      }
    }
    for (const note of view.recoveries ?? []) {
      const task = view.tasks.find((t) => t.task.id === note.taskId)?.task;
      const name = task?.title ?? "전달 대기";
      const who = note.recipient === "worker" ? "담당자" : "총괄";
      if (note.progressedAt !== null) {
        events.push({
          id: note.id,
          roomId,
          title:
            name +
            " · " +
            who +
            "에게 알린 뒤 " +
            (task ? "진행 기록이 생겼어요" : "지시가 전달됐어요"),
          at: note.progressedAt,
          kind: "resumed",
        });
      } else if (
        view.completedAt === null &&
        view.room.stoppedAt === null &&
        !view.handoffs.some(
          (h) => h.status === "open" && task && h.payload.blockingTaskIds.includes(task.id),
        )
      ) {
        events.push({
          id: note.id,
          roomId,
          title: name + " · " + causeText[note.cause] + " · " + who + "에게 알림",
          at: note.lastNoteAt,
          kind: note.stage === "person" ? "check" : "waiting",
        });
      }
    }
  }
  for (const preview of previews) {
    const restart = preview.autoRestart;
    if (!restart || preview.state !== "running") continue;
    const view = rooms.find((v) => v.tasks.some((t) => t.workProjectId === preview.workProjectId));
    events.push({
      id: "preview-" + preview.workProjectId,
      roomId: view?.room.id ?? null,
      at: restart.at,
      kind: "preview",
      title:
        preview.name +
        " · " +
        (restart.samePort ? "기존 포트" : "새 포트") +
        "에서 다시 응답해요" +
        (preview.commit ? " · " + preview.commit.slice(0, 8) : ""),
    });
  }
  return events
    .filter((e) => e.kind === "check" || e.kind === "waiting" || Date.parse(e.at) > since)
    .sort(
      (a, b) => Number(b.kind === "check") - Number(a.kind === "check") || b.at.localeCompare(a.at),
    );
}

export function mergePaused(view: RoomView, request: MergeRequest, asLead = false) {
  return (
    view.tasks
      .find((row) => row.task.id === request.taskId)
      ?.mergeReasons?.some(
        (reason) =>
          reason.startsWith("stale-") ||
          reason.includes("-review") ||
          reason.startsWith("open-handoff-") ||
          reason === "room-closed" ||
          (reason === "other-room-first" && (asLead || request.lead === "ok")),
      ) ?? false
  );
}

export function blockedSteps(view: RoomView, handoff: Handoff) {
  const blocked = new Set(handoff.payload.blockingTaskIds);
  for (let before = -1; before !== blocked.size;) {
    before = blocked.size;
    for (const { task } of view.tasks)
      if (task.dependsOn.some((id) => blocked.has(id))) blocked.add(task.id);
  }
  return view.tasks
    .filter(
      ({ task }) => blocked.has(task.id) && task.status !== "done" && task.status !== "cancelled",
    )
    .map(({ task }) => task.title);
}
