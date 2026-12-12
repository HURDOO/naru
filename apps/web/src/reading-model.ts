import type { Handoff } from "@naru/contracts/naru-agent/v1";
import type { MergeRequest, RoomView } from "@naru/contracts/naru-agent/v1/room";
import { oneLine } from "./next-model";

const characters = new Intl.Segmenter("ko", { granularity: "grapheme" });

/** Always a prefix. Never split a file name on a period or pick a sentence out of context. */
export function excerpt(text: string, limit = 76): string {
  const line = oneLine(text);
  if (line.length <= limit) return line;
  let count = 0;
  for (const { index } of characters.segment(line)) {
    if (count++ === limit) return line.slice(0, index).trimEnd() + "…";
  }
  return line;
}

export function readingPreview(text: string, limit = 76) {
  const lead = excerpt(text, limit);
  return { lead, more: lead !== text.trim() };
}

export function needsFullRequest(handoff: Handoff): boolean {
  return (
    handoff.kind === "security-or-external" ||
    handoff.kind === "terminal-control" ||
    !!handoff.payload.urgentReason
  );
}

/** Keep instructions for sensitive actions complete, including text after a blank line. */
export function requestPreview(handoff: Handoff) {
  const { reason } = handoff.payload;
  return needsFullRequest(handoff) ? { lead: reason, more: false } : readingPreview(reason);
}

export function testResult(test: { readonly exitCode: number | null }): string {
  return test.exitCode === null ? "결과 미기재" : test.exitCode === 0 ? "통과" : "실패";
}

export function mergeSubject(view: RoomView, merge: MergeRequest): string {
  const title = view.tasks.find(({ task }) => task.id === merge.taskId)?.task.title;
  if (mergeDecision(view, merge).lead !== "ready") return excerpt(title?.trim() || "작업 변경", 64);
  const note = oneLine(merge.note);
  // Older notes can be an entire report in one paragraph. Use the task's own name in that case.
  const what = note && note.length <= 64 ? note : excerpt(title?.trim() || merge.note, 64);
  return what;
}

/** A worker's proposal is for the lead first. Only an unanswered lead can be stood in for. */
export function mergeDecision(view: RoomView, request: MergeRequest) {
  const reasons = view.tasks.find(({ task }) => task.id === request.taskId)?.mergeReasons ?? [];
  const lead =
    request.lead === "wait" || reasons.includes("lead-wait")
      ? "held"
      : reasons.includes("other-room-first") || request.overlaps?.some((m) => m.lead === "ok")
        ? "queued"
        : request.lead !== "ok" || reasons.includes("missing-lead-ok")
          ? "checking"
          : "ready";
  const blocked =
    view.completedAt !== null ||
    view.room.stoppedAt !== null ||
    request.status !== "open" ||
    request.person === "declined" ||
    reasons.some(
      (reason) =>
        reason.startsWith("stale-") ||
        reason.includes("-review") ||
        reason.startsWith("open-handoff-") ||
        reason === "room-closed",
    );
  const forPerson = request.status === "open" && request.person === null && lead === "ready";
  return {
    lead,
    forPerson,
    canApprove: forPerson && !blocked,
    canStandIn: request.lead === null && lead === "checking" && !blocked,
  };
}

export function mergeHeadline(view: RoomView, merge: MergeRequest): string {
  const what = mergeSubject(view, merge);
  if (!mergeDecision(view, merge).canApprove) return what ? "합치기 대기 · " + what : "합치기 대기";
  return what ? "합칠까요? " + what : "합칠까요?";
}

export function mergeSummary(view: RoomView, merge: MergeRequest) {
  const row = view.tasks.find(({ task }) => task.id === merge.taskId);
  const reasons = row?.mergeReasons ?? [];
  const reviews = (["correctness", "intent"] as const).map((kind) => {
    const review = row?.reviews?.findLast((r) => r.kind === kind);
    const stale = reasons.some((r) => r.startsWith("stale-" + kind));
    const status = stale
      ? "재검토 필요"
      : !review || reasons.includes(`missing-${kind}-review`)
        ? "검토 전"
        : review.verdict === "pass" && !reasons.some((r) => r.startsWith(kind + "-review-"))
          ? "통과"
          : "수정 필요";
    return {
      kind,
      label: kind === "intent" ? "의도" : "정확성",
      status,
      findings: review?.findings,
    };
  });
  const pending = reviews.filter((r) => r.status !== "통과");
  const stale = reasons.some((r) => r.startsWith("stale-"));
  const { lead } = mergeDecision(view, merge);
  const person =
    merge.person === "approved" ? "내 승인 완료" : merge.person === "declined" ? "내가 보류" : null;
  const test = row?.latestTest;
  const testStatus = test ? testResult(test) : null;
  const warnings: string[] = [];
  if (stale) warnings.push("커밋이나 지시가 바뀌었어요. 다시 검토하고 요청해야 해요.");
  if (reasons.includes("room-closed")) warnings.push("이 방의 작업이 멈췄어요.");
  if (reasons.some((r) => r.startsWith("open-handoff-"))) warnings.push("먼저 답할 질문이 있어요.");
  if (reasons.includes("other-room-first") && !merge.overlaps?.some((o) => o.lead === "ok"))
    warnings.push("다른 방이 먼저 합쳐요.");
  for (const item of pending) {
    if (stale && item.status === "재검토 필요") continue;
    const detail =
      item.status === "수정 필요" && item.findings ? " · " + excerpt(item.findings, 56) : "";
    warnings.push(item.label + " " + item.status + detail);
  }
  if (testStatus === "실패")
    warnings.push("최근 시험 보고 실패" + (test?.summary ? " · " + excerpt(test.summary, 56) : ""));
  if (lead === "held")
    warnings.push("총괄 보류" + (merge.leadNote ? " · " + excerpt(merge.leadNote, 56) : ""));
  const statuses = [
    !pending.length && !stale ? "정확성·의도 통과" : null,
    lead === "ready" ? "총괄 허락" : lead === "checking" ? "총괄 확인 중" : null,
    person,
  ]
    .filter(Boolean)
    .join(" · ");
  return { row, reviews, warnings, statuses, testStatus };
}

/** Attachment paths are relative to the requester's work place. Do not guess on a collision. */
export function attachedDocument(view: RoomView, handoff: Handoff, path: string) {
  const candidates = view.documents.filter((item) => item.path === path);
  const requester = handoff.requestedBy;
  const author =
    requester.kind === "agent"
      ? view.agents.find((a) => a.id === requester.agentSessionId)
      : undefined;
  if (author?.workProjectId)
    return candidates.find((d) => d.workProjectId === author.workProjectId);
  if (candidates.length !== 1) return undefined;
  const document = candidates[0]!;
  const work = view.tasks.find((r) => r.workProjectId === document.workProjectId);
  return (author?.projectId ?? handoff.projectId) ===
    (work?.task.projectId ?? document.workProjectId)
    ? document
    : undefined;
}
