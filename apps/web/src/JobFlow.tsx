import type { AgentTaskDetail, Handoff } from "@naru/contracts/naru-agent/v1";
import { useEffect, useState } from "react";
import { useAgentApp } from "./agent-context";
import { clock } from "./agent-model";
import { EmptyNote } from "./AgentInbox";
import { Avatar } from "./agent-ui";
import type { AgentJob, JobRecord } from "./api";
import { resultState, taskChips, taskSpan, taskStages } from "./job-record";

const RECORD_POLL_MS = 5_000;

/**
 * The flow of one job (AP-D052): instead of every task of a project as one graph, the person picks
 * a job and reads it top to bottom: what they asked, the plan, the steps (tasks that ran at the same
 * time side by side), each task's checks and reviews, and the result.
 */
export function JobFlow({ projectId }: { readonly projectId: string }): React.JSX.Element {
  const app = useAgentApp();
  const jobs = app.jobs.filter((job) => job.projectIds.includes(projectId) && job.tasks.length > 0);
  const [chosen, setChosen] = useState<string | null>(null);
  const job = jobs.find((candidate) => candidate.goal.id === chosen) ?? jobs[0];
  if (job === undefined) {
    return (
      <div className="ag-canvas-empty">
        <EmptyNote icon="bell">이 프로젝트에 맡긴 일이 아직 없습니다.</EmptyNote>
      </div>
    );
  }
  return (
    <div className="ag-jobflow">
      <nav className="ag-jobflow-list" aria-label="맡긴 일">
        {jobs.map((candidate) => {
          const state = resultState(candidate);
          return (
            <button
              key={candidate.goal.id}
              type="button"
              aria-pressed={candidate.goal.id === job.goal.id}
              onClick={() => setChosen(candidate.goal.id)}
            >
              <strong>{candidate.goal.verbatim ?? "잊은 지시"}</strong>
              <span className="ag-muted">{clock(candidate.goal.createdAt)} 맡김</span>
              <span className="ag-result-state" data-state={state}>
                {stateLabel(state)}
              </span>
            </button>
          );
        })}
      </nav>
      <JobFlowRecord key={job.goal.id} job={job} />
    </div>
  );
}

function JobFlowRecord({ job }: { readonly job: AgentJob }): React.JSX.Element {
  const app = useAgentApp();
  const record = useRecord(job.goal.id);
  if (record === null) {
    return (
      <div className="ag-jobflow-main">
        <div className="inline-loading">
          <span /> 흐름을 읽는 중…
        </div>
      </div>
    );
  }
  const current = record.job;
  const state = resultState(current);
  const stages = taskStages(record.tasks, app.now);
  const numbers = new Map(
    stages.flatMap((stage) => stage.tasks).map((detail, index) => [detail.task.id, index + 1]),
  );
  const plan = record.plans[0];
  return (
    <section className="ag-jobflow-main" aria-label={`${job.goal.verbatim ?? "맡긴 일"} 흐름`}>
      <ol className="ag-jobflow-steps">
        <FlowStep label={`맡김 · ${clock(current.goal.createdAt)}`} tone="text">
          <p>
            <strong>나</strong> · {current.goal.verbatim ?? "잊은 지시"}
          </p>
          {(current.followUps ?? []).map((followUp, index) => (
            <p key={followUp.id} className="ag-muted">
              {index + 2}라운드 · {clock(followUp.createdAt)} · {followUp.verbatim ?? "잊은 지시"}
            </p>
          ))}
        </FlowStep>
        {plan !== undefined && (
          <FlowStep label={`계획 · ${clock(plan.createdAt)}`} tone="accent">
            <p>
              <strong>{agentName(app, plan.ownerAgentSessionId) ?? "오케스트레이터"}</strong> · 계획
              v{plan.version} · 작업 {record.tasks.length}개
            </p>
          </FlowStep>
        )}
        {stages.map((stage, index) => (
          <FlowStep
            key={stage.tasks.map((detail) => detail.task.id).join(":")}
            label={`${index + 1}단계${stage.together ? " · 동시에" : ""}`}
            tone="teal"
          >
            <div className="ag-jobflow-lanes" data-together={stage.together}>
              {stage.tasks.map((detail) => (
                <TaskLane
                  key={detail.task.id}
                  detail={detail}
                  number={numbers.get(detail.task.id) ?? 0}
                  numbers={numbers}
                  handoffs={record.handoffs}
                />
              ))}
            </div>
          </FlowStep>
        ))}
        <FlowStep
          label={
            current.report
              ? `결과 · ${clock(current.report.createdAt)}`
              : state === "completed"
                ? "완료"
                : "결과"
          }
          tone={state === "check" ? "accent" : "subtle"}
          last
        >
          <div className="ag-jobflow-result" data-state={state}>
            <p>
              <strong>{stateLabel(state)}</strong>
              {current.report
                ? ` · ${current.report.check.kind === "process" || current.report.check.kind === "url" ? current.report.check.url : "확인할 곳 있음"}`
                : ""}
            </p>
            {app.openResult !== undefined && (
              <button
                className="ag-button"
                data-variant={state === "check" ? "primary" : undefined}
                type="button"
                onClick={() => app.openResult?.(job.goal.id)}
              >
                {state === "check" ? "결과 확인" : "기록 보기"}
              </button>
            )}
          </div>
        </FlowStep>
      </ol>
    </section>
  );
}

