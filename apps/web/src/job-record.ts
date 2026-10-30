import type {
  AgentTaskDetail,
  Handoff,
  JobReport,
  JobReportCheck,
  JobTestStep,
  Review,
} from "@naru/contracts/naru-agent/v1";
import type { AgentJob, JobRecord } from "./api";

/**
 * The result screen and the job flow (AP-D052): one job's record read as what happened, in order,
 * and its tasks grouped into steps by when they ran.
 */

export type RecordTone = "plain" | "green" | "amber" | "red" | "accent";

export interface RecordChip {
  readonly label: string;
  readonly tone: RecordTone;
}

export interface TimelineEntry {
  readonly key: string;
  readonly at: string;
  /** When it ended, for work that took a while. */
  readonly until: string | null;
  /** Who: the person, or an agent by its session id. */
  readonly actor: { readonly kind: "person" } | { readonly kind: "agent"; readonly id: string };
  /** An arrow to the person ("→ 나") for what an agent asked them. */
  readonly toPerson: boolean;
  readonly title: string;
  readonly quote: string | null;
  readonly chips: readonly RecordChip[];
}

const REVIEW_KIND: Record<Review["kind"], string> = { correctness: "정확성", intent: "의도" };

/** The latest review of each kind, oldest kind first. */
export function latestReviews(reviews: readonly Review[]): Review[] {
  const latest = new Map<Review["kind"], Review>();
  for (const review of [...reviews].sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  )) {
    latest.set(review.kind, review);
  }
  return (["correctness", "intent"] as const).flatMap((kind) => latest.get(kind) ?? []);
}

/** What a task left, as chips: commits, test results, reviews (with a fix in between) and merge. */
export function taskChips(detail: AgentTaskDetail): RecordChip[] {
  const chips: RecordChip[] = [];
  const commits = detail.artifacts.filter((artifact) => artifact.kind === "commit").length;
  if (commits > 0) chips.push({ label: `커밋 ${commits}`, tone: "plain" });
  const tests = detail.artifacts.filter((artifact) => artifact.kind === "test-result");
  for (const test of tests.slice(-1)) {
    const failed = test.exitCode !== null && test.exitCode !== 0;
    chips.push({ label: failed ? "테스트 실패" : "테스트 통과", tone: failed ? "red" : "green" });
  }
  for (const review of latestReviews(detail.reviews)) {
    const fixed = detail.reviews.some(
      (earlier) => earlier.kind === review.kind && earlier.verdict !== "pass",
    );
    const label = `리뷰 ${REVIEW_KIND[review.kind]}`;
    chips.push(
      review.verdict === "pass"
        ? {
            label: fixed ? `${label} 고친 뒤 통과` : `${label} 통과`,
            tone: fixed ? "amber" : "green",
          }
        : review.verdict === "needs-changes"
          ? { label: `${label} 고칠 점`, tone: "amber" }
          : { label: `${label} 실패`, tone: "red" },
    );
  }
  if (detail.task.status === "done") chips.push({ label: "끝남", tone: "green" });
  else if (detail.task.status === "cancelled") chips.push({ label: "취소", tone: "plain" });
  return chips;
}

/** When a task's work started and ended: its runs, else its record. */
export function taskSpan(detail: AgentTaskDetail): {
  readonly start: string;
  readonly end: string | null;
} {
  const runs = [...detail.runs].sort((left, right) =>
    left.startedAt.localeCompare(right.startedAt),
  );
  const start = runs[0]?.startedAt ?? detail.task.createdAt;
  const open = detail.task.status !== "done" && detail.task.status !== "cancelled";
  const finished = runs.map((run) => run.finishedAt).filter((at): at is string => at !== null);
  const end = open ? null : ([...finished].sort().at(-1) ?? detail.task.updatedAt);
  return { start, end };
}

/** The job as it happened, oldest first. Questions a result report asked are part of the report. */
export function jobTimeline(record: JobRecord): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const job = record.job;
  entries.push({
    key: `goal:${job.goal.id}`,
    at: job.goal.createdAt,
    until: null,
    actor: { kind: "person" },
    toPerson: false,
    title: "맡김",
    quote: job.goal.verbatim ?? "잊은 지시",
    chips: [],
  });
  for (const [index, followUp] of (job.followUps ?? []).entries()) {
    entries.push({
      key: `follow:${followUp.id}`,
      at: followUp.createdAt,
      until: null,
      actor: { kind: "person" },
      toPerson: false,
      title: `${index + 2}라운드 · 고칠 점`,
      quote: followUp.verbatim ?? "잊은 지시",
      chips: [],
    });
  }
  for (const plan of record.plans) {
    const count = record.tasks.filter((detail) => detail.task.planId === plan.id).length;
    entries.push({
      key: `plan:${plan.id}`,
      at: plan.createdAt,
      until: null,
      actor:
        plan.ownerAgentSessionId === null
          ? { kind: "person" }
          : { kind: "agent", id: plan.ownerAgentSessionId },
      toPerson: false,
      title: `계획 v${plan.version}${count > 0 ? ` · 작업 ${count}개로 나눔` : ""}`,
      quote: null,
      chips: [],
    });
  }
  for (const detail of record.tasks) {
    const span = taskSpan(detail);
    const pending = detail.reviews.filter((review) => review.verdict !== "pass").at(-1);
    entries.push({
      key: `task:${detail.task.id}`,
      at: span.start,
      until: span.end,
      actor:
        detail.task.assigneeAgentSessionId === null
          ? { kind: "person" }
          : { kind: "agent", id: detail.task.assigneeAgentSessionId },
      toPerson: false,
      title: detail.task.title,
      quote: pending === undefined ? null : `리뷰 지적: ${firstLine(pending.findings)}`,
      chips: taskChips(detail),
    });
  }
  const asked = new Set(record.reports.flatMap((report) => report.decisionHandoffIds));
  for (const handoff of record.handoffs) {
    if (asked.has(handoff.id)) continue;
    entries.push({
      key: `handoff:${handoff.id}`,
      at: handoff.createdAt,
      until: handoff.resolvedAt,
      actor:
        handoff.requestedBy.kind === "agent"
          ? { kind: "agent", id: handoff.requestedBy.agentSessionId }
          : { kind: "person" },
      toPerson: true,
      title: `${handoffTitle(handoff)}${(handoff.round ?? 1) > 1 ? ` · ${handoff.round}차` : ""}`,
      quote: firstLine(handoff.payload.reason),
      chips: [handoffChip(handoff)],
    });
  }
  for (const report of record.reports) {
    entries.push({
      key: `report:${report.id}`,
      at: report.createdAt,
      until: null,
      actor: { kind: "agent", id: report.reportedBy },
      toPerson: true,
      title: `결과 보고${report.round > 1 ? ` · ${report.round}라운드` : ""}`,
      quote: firstLine(report.summary),
      chips: report.checkedAt === null ? [] : [{ label: "주소 열림 확인", tone: "green" }],
    });
  }
  return entries.sort((left, right) => left.at.localeCompare(right.at));
}

