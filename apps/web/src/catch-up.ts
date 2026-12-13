import type { AgentTask } from "@naru/contracts/naru-agent/v1";
import type { RoomView, Talk } from "@naru/contracts/naru-agent/v1/room";
import { excerpt, testResult } from "./reading-model";

const states: Record<AgentTask["status"], string> = {
  pending: "대기",
  ready: "시작 전",
  running: "진행",
  review: "검토",
  done: "완료",
  failed: "실패",
  blocked: "막힘",
  cancelled: "취소",
};

interface Step {
  status: AgentTask["status"];
  test?: { at: string; exitCode: number | null };
  reviews: string;
  merged?: string;
}

/** Only identifiers, timestamps and status codes. No message text, titles, paths or decisions. */
export interface Bookmark {
  id: string | null;
  at: string;
  steps: Record<string, Step>;
}

export function bookmark(talk: readonly Talk[], view?: RoomView): Bookmark {
  const last = talk.at(-1);
  const steps: Bookmark["steps"] = {};
  for (const { task, reviews, latestTest } of view?.tasks ?? []) {
    const merged = view?.mergeRequests.findLast(
      (m) => m.taskId === task.id && m.status === "merged",
    )?.id;
    steps[task.id] = {
      status: task.status,
      reviews: reviews?.map((r) => r.id).join(",") ?? "",
      ...(latestTest ? { test: { at: latestTest.createdAt, exitCode: latestTest.exitCode } } : {}),
      ...(merged ? { merged } : {}),
    };
  }
  return { id: last?.id ?? null, at: last?.createdAt ?? "", steps };
}

export function parseBookmark(raw: string | null): Bookmark | null {
  if (!raw) return null;
  try {
    const b = JSON.parse(raw) as Bookmark;
    if (
      !b ||
      (b.id !== null && typeof b.id !== "string") ||
      typeof b.at !== "string" ||
      (b.at && !Number.isFinite(Date.parse(b.at))) ||
      !b.steps ||
      typeof b.steps !== "object" ||
      Array.isArray(b.steps) ||
      Object.values(b.steps).some(
        (s) =>
          !s ||
          typeof s.status !== "string" ||
          !Object.hasOwn(states, s.status) ||
          typeof s.reviews !== "string" ||
          (s.merged !== undefined && typeof s.merged !== "string") ||
          (s.test !== undefined &&
            (!s.test ||
              typeof s.test.at !== "string" ||
              (s.test.exitCode !== null && !Number.isInteger(s.test.exitCode)))),
      )
    )
      return null;
    return b;
  } catch {
    return null;
  }
}

/** Older pages include their cursor. The live tail wins on overlap so receipts stay current. */
export function joinTalk(older: readonly Talk[], tail: readonly Talk[]) {
  const overlap = older.length && tail.length ? older.findIndex((t) => t.id === tail[0]!.id) : -1;
  const gap = older.length > 0 && tail.length > 0 && overlap === -1;
  const talk = older.length
    ? [...older.slice(0, overlap < 0 ? undefined : overlap), ...tail]
    : tail;
  return { talk, gap };
}

/** Slice in server order before human delivery times reorder the bubbles. */
export function incoming(talk: readonly Talk[], mark: Bookmark | null, now: number) {
  const index = mark?.id ? talk.findIndex((t) => t.id === mark.id) : -1;
  const recent =
    Date.parse(
      talk.findLast((t) => t.kind === "say" && t.authorAgentSessionId === null)?.createdAt ?? "",
    ) || 0;
  const since = mark ? Date.parse(mark.at) || 0 : Math.max(now - 86_400_000, recent);
  return talk.filter(
    (t, i) =>
      t.authorAgentSessionId !== null &&
      (t.kind === "say" || (t.kind === "watch" && !/^merge-lead:(yes|no):/u.test(t.text))) &&
      (index >= 0 ? i > index : Date.parse(t.createdAt) >= since),
  );
}

export function roomDelta(view: RoomView, mark: Bookmark | null, now: number) {
  const messages = incoming(view.talk, mark, now);
  const report =
    messages.findLast((t) => t.kind === "say" && t.to.includes("person")) ??
    messages.findLast((t) => t.kind === "say" && t.to.includes("all")) ??
    messages.findLast((t) => t.to.includes("person"));
  const current = bookmark(view.talk, view);
  const changes = view.tasks
    .flatMap((row) => {
      const { task, latestTest, reviews } = row;
      const next = current.steps[task.id]!;
      const prev = mark?.steps[task.id];
      const at = row.lastProgressAt ?? task.updatedAt;
      if (!mark && Date.parse(at) < now - 86_400_000) return [];
      const state = next.status !== prev?.status;
      const test =
        latestTest &&
        (latestTest.createdAt !== prev?.test?.at || latestTest.exitCode !== prev.test.exitCode);
      const merged = next.merged && next.merged !== prev?.merged;
      const review = next.reviews && next.reviews !== prev?.reviews;
      if (!state && !test && !merged && !review) return [];
      const issue = reviews?.find((r) => r.verdict !== "pass");
      const failed = latestTest && latestTest.exitCode !== null && latestTest.exitCode !== 0;
      const problem = !!(failed || issue || task.status === "failed" || task.status === "blocked");
      const status = states[task.status];
      const action = merged
        ? "합침"
        : state && prev
          ? states[prev.status] + " → " + status
          : review && issue
            ? "수정 요청"
            : review && reviews?.length === 2 && !state
              ? "검토 통과"
              : review && !state
                ? "검토 갱신"
                : status;
      const outcome =
        latestTest && (test || failed)
          ? "시험 " +
            (prev?.test && prev.test.exitCode !== latestTest.exitCode
              ? testResult(prev.test) + " → "
              : "") +
            testResult(latestTest)
          : null;
      return [
        {
          row,
          at,
          problem,
          action,
          outcome,
          issue: issue?.findings,
          summary: failed ? latestTest.summary : undefined,
        },
      ];
    })
    .sort((a, b) => Number(b.problem) - Number(a.problem) || b.at.localeCompare(a.at));
  const asks = view.handoffs
    .filter((h) => h.status === "open")
    .sort((a, b) => Number(!!b.payload.urgentReason) - Number(!!a.payload.urgentReason));
  const first = changes[0];
  const result = first
    ? [excerpt(first.row.task.title, 30), first.action, first.outcome].filter(Boolean).join(" · ")
    : null;
  const headline = first?.problem ? result : report ? excerpt(report.text, 68) : result;
  const at = [messages.at(-1)?.createdAt ?? "", ...changes.map((c) => c.at)].sort().at(-1)!;
  const partial = view.earlier && (!mark?.id || !view.talk.some((t) => t.id === mark.id));
  return {
    messages,
    report,
    changes,
    asks,
    headline,
    result,
    at,
    partial,
    count: messages.length + (partial && messages.length ? "+" : ""),
  };
}