function FlowStep({
  label,
  tone,
  last = false,
  children,
}: {
  readonly label: string;
  readonly tone: string;
  readonly last?: boolean;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <li className="ag-jobflow-step" data-tone={tone} data-last={last}>
      <span className="ag-jobflow-label">{label}</span>
      <span className="ag-jobflow-spine" aria-hidden="true">
        <span className="ag-jobflow-dot" />
      </span>
      <div className="ag-jobflow-body">{children}</div>
    </li>
  );
}

function TaskLane({
  detail,
  number,
  numbers,
  handoffs,
}: {
  readonly detail: AgentTaskDetail;
  readonly number: number;
  readonly numbers: ReadonlyMap<string, number>;
  readonly handoffs: readonly Handoff[];
}): React.JSX.Element {
  const app = useAgentApp();
  const span = taskSpan(detail);
  const assignee = app.agentById(detail.task.assigneeAgentSessionId);
  const after = detail.task.dependsOn
    .map((id) => numbers.get(id))
    .filter((value): value is number => value !== undefined);
  // What its agent asked the person while it worked on this task.
  const checks = handoffs.filter(
    (handoff) =>
      handoff.requestedBy.kind === "agent" &&
      handoff.requestedBy.agentSessionId === detail.task.assigneeAgentSessionId &&
      handoff.createdAt >= span.start &&
      (span.end === null || handoff.createdAt <= span.end),
  );
  return (
    <article className="ag-jobflow-lane">
      <header>
        <strong>
          {number}. {detail.task.title}
        </strong>
        <span className="ag-muted">
          {assignee === undefined ? "담당 없음" : app.identity(assignee).name} · {clock(span.start)}
          {span.end === null ? " – 지금" : `–${clock(span.end)}`}
          {after.length > 0 ? ` · ${after.join("·")} 뒤` : ""}
        </span>
      </header>
      {assignee !== undefined && (
        <span className="ag-jobflow-avatar" aria-hidden="true">
          <Avatar identity={app.identity(assignee)} size={18} />
        </span>
      )}
      {checks.length > 0 && (
        <ul className="ag-jobflow-checks">
          {checks.map((handoff) => (
            <li key={handoff.id}>
              {handoff.kind === "manual-test" ? "확인 요청" : "질문"}
              {(handoff.round ?? 1) > 1 ? ` ${handoff.round}차` : ""} ·{" "}
              {handoff.status === "open"
                ? "기다리는 중"
                : handoff.status === "cancelled"
                  ? "거둠"
                  : `내 답: ${handoff.resolution?.chosenOption ?? handoff.resolution?.decision ?? ""}`}
            </li>
          ))}
        </ul>
      )}
      <p className="ag-result-chips">
        {taskChips(detail).map((chip) => (
          <span key={chip.label} className="ag-result-chip" data-tone={chip.tone}>
            {chip.label}
          </span>
        ))}
      </p>
    </article>
  );
}

function useRecord(goalId: string): JobRecord | null {
  const { api } = useAgentApp();
  const [record, setRecord] = useState<JobRecord | null>(null);
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const next = await api.jobRecord(goalId);
        if (!stopped) setRecord(next);
      } catch {
        // Keep what was shown; the next read tries again.
      }
    };
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => void load(), RECORD_POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [api, goalId]);
  return record;
}

function stateLabel(state: ReturnType<typeof resultState>): string {
  switch (state) {
    case "check":
      return "결과 확인 기다림";
    case "awaiting-report":
      return "결과 보고 기다림";
    case "completed":
      return "완료";
    case "working":
      return "진행 중";
  }
}

function agentName(app: ReturnType<typeof useAgentApp>, id: string | null): string | null {
  const agent = app.agentById(id);
  return agent === undefined ? null : app.identity(agent).name;
}