export interface TaskStage {
  readonly tasks: readonly AgentTaskDetail[];
  /** Tasks worked on at the same time. */
  readonly together: boolean;
}

/**
 * Tasks grouped into steps: a task comes after the tasks it depends on, and tasks whose work
 * overlapped share a step. Without recorded dependencies this is still the order of work.
 */
export function taskStages(tasks: readonly AgentTaskDetail[], now: number): TaskStage[] {
  // Dependencies first, then the order work started.
  const byId = new Map(tasks.map((detail) => [detail.task.id, detail]));
  const depth = new Map<string, number>();
  const depthOf = (detail: AgentTaskDetail, seen: ReadonlySet<string> = new Set()): number => {
    const known = depth.get(detail.task.id);
    if (known !== undefined) return known;
    const parents = detail.task.dependsOn
      .map((id) => byId.get(id))
      .filter(
        (parent): parent is AgentTaskDetail => parent !== undefined && !seen.has(parent.task.id),
      );
    const value = Math.max(
      0,
      ...parents.map((parent) => depthOf(parent, new Set([...seen, detail.task.id])) + 1),
    );
    depth.set(detail.task.id, value);
    return value;
  };
  const spans = tasks
    .map((detail) => ({ detail, depth: depthOf(detail), ...taskSpan(detail) }))
    .sort((left, right) => left.depth - right.depth || left.start.localeCompare(right.start));
  const stages: { tasks: AgentTaskDetail[]; end: number }[] = [];
  const stageOf = new Map<string, number>();
  for (const span of spans) {
    const start = Date.parse(span.start);
    const end = span.end === null ? now : Date.parse(span.end);
    const after = Math.max(
      0,
      ...span.detail.task.dependsOn.map((id) => (stageOf.get(id) ?? -1) + 1),
    );
    const last = stages.length - 1;
    const current = stages[last];
    if (current !== undefined && last >= after && start < current.end) {
      current.tasks.push(span.detail);
      current.end = Math.max(current.end, end);
      stageOf.set(span.detail.task.id, last);
    } else {
      stages.push({ tasks: [span.detail], end });
      stageOf.set(span.detail.task.id, stages.length - 1);
    }
  }
  return stages.map((stage) => ({ tasks: stage.tasks, together: stage.tasks.length > 1 }));
}

/** Where a test step's link opens: a path on the check address, or a whole address. */
export function stepHref(check: JobReportCheck, step: JobTestStep): string | null {
  if (step.link === undefined) return null;
  if (/^https?:\/\//iu.test(step.link)) return step.link;
  if (check.kind !== "process" && check.kind !== "url") return null;
  try {
    return new URL(step.link, check.url).toString();
  } catch {
    return null;
  }
}

/** The questions a report asked, in its order. */
export function reportDecisions(report: JobReport, handoffs: readonly Handoff[]): Handoff[] {
  return report.decisionHandoffIds.flatMap(
    (id) => handoffs.find((handoff) => handoff.id === id) ?? [],
  );
}

/** What the person still sees in the result: is it waiting for their check or a report? */
export function resultState(job: AgentJob): "completed" | "check" | "awaiting-report" | "working" {
  if (typeof job.completedAt === "string") return "completed";
  const live = job.tasks.filter((entry) => entry.task.status !== "cancelled");
  const done = live.length > 0 && live.every((entry) => entry.task.status === "done");
  if (!done) return "working";
  return job.report ? "check" : "awaiting-report";
}

function handoffTitle(handoff: Handoff): string {
  switch (handoff.kind) {
    case "manual-test":
      return "확인 요청";
    case "product-decision":
      return "결정 질문";
    case "design-deviation":
      return "설계 변경 제안";
    case "terminal-control":
      return "터미널 요청";
    case "security-or-external":
      return "승인 요청";
  }
}

function handoffChip(handoff: Handoff): RecordChip {
  if (handoff.status === "open") return { label: "기다리는 중", tone: "accent" };
  if (handoff.status === "cancelled") return { label: "거둠", tone: "plain" };
  const answer = handoff.resolution?.chosenOption ?? handoff.resolution?.decision ?? "";
  return { label: `내 답: ${firstLine(answer).slice(0, 40)}`, tone: "green" };
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}
