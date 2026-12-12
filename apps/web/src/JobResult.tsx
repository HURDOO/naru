import type { Handoff, JobReport } from "@naru/contracts/naru-agent/v1";
import { useEffect, useState } from "react";
import { useAgentApp } from "./agent-context";
import { messageOf } from "./agent-data";
import { ago, clock } from "./agent-model";
import { Avatar, Icon } from "./agent-ui";
import type { JobRecord } from "./api";
import { excerpt, readingPreview } from "./reading-model";
import { SafeMarkdown } from "./document-markdown";
import {
  jobTimeline,
  reportDecisions,
  resultState,
  stepHref,
  taskSpan,
  type RecordChip,
  type TimelineEntry,
} from "./job-record";
import { elapsedLabel, spanLabel } from "./jobs-model";
import { PreviewFrame } from "./PreviewFrame";

const RECORD_POLL_MS = 5_000;

/**
 * 결과 확인 (AP-D052): one job's result as the person checks it. The orchestrator's report comes
 * first (summary, where to open it, the test it recommends, decisions), then what each task left and
 * what happened in order. The person completes the job or sends what to change; agents are cleaned
 * up only after completing, as a choice of its own.
 */
export function JobResult({
  goalId,
  onBack,
}: {
  readonly goalId: string;
  readonly onBack: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const { record, failure, refresh } = useJobRecord(goalId);
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({});
  const [mode, setMode] = useState<"read" | "feedback" | "sent">("read");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);

  if (record === null) {
    return (
      <div className="ag-result">
        <BackLink onBack={onBack} />
        {failure === null ? (
          <div className="inline-loading">
            <span /> 결과를 읽는 중…
          </div>
        ) : (
          <p className="ag-issue" role="alert">
            {failure}
          </p>
        )}
      </div>
    );
  }

  const job = record.job;
  const state = resultState(job);
  const report = job.report ?? null;
  const decisions = report === null ? [] : reportDecisions(report, record.handoffs);
  const openDecisions = decisions.filter((decision) => decision.status === "open");
  const unanswered = openDecisions.filter(
    (decision) => answers[`${decision.id}:${decision.round ?? 1}`] === undefined,
  );
  const live = job.tasks.filter((entry) => entry.task.status !== "cancelled");

  /** Sends the decisions picked here; with `all`, the rest go as recommended. */
  const sendDecisions = async (all: boolean): Promise<boolean> => {
    const sending = openDecisions.flatMap((decision) => {
      const chosen = answers[`${decision.id}:${decision.round ?? 1}`];
      if (chosen !== undefined) return [{ decision, chosen, text: chosen }];
      if (!all) return [];
      const recommended = decision.payload.recommendation;
      return [
        {
          decision,
          chosen:
            decision.payload.options.find((option) => option.label === recommended)?.label ?? null,
          text: `추천대로: ${recommended}`,
        },
      ];
    });
    if (sending.length === 0) return true;
    return app.act(`결정 ${sending.length}개를 전했습니다.`, () =>
      Promise.all(
        sending.map((item) =>
          app.api.resolveHandoff(item.decision, item.text, item.chosen, item.decision.draftId),
        ),
      ),
    );
  };

  const complete = async (): Promise<void> => {
    setBusy(true);
    const sent = await sendDecisions(true);
    setBusy(false);
    refresh();
    if (sent) app.openJob(job, "complete");
  };

  const sendFeedback = async (): Promise<void> => {
    const text = feedback.trim();
    if (text === "") return;
    setBusy(true);
    const sent =
      (await sendDecisions(false)) &&
      (await app.act("고칠 점을 보냈습니다. 이 일은 다시 진행 중입니다.", () =>
        app.api.followUpJob(job.goal.id, text),
      ));
    setBusy(false);
    if (sent) {
      setFeedback("");
      setMode("sent");
      refresh();
    }
  };

  return (
    <div className="ag-result">
      <BackLink onBack={onBack} />
      <header className="ag-result-head">
        <div className="ag-result-tags">
          <span className="ag-result-state" data-state={state}>
            {state === "check"
              ? "결과 확인 기다림"
              : state === "awaiting-report"
                ? "결과 보고 기다림"
                : state === "completed"
                  ? "완료"
                  : "진행 중"}
          </span>
          <span className="ag-muted">
            {job.projectIds.map((projectId) => app.projectName(projectId)).join(", ")} ·{" "}
            {clock(job.goal.createdAt)} 맡김 ·{" "}
            {typeof job.completedAt === "string"
              ? `${spanLabel(Date.parse(job.completedAt) - Date.parse(job.goal.createdAt))} 걸림`
              : elapsedLabel(job.goal.createdAt, app.now)}{" "}
            · 작업 {live.length}개{(job.round ?? 1) > 1 ? ` · ${job.round}라운드` : ""}
            {openDecisions.length > 0 ? ` · 결정 ${openDecisions.length}개 남음` : ""}
          </span>
        </div>
        <h2 className="ag-result-goal">{job.goal.verbatim ?? "잊은 지시"}</h2>
        {(job.followUps ?? []).map((followUp, index) => (
          <p key={followUp.id} className="ag-result-round">
            <span>{index + 2}라운드</span> {followUp.verbatim ?? "잊은 지시"}
          </p>
        ))}
      </header>

      {report !== null ? (
        <ReportCard
          report={report}
          decisions={decisions}
          answers={answers}
          onAnswer={(handoffId, label) =>
            setAnswers((current) => ({ ...current, [handoffId]: label }))
          }
        />
      ) : (
        <NoReport
          state={state}
          requestedAt={job.reportRequestedAt ?? null}
          previous={record.reports.at(-1) ?? null}
          onRequest={() =>
            void app
              .act("결과 보고를 다시 요청했습니다.", () => app.api.requestJobReport(job.goal.id))
              .then(refresh)
          }
        />
      )}

      {state === "check" &&
        (mode === "feedback" ? (
          <section className="ag-result-actions" aria-label="고칠 점 보내기" data-mode="feedback">
            <label htmlFor="ag-result-feedback">무엇을 고칠까요?</label>
            <textarea
              id="ag-result-feedback"
              rows={3}
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
              placeholder="예: 태그 옆에 글 수도 보여 주세요. 휴대폰에서 목록이 두 줄로 깨집니다."
            />
            <p className="ag-muted">
              고른 결정과 함께 오케스트레이터에게 내 지시로 갑니다. 이 일은 다음 라운드로 다시
              진행되고, 끝나면 다시 결과 확인이 옵니다.
            </p>
            <div className="ag-result-buttons">
              <button className="ag-button" type="button" onClick={() => setMode("read")}>
                취소
              </button>
              <button
                className="ag-button"
                data-variant="primary"
                type="button"
                disabled={busy || feedback.trim() === "" || !app.mutationAllowed}
                onClick={() => void sendFeedback()}
              >
                보내고 다시 진행
              </button>
            </div>
          </section>
        ) : (
          <section className="ag-result-actions" aria-label="결과 확인">
            <p>
              {unanswered.length > 0
                ? `결정 ${unanswered.length}개를 고르지 않았습니다. 완료하면 추천대로 전합니다. `
                : ""}
              완료하면 끝난 일로 옮기고, 정리할 에이전트는 그다음에 고릅니다.
            </p>
            <div className="ag-result-buttons">
              <button
                className="ag-button"
                type="button"
                disabled={!app.mutationAllowed}
                onClick={() => setMode("feedback")}
              >
                고칠 점 보내기
              </button>
              <button
                className="ag-button"
                data-variant="primary"
                type="button"
                disabled={busy || !app.mutationAllowed}
                onClick={() => void complete()}
              >
                잘 됐음, 완료
              </button>
            </div>
          </section>
        ))}
      {mode === "sent" && state !== "check" && (
        <p className="ag-result-note" role="status">
          고칠 점을 보냈습니다. 끝나면 오케스트레이터가 다시 결과를 보고합니다.
        </p>
      )}

      <TaskRecords record={record} />
      <Timeline record={record} />
    </div>
  );
}

