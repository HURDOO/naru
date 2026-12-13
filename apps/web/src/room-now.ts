import { ROOM_LIMITS, type RoomView } from "@naru/contracts/naru-agent/v1/room";
import type { AgentWorking } from "./api";
import { liveActivity } from "./next-model";
import { excerpt, mergeDecision } from "./reading-model";
import { blockedTasks, returnEvents } from "./return-model";
import { lastPersonAct, roomTurns, type Turn } from "./stream-model";

export type TaskRow = RoomView["tasks"][number];

export function actionLabel(turn: Turn): string {
  switch (turn.kind) {
    case "request":
      return turn.handoff.payload.urgentReason
        ? "긴급"
        : turn.handoff.kind === "terminal-control"
          ? "터미널"
          : "답변";
    case "limit":
      return "인원";
    case "report":
      return "보고";
  }
}

export function turnTitle(item: Turn): string {
  switch (item.kind) {
    case "request":
      return excerpt(item.handoff.payload.urgentReason || item.handoff.payload.reason, 58);
    case "limit":
      return "작업자 한 명 더 부를까요?";
    case "report":
      return excerpt(item.talk.text);
  }
}

const states = {
  done: "완료",
  cancelled: "취소",
  failed: "실패",
  closed: "종료",
  stopped: "멈춤",
  answer: "답변 대기",
  blocked: "막힘",
  stale: "재검토 필요",
  order: "순서 대기",
  leadHold: "총괄 보류",
  checking: "총괄 확인 중",
  merge: "워크트리 보관",
  held: "따로 보관",
  review: "검토",
  dependency: "선행 대기",
  running: "작업 중",
  idle: "진행 기록",
  ready: "시작 가능",
  pending: "대기",
} as const;

function taskState(
  view: RoomView,
  { task, mergeReasons }: TaskRow,
  waiting: ReadonlySet<string>,
  live: boolean,
): keyof typeof states {
  if (task.status === "cancelled" || task.status === "failed") return task.status;
  if (task.status === "done") {
    if (view.completedAt !== null || view.room.stoppedAt !== null) return "done";
    const pending = view.mergeRequests.find(
      (m) => m.status === "open" && m.taskId === task.id && m.person !== "declined",
    );
    if (!pending) return "done";
    if (mergeReasons?.some((reason) => reason.startsWith("stale-"))) return "stale";
    const { lead } = mergeDecision(view, pending);
    return lead === "held"
      ? "leadHold"
      : lead === "queued"
        ? "order"
        : lead === "checking"
          ? "checking"
          : "done";
  }
  if (view.completedAt !== null) return "closed";
  if (view.room.stoppedAt !== null) return "stopped";
  if (waiting.has(task.id)) return "answer";
  if (task.status === "blocked") return "blocked";
  if (mergeReasons?.some((reason) => reason.startsWith("stale-"))) return "stale";
  const merge = view.mergeRequests.find((m) => m.status === "open" && m.taskId === task.id);
  if (merge?.person === "declined") return "held";
  if (merge) {
    const { lead } = mergeDecision(view, merge);
    if (lead === "held") return "leadHold";
    if (lead === "checking") return "checking";
    if (lead === "queued") return "order";
    return "merge";
  }
  if (task.status === "review") return "review";
  if (
    task.dependsOn.some(
      (id) => !view.tasks.some((r) => r.task.id === id && r.task.status === "done"),
    )
  )
    return "dependency";
  if (task.status === "running") return live ? "running" : "idle";
  return task.status === "ready" ? "ready" : "pending";
}

/** A reading of this room's records, never a generated plan or a new gate. */
export function roomNow(view: RoomView, working: ReadonlyMap<string, AgentWorking>) {
  const closed = view.completedAt !== null || view.room.stoppedAt !== null;
  const actions = roomTurns(view, (id) => working.has(id))
    .map((t) => t.turn)
    .filter((item) => item.kind !== "report");
  const questions = view.handoffs.filter((h) => h.status === "open");
  const waiting = new Set(questions.flatMap((h) => blockedTasks(view, h).map((task) => task.id)));
  // The person's action is already named at the top. Do not repeat the same wait as progress.
  const covered = new Set(
    actions.flatMap((a) => (a.kind === "request" ? [...a.handoff.payload.blockingTaskIds] : [])),
  );
  const active = closed
    ? []
    : view.agents.flatMap((agent) => {
        if (agent.role === "project-orchestrator" || agent.role === "main-orchestrator") return [];
        const activity = liveActivity(working.get(agent.id));
        return activity === null ? [] : [{ agent, activity }];
      });
  const rows = view.tasks
    .map((row) => {
      const { task } = row;
      const live = active.some((a) => a.agent.id === task.assigneeAgentSessionId);
      const phase = taskState(view, row, waiting, live);
      const problem = phase === "failed" || phase === "blocked" || phase === "stale";
      const at = row.lastProgressAt ?? task.updatedAt;
      return { row, state: states[phase], phase, problem, at };
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  const important = rows.filter((r) => r.problem);
  const current = rows.filter((r) =>
    ["running", "review", "order", "leadHold", "checking", "merge", "held", "idle"].includes(
      r.phase,
    ),
  );
  const done = rows.filter((r) => r.phase === "done");
  const finished = rows.filter((r) => r.row.task.status === "done").length;
  const ready = rows.find((r) => r.phase === "ready");
  const waitingRow = rows.find((r) => r.phase === "answer" || r.phase === "dependency");
  const featured = [...important.slice(0, 1), ...current.slice(0, 2)];
  // Keep room for a result and its next step even when multiple workers are running.
  if (waitingRow) featured.push(waitingRow);
  if (done[0]) featured.push(done[0]);
  if (ready) featured.push(ready);
  if (!featured.length && rows[0]) featured.push(rows[0]);
  const progress = featured.filter(
    ({ row, phase }) => !covered.has(row.task.id) || phase !== "answer",
  );
  const total = rows.filter((r) => r.phase !== "cancelled").length;
  const pending = rows.filter(
    (r) =>
      r.phase === "answer" ||
      r.phase === "order" ||
      r.phase === "leadHold" ||
      r.phase === "checking" ||
      r.phase === "dependency",
  ).length;
  const counts = [
    finished > 0 ? finished + "/" + total + " 완료" : null,
    pending > 0 ? pending + "개 대기" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const tests = rows
    .flatMap(({ row }) => (row.latestTest ? [{ task: row.task, test: row.latestTest }] : []))
    .sort((a, b) => b.test.createdAt.localeCompare(a.test.createdAt));
  const failed = tests.filter(({ test }) => test.exitCode !== null && test.exitCode !== 0);
  const report = view.talk.findLast(
    (t) => t.kind === "say" && t.authorAgentSessionId !== null && t.to.includes("person"),
  );
  const recovery = returnEvents([view], [], 0).find(
    (e) => e.kind === "check" || e.kind === "waiting",
  );
  return {
    actions,
    atExchangeLimit: !closed && view.exchanges >= ROOM_LIMITS.exchanges,
    active,
    rows,
    important,
    featured,
    progress,
    counts,
    report,
    recovery,
    failed,
    recentTest: tests[0],
    person: lastPersonAct(view),
  };
}
