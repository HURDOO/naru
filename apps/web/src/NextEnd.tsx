import { useEffect, useState } from "react";
import { useAgentApp } from "./agent-context";
import { messageOf } from "./agent-data";
import { presenceLabel } from "./agent-model";
import { Sheet } from "./agent-ui";
import type { AgentJob, JobAgentKeep, JobCompletionPreview, JobCompletionResult } from "./api";
import { Face } from "./NextAsks";
import { useNextScreen } from "./next-context";
import { jobTitle } from "./next-model";
import { useSpeaker } from "./next-speaker";

/**
 * Ending a job (AP-D036) in the new screen's words: what goes with it, chosen before it goes,
 * and what happened after. The person ends a job; agents never do. 총괄 stays.
 */
export function EndJob({
  room = false,
  job,
  unanswered,
  onClose,
}: {
  readonly room?: boolean;
  readonly job: AgentJob;
  /** The job's questions and checks still waiting for the person; ending does not close them. */
  readonly unanswered: number;
  readonly onClose: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const speaker = useSpeaker();
  const [plan, setPlan] = useState<JobCompletionPreview | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  // Every agent that may go starts chosen; one the person wants to keep is unticked.
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());
  const [stopPreview, setStopPreview] = useState(true);
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState<{
    readonly result: JobCompletionResult;
    /** The server turned off with it, by name; it is no longer listed as running after. */
    readonly stopped: string | null;
  } | null>(null);

  useEffect(() => {
    let live = true;
    app.api.jobCompletion(job.goal.id).then(
      (next) => live && setPlan(next),
      (failure: unknown) => live && setIssue(messageOf(failure)),
    );
    return () => {
      live = false;
    };
  }, [app.api, job.goal.id]);

  // The server its result pointed to stays until the job ends (AP-D052); offer to turn it off. A
  // work place's preview is turned off as one, so Naru does not start it again (AP-D073).
  const check = job.report?.check;
  const pointed = check?.kind === "process" ? check.processId : null;
  const workPreview =
    pointed === null
      ? undefined
      : next.previews.find((each) => each.processId === pointed && each.state !== "off");
  const process =
    pointed === null || workPreview !== undefined
      ? undefined
      : app.board.projects
          .flatMap((project) => project.processes)
          .find(
            (each) =>
              each.id === pointed && (each.status === "running" || each.status === "starting"),
          );
  const server =
    workPreview !== undefined
      ? {
          name: `${workPreview.name} 미리보기`,
          stop: () => app.api.stopPreview(workPreview.workProjectId),
        }
      : process !== undefined
        ? { name: process.purpose, stop: () => app.api.stopProcess(process.id) }
        : null;

  const leaving =
    plan?.agents.filter((item) => item.keep === null && !kept.has(item.agent.id)) ?? [];
  const cleaning = leaving.length + (server !== null && stopPreview ? 1 : 0);
  const toggle = (id: string) =>
    setKept((current) => {
      const changed = new Set(current);
      if (changed.has(id)) changed.delete(id);
      else changed.add(id);
      return changed;
    });

  if (ended !== null) {
    const { result, stopped } = ended;
    const removed = result.worktrees.filter((item) => item.removed);
    const stayed = result.worktrees.filter((item) => !item.removed);
    const preserved = room
      ? (plan?.worktrees ?? []).filter(
          (w) => !w.merged && !result.worktrees.some((r) => r.branch === w.branch),
        )
      : [];
    return (
      <Sheet title="끝냈어요" onClose={onClose}>
        <p className="ag-sheet-lead">{jobTitle(job)}</p>
        <section className="ag-sheet-section">
          <h3>정리한 것</h3>
          <ul className="ag-plain-list">
            <li>
              {result.retired.length === 0
                ? "정리한 에이전트는 없어요."
                : `에이전트 ${result.retired.length}개: ${result.retired.map((agent) => speaker(agent).name).join(", ")}`}
            </li>
            {stopped !== null && <li>{stopped} · 껐어요</li>}
            {removed.length > 0 && (
              <li>
                작업 브랜치와 워크트리 {removed.length}개:{" "}
                {removed.map((item) => item.branch).join(", ")}
              </li>
            )}
          </ul>
        </section>
        {(preserved.length > 0 ||
          result.kept.length > 0 ||
          stayed.length > 0 ||
          result.panesKept > 0) && (
          <section className="ag-sheet-section">
            <h3>남긴 것</h3>
            <ul className="ag-plain-list">
              {result.kept.map((item) => (
                <li key={item.agent.id}>
                  {speaker(item.agent).name} · {keepReason(item.keep)}
                </li>
              ))}
              {preserved.map((item) => (
                <li key={item.branch}>
                  <code>{item.branch}</code> · 워크트리에 보관했어요
                </li>
              ))}
              {stayed.map((item) => (
                <li key={item.branch}>
                  {item.branch} · {branchReason(item.reason)}
                </li>
              ))}
              {result.panesKept > 0 && <li>닫지 못한 Pane {result.panesKept}개</li>}
            </ul>
          </section>
        )}
        <p className="ag-muted">
          {room
            ? preserved.length
              ? "남긴 분기는 줄기의 워크트리에서 다시 볼 수 있어요."
              : "방의 대화는 계속 볼 수 있어요."
            : "대화는 남아 있어요. 이어서 쓰면 이 일이 다시 열려요."}
        </p>
        <div className="ag-sheet-actions">
          <button className="ag-button" data-variant="primary" type="button" onClick={onClose}>
            확인
          </button>
        </div>
      </Sheet>
    );
  }

  const open = plan?.openTasks ?? 0;
  return (
    <Sheet title="이 일 끝내기" onClose={onClose}>
      <p className="ag-sheet-lead">{jobTitle(job)}</p>
      <p className="ag-muted">
        {room
          ? "방을 끝내도 대화와 따로 둔 분기는 남아요. 나중에 워크트리 지도에서 합칠 수 있어요."
          : "끝내면 끝난 일로 옮기고, 이 일에만 쓴 것을 정리해요. 대화는 남고, 이어서 쓰면 다시 열려요. 총괄은 그대로 있어요."}
      </p>
      {issue !== null && (
        <p className="ag-issue" role="status">
          {issue}
        </p>
      )}
      {open > 0 && (
        <p className="ag-issue" role="status">
          아직 끝나지 않은 작업이 {open}개 있어요. 작업이 끝나거나 취소돼야 끝낼 수 있어요.
        </p>
      )}
      {unanswered > 0 && (
        <p className="ag-muted">
          답하지 않은 질문이 {unanswered}개 있어요. 끝내도 질문은 나를 기다림에 남아요.
        </p>
      )}
      {plan === null ? (
        issue === null && <p className="ag-muted">정리할 것을 확인하는 중…</p>
      ) : (
        <>
          <section className="ag-sheet-section">
            <h3>정리할 에이전트</h3>
            {plan.agents.length === 0 ? (
              <p className="ag-muted">이 일에만 쓴 에이전트가 없어요.</p>
            ) : (
              <ul className="ag-cleanup-list">
                {plan.agents.map((item) => (
                  <li key={item.agent.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={item.keep === null && !kept.has(item.agent.id)}
                        disabled={item.keep !== null}
                        onChange={() => toggle(item.agent.id)}
                      />
                      <Face agent={item.agent} size="small" />
                      <span>{speaker(item.agent).name}</span>
                      <span className="ag-muted">
                        {item.keep === null
                          ? presenceLabel(app.presence(item.agent))
                          : keepReason(item.keep)}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {server !== null && (
            <section className="ag-sheet-section">
              <h3>미리보기</h3>
              <label className="ag-check-row">
                <input
                  type="checkbox"
                  checked={stopPreview}
                  onChange={() => setStopPreview((current) => !current)}
                />
                <span>{server.name} 끄기</span>
                <span className="ag-muted">결과에서 열어 보던 곳</span>
              </label>
            </section>
          )}
          {plan.worktrees.length > 0 && (
            <section className="ag-sheet-section">
              <h3>작업 브랜치</h3>
              <ul className="ag-plain-list">
                {plan.worktrees.map((item) => (
                  <li key={item.branch}>
                    <code>{item.branch}</code> ·{" "}
                    {item.merged
                      ? "합쳤으니 워크트리와 브랜치를 지워요"
                      : room
                        ? "별도 워크트리로 보관해요"
                        : "합친 기록이 없어 남겨요"}
                  </li>
                ))}
              </ul>
              <p className="ag-muted">
                커밋하지 않은 변경이나 합친 뒤 새 커밋이 있으면 지우지 않아요. 원격 저장소는
                건드리지 않아요.
              </p>
            </section>
          )}
        </>
      )}
      <div className="ag-sheet-actions">
        <button className="ag-button" type="button" onClick={onClose}>
          나중에
        </button>
        <button
          className="ag-button"
          data-variant="primary"
          type="button"
          aria-busy={busy}
          disabled={busy || plan === null || open > 0}
          onClick={() =>
            next.guard(() => {
              setBusy(true);
              let result: JobCompletionResult | null = null;
              let previewStopped = false;
              void app
                .act("이 일을 끝냈어요.", async () => {
                  result = await app.api.completeJob(job.goal.id, [...kept]);
                  if (server !== null && stopPreview) {
                    // The job is ended either way; a server that will not stop stays visible.
                    previewStopped = await server.stop().then(
                      () => true,
                      () => false,
                    );
                  }
                })
                .then((done) => {
                  setBusy(false);
                  if (done && result !== null) {
                    setEnded({ result, stopped: previewStopped ? server!.name : null });
                    next.refreshPreviews();
                  }
                });
            })
          }
        >
          {busy ? "끝내는 중…" : cleaning === 0 ? "끝내기" : `끝내고 ${cleaning}개 정리`}
        </button>
      </div>
    </Sheet>
  );
}

function keepReason(keep: JobAgentKeep): string {
  switch (keep) {
    case "held":
      return "사람이 잡고 있어 남겨요";
    case "other-work":
      return "다른 일을 맡고 있어 남겨요";
    case "working":
      return "지금 일하는 중이라 남겨요";
    case "person":
      return "남겨요";
  }
}

function branchReason(reason: JobCompletionResult["worktrees"][number]["reason"]): string {
  switch (reason) {
    case "changes":
      return "커밋하지 않은 변경이 있어 남겼어요";
    case "unmerged":
      return "합친 뒤 새 커밋이 있어 남겼어요";
    case "in-use":
      return "열린 터미널이나 Naru 기록이 있어 남겼어요";
    case "missing":
      return "이미 없어요";
    case "failed":
    case null:
      return "git이 지우지 못해 남겼어요";
  }
}