function BackLink({ onBack }: { readonly onBack: () => void }): React.JSX.Element {
  return (
    <nav className="ag-result-back" aria-label="위치">
      <button className="ag-link" type="button" onClick={onBack}>
        <Icon name="chevronLeft" size={14} /> 관제실
      </button>
      <span className="ag-muted" aria-hidden="true">
        ›
      </span>
      <span>결과 확인</span>
    </nav>
  );
}

function useJobRecord(goalId: string): {
  readonly record: JobRecord | null;
  readonly failure: string | null;
  readonly refresh: () => void;
} {
  const { api } = useAgentApp();
  const [loaded, setLoaded] = useState<{ readonly id: string; readonly record: JobRecord } | null>(
    null,
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const record = await api.jobRecord(goalId);
        if (stopped) return;
        setLoaded({ id: goalId, record });
        setFailure(null);
      } catch (cause) {
        if (!stopped) setFailure(messageOf(cause));
      }
    };
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => void load(), RECORD_POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [api, goalId, generation]);
  return {
    record: loaded !== null && loaded.id === goalId ? loaded.record : null,
    failure,
    refresh: () => setGeneration((current) => current + 1),
  };
}

function ReportCard({
  report,
  decisions,
  answers,
  onAnswer,
}: {
  readonly report: JobReport;
  readonly decisions: readonly Handoff[];
  readonly answers: Readonly<Record<string, string>>;
  readonly onAnswer: (handoffId: string, label: string) => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const reporter = app.agentById(report.reportedBy);
  const summary = readingPreview(report.summary, 110);
  const [readAll, setReadAll] = useState(false);
  return (
    <section className="ag-result-report" aria-labelledby="ag-result-report-title">
      <header className="ag-result-report-head">
        {reporter !== undefined && (
          <Avatar identity={app.identity(reporter)} size={24} presence={app.presence(reporter)} />
        )}
        <h3 id="ag-result-report-title">결과 보고</h3>
        <span className="ag-muted">
          {reporter === undefined ? "오케스트레이터" : app.identity(reporter).name} ·{" "}
          {ago(report.createdAt, app.now)}
        </span>
      </header>
      <div className="ag-result-summary">
        {!summary.more || readAll ? (
          <SafeMarkdown markdown={report.summary} />
        ) : (
          <p>{summary.lead}</p>
        )}
        {summary.more && (
          <button
            className="ag-link"
            type="button"
            aria-expanded={readAll}
            onClick={() => setReadAll(!readAll)}
          >
            {readAll ? "접기" : "보고 전체 보기"}
          </button>
        )}
      </div>
      <CheckRow report={report} />
      <section className="ag-result-block" aria-labelledby="ag-result-steps">
        <h4 id="ag-result-steps">
          직접 확인해 주세요{" "}
          <span className="ag-muted">· 에이전트가 권하는 순서, 체크는 참고용</span>
        </h4>
        <ol className="ag-result-steps">
          {report.testFlow.map((step, index) => {
            const href = stepHref(report.check, step);
            return (
              <li key={`${index}-${step.action}`}>
                <input type="checkbox" aria-label={`${index + 1}단계 확인함`} />
                <div>
                  <p>
                    <strong>
                      {index + 1}. {step.action}
                    </strong>
                    {href !== null && (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {step.link}
                        <span className="sr-only"> (새 탭)</span>
                      </a>
                    )}
                  </p>
                  <p className="ag-muted">기대: {step.expect}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
      {decisions.length > 0 && (
        <section className="ag-result-block" aria-labelledby="ag-result-decisions">
          <h4 id="ag-result-decisions">
            결정해 주세요{" "}
            <span className="ag-muted">
              · 고른 답은 완료나 고칠 점과 함께 오케스트레이터에게 갑니다
            </span>
          </h4>
          {decisions.map((decision) => (
            <Decision
              key={decision.id}
              decision={decision}
              chosen={answers[`${decision.id}:${decision.round ?? 1}`] ?? null}
              onChoose={(label) => onAnswer(`${decision.id}:${decision.round ?? 1}`, label)}
            />
          ))}
        </section>
      )}
      {(report.changed.length > 0 || report.verified.length > 0) && (
        <div className="ag-result-columns">
          <ResultList title="바뀐 것" items={report.changed} compact />
          <ResultList title="에이전트가 확인한 것" items={report.verified} compact />
        </div>
      )}
      <ResultList title="참고 · 남은 위험" items={report.notes} />
    </section>
  );
}

/** Where to open the result: an address with buttons, or a command or file to try. */
/** Who can open the address (AP-D053); the internal network is the default. */
const REACH_LABEL: Record<"lan" | "local" | "tailnet" | "other", string> = {
  lan: "내부망",
  local: "이 컴퓨터에서만",
  tailnet: "Tailscale 기기에서",
  other: "외부 주소",
};

function CheckRow({ report }: { readonly report: JobReport }): React.JSX.Element {
  const app = useAgentApp();
  const [copied, setCopied] = useState(false);
  // The address shown in this screen instead of a new tab (AP-D054).
  const [previewing, setPreviewing] = useState(false);
  const check = report.check;
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  if (check.kind === "command" || check.kind === "file") {
    const text = check.kind === "command" ? check.command : check.path;
    return (
      <div className="ag-result-check">
        <span className="ag-muted">
          {check.kind === "command" ? "실행해 볼 명령" : "열어 볼 파일"}
        </span>
        <code>{text}</code>
        <span className="ag-grow" />
        <button className="ag-button" type="button" onClick={() => copy(text)}>
          {copied ? "복사했습니다" : "복사"}
        </button>
        {check.note !== undefined && <p className="ag-result-check-note">{check.note}</p>}
      </div>
    );
  }
  const process =
    check.kind === "process"
      ? app.board.projects
          .flatMap((project) => project.processes)
          .find((candidate) => candidate.id === check.processId)
      : undefined;
  const down =
    process !== undefined && process.status !== "running" && process.status !== "starting";
  return (
    <div className="ag-result-check" data-down={down}>
      <span className="ag-muted">확인할 곳</span>
      <a className="ag-result-url" href={check.url} target="_blank" rel="noopener noreferrer">
        {check.url}
      </a>
      <span className="ag-result-reach" data-reach={check.reach}>
        {REACH_LABEL[check.reach]}
      </span>
      {down ? (
        <span className="ag-result-warn">미리보기 서버가 꺼졌습니다</span>
      ) : (
        report.checkedAt !== null && (
          <span className="ag-result-ok">{clock(report.checkedAt)} 열림 확인</span>
        )
      )}
      <span className="ag-grow" />
      <a
        className="ag-button"
        data-variant="primary"
        href={check.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        열기<span className="sr-only"> (새 탭)</span>
      </a>
      {check.url.startsWith("http://") && (
        <button
          className="ag-button"
          type="button"
          aria-pressed={previewing}
          onClick={() => setPreviewing((open) => !open)}
        >
          {previewing ? "미리보기 닫기" : "여기서 보기"}
        </button>
      )}
      <button className="ag-button" type="button" onClick={() => copy(check.url)}>
        {copied ? "복사했습니다" : "주소 복사"}
      </button>
      {process?.paneId != null && (
        <button
          className="ag-button"
          type="button"
          onClick={() => app.openPane(process.paneId!, process.projectId)}
        >
          서버 로그
        </button>
      )}
      {check.note !== undefined && <p className="ag-result-check-note">{check.note}</p>}
      {previewing && (
        <div className="ag-result-preview">
          <PreviewFrame api={app.api} url={check.url} title={`확인할 곳 미리보기: ${check.url}`} />
        </div>
      )}
    </div>
  );
}

function Decision({
  decision,
  chosen,
  onChoose,
}: {
  readonly decision: Handoff;
  readonly chosen: string | null;
  readonly onChoose: (label: string) => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const [question, ...context] = decision.payload.reason.split("\n\n");
  const answered = decision.status !== "open";
  const picked = answered ? (decision.resolution?.chosenOption ?? null) : chosen;
  return (
    <fieldset className="ag-result-decision" disabled={answered || !app.mutationAllowed}>
      <legend>{question}</legend>
      {context.length > 0 && <p className="ag-muted">{context.join("\n\n")}</p>}
      {decision.payload.options.map((option) => (
        <label key={option.label}>
          <input
            type="radio"
            name={`ag-decision-${decision.id}`}
            checked={picked === option.label}
            onChange={() => onChoose(option.label)}
          />
          <span>
            <strong>{option.label}</strong>
            {option.label === decision.payload.recommendation && (
              <span className="ag-result-recommended">추천</span>
            )}
            {option.description !== "" && <span className="ag-muted">{option.description}</span>}
          </span>
        </label>
      ))}
      {answered && (
        <p className="ag-result-ok">
          {decision.status === "cancelled"
            ? "오케스트레이터가 거뒀습니다"
            : `전했습니다: ${decision.resolution?.decision ?? ""}`}
        </p>
      )}
    </fieldset>
  );
}

function ResultList({
  title,
  items,
  compact,
}: {
  readonly title: string;
  readonly items: readonly string[];
  readonly compact?: boolean;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  const preview = excerpt(items[0]!, 70);
  const more = compact && (items.length > 1 || preview !== items[0]);
  return (
    <section className="ag-result-list">
      <h4>{title}</h4>
      {more && (
        <button
          className="ag-link"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "접기" : items.length > 1 ? `${items.length}개 모두 보기` : "전체 보기"}
        </button>
      )}
      <ul>
        {(more && !open ? [preview] : items).map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

function NoReport({
  state,
  requestedAt,
  previous,
  onRequest,
}: {
  readonly state: ReturnType<typeof resultState>;
  readonly requestedAt: string | null;
  readonly previous: JobReport | null;
  readonly onRequest: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  return (
    <section className="ag-result-report" data-empty="true" aria-label="결과 보고">
      <h3>
        {state === "awaiting-report"
          ? "작업은 모두 끝났고, 오케스트레이터의 결과 보고를 기다립니다"
          : state === "working"
            ? "아직 일하는 중입니다"
            : "결과 보고가 없습니다"}
      </h3>
      <p className="ag-muted">
        {state === "working"
          ? "작업이 모두 끝나면 오케스트레이터가 확인할 곳과 테스트 순서를 보고합니다."
          : requestedAt !== null
            ? `Naru가 ${ago(requestedAt, app.now)} 보고를 요청했습니다. 아래 기록은 지금도 볼 수 있습니다.`
            : "아래 기록은 지금도 볼 수 있습니다."}
      </p>
      {previous !== null && (
        <p className="ag-muted">
          이전 라운드의 보고는 {ago(previous.createdAt, app.now)} 받았습니다.
        </p>
      )}
      {state === "awaiting-report" && (
        <div className="ag-result-buttons">
          <button
            className="ag-button"
            type="button"
            disabled={!app.mutationAllowed}
            onClick={onRequest}
          >
            보고 다시 요청
          </button>
        </div>
      )}
    </section>
  );
}

function TaskRecords({ record }: { readonly record: JobRecord }): React.JSX.Element | null {
  const app = useAgentApp();
  if (record.tasks.length === 0) return null;
  const tasks = [...record.tasks].sort((left, right) =>
    taskSpan(left).start.localeCompare(taskSpan(right).start),
  );
  return (
    <section className="ag-result-section" aria-labelledby="ag-result-tasks">
      <h3 id="ag-result-tasks">작업별 기록</h3>
      <ol className="ag-result-tasks">
        {tasks.map((detail) => {
          const assignee = app.agentById(detail.task.assigneeAgentSessionId);
          const commits = detail.artifacts.filter((artifact) => artifact.kind === "commit");
          const tests = detail.artifacts.filter((artifact) => artifact.kind === "test-result");
          return (
            <li key={detail.task.id}>
              <div className="ag-result-task-head">
                <strong>{detail.task.title}</strong>
                <span className="ag-muted">
                  {assignee === undefined ? "담당 없음" : app.identity(assignee).name}
                </span>
              </div>
              {commits.length + tests.length === 0 ? (
                <p className="ag-muted">남긴 커밋이나 테스트 기록이 없습니다.</p>
              ) : (
                <ul>
                  {commits.map((artifact) => (
                    <li key={artifact.id}>
                      <code>{shortRef(artifact.reference)}</code>
                      <span>{firstLine(artifact.summary ?? "")}</span>
                    </li>
                  ))}
                  {tests.map((artifact) => (
                    <li key={artifact.id}>
                      <span
                        className="ag-result-chip"
                        data-tone={
                          artifact.exitCode !== null && artifact.exitCode !== 0 ? "red" : "green"
                        }
                      >
                        테스트
                      </span>
                      <span>{firstLine(artifact.summary ?? artifact.reference)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Timeline({ record }: { readonly record: JobRecord }): React.JSX.Element {
  const entries = jobTimeline(record);
  return (
    <section className="ag-result-section" aria-labelledby="ag-result-timeline">
      <h3 id="ag-result-timeline">진행 과정</h3>
      <ol className="ag-result-timeline">
        {entries.map((entry) => (
          <TimelineRow key={entry.key} entry={entry} />
        ))}
      </ol>
    </section>
  );
}

function TimelineRow({ entry }: { readonly entry: TimelineEntry }): React.JSX.Element {
  const app = useAgentApp();
  const agent = entry.actor.kind === "agent" ? app.agentById(entry.actor.id) : undefined;
  const who =
    entry.actor.kind === "person"
      ? "나"
      : agent === undefined
        ? "에이전트"
        : app.identity(agent).name;
  return (
    <li>
      <span className="ag-result-time">
        {clock(entry.at)}
        {entry.until !== null && entry.until !== entry.at ? `–${clock(entry.until)}` : ""}
      </span>
      <span className="ag-result-dot" aria-hidden="true">
        {agent !== undefined ? (
          <Avatar identity={app.identity(agent)} size={22} />
        ) : (
          <span className="ag-result-me">나</span>
        )}
      </span>
      <div className="ag-result-entry">
        <p>
          <strong>
            {who}
            {entry.toPerson ? " → 나" : ""}
          </strong>{" "}
          {entry.title}
        </p>
        {entry.quote !== null && entry.quote !== "" && (
          <p className="ag-result-quote">{entry.quote}</p>
        )}
        {entry.chips.length > 0 && (
          <p className="ag-result-chips">
            {entry.chips.map((chip: RecordChip) => (
              <span key={chip.label} className="ag-result-chip" data-tone={chip.tone}>
                {chip.label}
              </span>
            ))}
          </p>
        )}
      </div>
    </li>
  );
}

function shortRef(reference: string): string {
  return /^[0-9a-f]{12,}$/iu.test(reference) ? reference.slice(0, 7) : reference;
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}
