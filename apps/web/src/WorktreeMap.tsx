import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  BranchComparison,
  ProjectBranches,
  RoomBranch,
  MergeRequest,
  RoomView,
} from "@naru/contracts/naru-agent/v1/room";
import { useAgentApp } from "./agent-context";
import { ReadMore } from "./Reading";
import { excerpt, mergeDecision, testResult } from "./reading-model";
import { MergeEvidence } from "./ReturnSummary";
import { useStream } from "./stream-context";
import { useNextScreen } from "./next-context";
import { useMedia } from "./agent-dom";
import "./worktree-map.css";

function validReviews(
  row: RoomView["tasks"][number] | undefined,
  diff: BranchComparison | undefined,
) {
  return (
    !!diff &&
    ["correctness", "intent"].every((kind) => {
      const latest = row?.reviews?.findLast((r) => r.kind === kind);
      return (
        latest?.verdict === "pass" &&
        latest.reviewedCommit === diff.pair.headCommit &&
        !row?.mergeReasons?.includes("stale-" + kind + "-instructions")
      );
    })
  );
}

function branchState(
  branch: RoomBranch,
  diff: BranchComparison | undefined,
  room: RoomView | null,
) {
  if (!diff) return "확인 필요";
  if (diff.dirty) return "커밋 전 변경";
  if (!diff.ahead) return branch.merged ? "합침" : diff.behind ? "기준에 포함" : "차이 없음";
  if (!branch.current) return "이전 분기";
  if (
    branch.status === "done" &&
    room?.room.id === branch.roomId &&
    !validReviews(
      room.tasks.find((r) => r.task.id === branch.taskId),
      diff,
    )
  )
    return "재검토 필요";
  if (branch.completed && !branch.request?.roomCompletedAt) return "방 종료 · 보관";
  const request = branch.request;
  if (request?.lead === "wait") return "총괄 보류";
  if (request && request.person !== "declined") {
    if (
      request.headCommit !== diff.pair.headCommit ||
      request.targetCommit !== diff.pair.targetCommit ||
      request.targetBranch !== diff.pair.targetBranch
    )
      return "재확인";
    return request.lead === "ok" ? "총괄 허락" : "총괄 확인 중";
  }
  if (branch.status === "done") return "완료 · 보관";
  if (branch.status === "review") return "검토 중";
  if (branch.status === "blocked" || branch.status === "failed") return "확인 필요";
  return branch.status === "cancelled" ? "취소" : "작업 중";
}

/** An overview of the actual checkouts of each project. Git reads only happen on demand. */
export function WorktreeMap({
  initial,
  close,
}: {
  initial: { projectId: string | undefined; workProjectId: string | undefined };
  close: () => void;
}) {
  const app = useAgentApp();
  const stream = useStream();
  const dialog = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<readonly RoomBranch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [project, setProject] = useState(initial.projectId);
  const [selection, setSelection] = useState(initial.workProjectId);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const refresh = () => setRevision((n) => n + 1);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    let live = true;
    void app.api.roomBranches().then(
      ({ branches }) => {
        if (live) {
          setList(branches);
          setFailed(false);
        }
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [app.api, revision]);
  const projects = [
    ...new Set([
      ...(initial.projectId ? [initial.projectId] : []),
      ...(list ?? []).map((b) => b.projectId),
    ]),
  ];
  const active = project ?? projects[0];
  const branches = list?.filter((b) => b.projectId === active) ?? [];
  const act = async (label: string, action: () => Promise<unknown>) => {
    if (busy || !app.mutationAllowed) return;
    setBusy(true);
    setNotice(null);
    try {
      await action();
      setNotice({ error: false, text: label });
    } catch (error) {
      setNotice({
        error: true,
        text: error instanceof Error ? error.message : "처리하지 못했어요. 다시 확인해 주세요.",
      });
    } finally {
      setBusy(false);
      stream.refreshRooms();
      refresh();
    }
  };
  return (
    <dialog
      className="d-map"
      aria-labelledby="branch-heading"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2 id="branch-heading">워크트리</h2>
        {projects.length > 0 && (
          <select
            className="d-inp"
            aria-label="워크트리 프로젝트"
            disabled={busy}
            value={active}
            onChange={(e) => {
              setProject(e.target.value);
              setSelection(undefined);
              setNotice(null);
            }}
          >
            {projects.map((id) => (
              <option value={id} key={id}>
                {app.projectName(id)}
              </option>
            ))}
          </select>
        )}
        <button
          className="d-link"
          type="button"
          disabled={busy}
          onClick={() => {
            refresh();
            setNotice(null);
          }}
        >
          새로고침
        </button>
        <button
          className="d-icon d-touch"
          type="button"
          aria-label="지도 닫기"
          disabled={busy}
          onClick={close}
        >
          ×
        </button>
      </header>
      {notice && (
        <p
          className={notice.error ? "d-warning" : "d-map-ok"}
          role={notice.error ? "alert" : "status"}
        >
          {notice.text}
        </p>
      )}
      {failed ? (
        <p role="alert">워크트리 목록을 읽지 못했어요. 새로고침해 주세요.</p>
      ) : list === null ? (
        <p role="status">방의 작업을 찾는 중…</p>
      ) : !active || !branches.length ? (
        <p>아직 방에서 만든 워크트리가 없어요. 브랜치가 생기면 여기서 비교할 수 있어요.</p>
      ) : (
        <BranchTree
          key={active}
          {...{ branches, busy, act, revision }}
          selected={selection}
          select={(id) => {
            setSelection(id);
            setNotice(null);
          }}
        />
      )}
    </dialog>
  );
}

type Change = (label: string, action: () => Promise<unknown>) => Promise<void>;

function BranchTree({
  branches,
  selected,
  select,
  revision,
  busy,
  act,
}: {
  branches: readonly RoomBranch[];
  selected: string | undefined;
  select: (id: string) => void;
  revision: number;
  busy: boolean;
  act: Change;
}) {
  const { api } = useAgentApp();
  const small = useMedia("(max-width: 740px)");
  const [data, setData] = useState<ProjectBranches | null>(null);
  const [failed, setFailed] = useState(false);
  const project = branches[0]!.projectId;
  const keys = branches.map((b) => b.workProjectId).join();
  useEffect(() => {
    let live = true;
    void api.compareBranches(project).then(
      (result) => {
        if (live) {
          setData(result);
          setFailed(false);
        }
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [api, project, revision, keys]);
  const comparison = (b: RoomBranch) =>
    data?.comparisons.find((c) => c.workProjectId === b.workProjectId);
  const sorted = branches.toSorted(
    (a, b) => (comparison(b)?.behind ?? -1) - (comparison(a)?.behind ?? -1),
  );
  const active =
    branches.find((b) => b.workProjectId === selected) ??
    (selected === undefined
      ? (branches.find((b) => b.current && !b.merged) ?? branches[0])
      : undefined);
  const included = active ? (comparison(active)?.includes ?? []) : [];
  const detail = useRef<HTMLElement>(null);
  const { room, unavailable } = useBranchRoom(active?.roomId, revision);
  const live = (b: RoomBranch): RoomBranch => {
    if (!room || b.roomId !== room.room.id) return b;
    const row = room.tasks.find((t) => t.task.id === b.taskId);
    return {
      ...b,
      status: row?.task.status ?? b.status,
      completed: !!room.completedAt,
      current: row?.workProjectId === b.workProjectId,
      request:
        row?.workProjectId === b.workProjectId
          ? (room.mergeRequests.find((m) => m.taskId === b.taskId && m.status === "open") ?? null)
          : null,
      merged: room.mergeRequests.some(
        (m) => m.workProjectId === b.workProjectId && m.status === "merged",
      ),
    };
  };
  const choose = (id: string) => {
    select(id);
    if (small)
      requestAnimationFrame(() => {
        detail.current?.focus({ preventScroll: true });
        detail.current?.scrollIntoView({ block: "start" });
      });
  };
  if (failed)
    return (
      <p role="alert">
        기준 브랜치를 확인하지 못했어요. 프로젝트의 연결과 체크아웃을 확인하고 새로고침해 주세요.
      </p>
    );
  if (!data) return <p role="status">Git에서 분기를 확인하는 중…</p>;
  return (
    <div className="d-map-grid">
      <section className="d-branches" aria-label="프로젝트 분기">
        <div className="d-trunk">
          <strong>{data.target.branch}</strong> <code>{data.target.commit.slice(0, 8)}</code>
          <span>기준 · {branches.length}개 분기</span>
        </div>
        <p>완료한 작업은 따로 남아요. 선택한 분기만 합칠 수 있어요.</p>
        <ul>
          {sorted.map((branch, index) => {
            const b = live(branch);
            const diff = comparison(b);
            const label = branchState(b, diff, room);
            const together = included.includes(b.workProjectId);
            const fork =
              diff && (index === 0 || comparison(sorted[index - 1]!)?.base !== diff.base);
            return (
              <li
                key={b.workProjectId}
                data-included={together || undefined}
                data-integrated={(diff?.ahead === 0 && b.merged) || undefined}
              >
                {fork && (
                  <div className="d-fork">
                    <code>{diff.base.slice(0, 7)}</code>
                    <span>
                      {diff.behind ? "기준에서 " + diff.behind + "커밋 전" : "현재 기준"} · 분기점
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={branch === active}
                  onClick={() => choose(b.workProjectId)}
                >
                  <span className="d-branch-name">
                    <b>{excerpt(b.title, 42)}</b>
                    <span
                      data-good={
                        ["완료 · 보관", "합침", "총괄 허락", "방 종료 · 보관"].includes(label) ||
                        undefined
                      }
                    >
                      {label}
                    </span>
                  </span>
                  <code>{b.branch}</code>
                  {diff && (
                    <small>
                      커밋 {diff.ahead}개 · 파일 {diff.files}개
                      {together && <span> · 선택한 분기에 포함</span>}
                      {diff.includes.length > 0 && (
                        <span> · 다른 분기 {diff.includes.length}개 포함</span>
                      )}
                      {diff.shared.length > 0 && (
                        <span> · 다른 분기 {diff.shared.length}개와 겹침</span>
                      )}
                      {diff.targetOverlap > 0 && (
                        <span> · 기준과 {diff.targetOverlap}파일 겹침</span>
                      )}
                    </small>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="d-branch-detail" ref={detail} aria-label="선택한 워크트리" tabIndex={-1}>
        {active ? (
          <BranchDetail
            key={active.workProjectId}
            branch={live(active)}
            diff={comparison(active)}
            target={data.target}
            {...{ busy, room, unavailable, branches, choose }}
            act={(label, action) => {
              select(active.workProjectId);
              return act(label, action);
            }}
          />
        ) : (
          <p>선택한 워크트리가 없어졌어요. 다른 분기를 골라 주세요.</p>
        )}
      </section>
    </div>
  );
}

/** One snapshot drives both the selected node and its controls, including a lead's late answer. */
function useBranchRoom(roomId: string | undefined, revision: number) {
  const { api } = useAgentApp();
  const [room, setRoom] = useState<RoomView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!roomId) return;
    let live = true;
    let timer: number | undefined;
    const read = async () => {
      try {
        const view = await api.room(roomId);
        if (live) {
          setRoom(view);
          setFailed(null);
        }
      } catch {
        if (live) setFailed(roomId);
      }
      if (live) timer = window.setTimeout(() => void read(), 3000);
    };
    void read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [api, roomId, revision]);
  return { room: room?.room.id === roomId ? room : null, unavailable: failed === roomId };
}

function BranchDetail({
  branch,
  diff,
  target,
  act,
  busy,
  room,
  unavailable,
  branches,
  choose,
}: {
  branch: RoomBranch;
  diff: BranchComparison | undefined;
  target: ProjectBranches["target"];
  act: Change;
  busy: boolean;
  room: RoomView | null;
  unavailable: boolean;
  branches: readonly RoomBranch[];
  choose: (id: string) => void;
}) {
  const { previews } = useNextScreen();
  const stream = useStream();
  const { roomId, workProjectId, taskId } = branch;
  const row = room?.tasks.find((r) => r.task.id === taskId);

  const request = branch.request;
  const reason = room ? branchBlocker(room, branch, diff, target) : null;
  const test = row?.latestTest;
  const closed = !!room?.completedAt;
  const holding =
    request?.lead === "wait" &&
    !!request.workProjectId &&
    (request.roomCompletedAt ?? null) === room?.completedAt &&
    request.headCommit === diff?.pair.headCommit &&
    !row?.mergeReasons?.includes("stale-merge-instructions");
  const open = () => stream.openRoom(roomId);
  return (
    <>
      <button type="button" className="d-link" disabled={busy} onClick={open}>
        {excerpt(branch.roomTitle, 40)} · 방 열기 ›
      </button>
      <h3>{branch.title}</h3>
      <div className="d-map-pair">
        <div>
          <span>작업</span>
          <code>{branch.branch}</code>
          {diff?.pair.headCommit.slice(0, 8)}
        </div>
        <div>
          <span>대상</span>
          <code>{target.branch}</code>
          {target.commit.slice(0, 8)}
        </div>
      </div>
      {diff && (
        <p>
          분기점 이후 작업에 {diff.ahead}커밋 · 기준에 {diff.behind}커밋
        </p>
      )}
      {diff && diff.targetOverlap > 0 && (
        <p className="d-warning">
          기준 브랜치에서도 같은 파일 {diff.targetOverlap}개가 바뀌었어요. 합치기 전에 변경을 확인해
          주세요.
        </p>
      )}
      {diff && diff.includes.length > 0 && (
        <div className="d-included">
          <b>합치면 이 작업의 커밋도 함께 반영돼요.</b>
          {diff.includes.map((id) => (
            <button
              type="button"
              key={id}
              disabled={busy}
              className="d-link"
              onClick={() => choose(id)}
            >
              {excerpt(branches.find((b) => b.workProjectId === id)?.title ?? "다른 분기", 38)} ›
            </button>
          ))}
        </div>
      )}
      {diff?.shared
        .filter((other) => !diff.includes.includes(other.workProjectId))
        .map((other) => (
          <button
            type="button"
            disabled={busy}
            className="d-link"
            key={other.workProjectId}
            onClick={() => choose(other.workProjectId)}
          >
            {excerpt(
              branches.find((b) => b.workProjectId === other.workProjectId)?.title ?? "다른 작업",
              26,
            )}
            와 파일 {other.files}개 겹침 ›
          </button>
        ))}
      <div className="d-acts">
        <button
          type="button"
          className="d-chip"
          disabled={busy}
          onClick={() => stream.openRoom(roomId, "changes", workProjectId)}
        >
          변경 보기
        </button>
        {branch.current && previews.some((p) => p.workProjectId === workProjectId) && (
          <button
            type="button"
            className="d-chip"
            disabled={busy}
            onClick={() => stream.openRoom(roomId, "preview", workProjectId)}
          >
            미리보기
          </button>
        )}
      </div>
      {unavailable ? (
        <p role="alert">검토 기록을 읽지 못했어요. 다시 확인 중이에요.</p>
      ) : !room ? (
        <p role="status">검토 기록을 읽는 중…</p>
      ) : (
        <>
          {closed && diff && diff.ahead > 0 && (
            <p>끝난 방에 보관한 분기예요.{!reason && " 방을 다시 열지 않고 합칠 수 있어요."}</p>
          )}
          {branch.current && test && (
            <p className={test.exitCode !== null && test.exitCode !== 0 ? "d-warning" : ""}>
              시험 보고 · {testResult(test)} · {excerpt(test.summary, 60)}
            </p>
          )}
          {branch.current && request && (holding || request.person !== "declined") && (
            <MergeEvidence view={room} merge={request} />
          )}
          {reason && <p className="d-map-hint">{reason}</p>}

          {branch.current && (
            <BranchActions
              {...{ room, diff, request, holding, reason, busy, act, workProjectId }}
            />
          )}
        </>
      )}
    </>
  );
}

/** The server rechecks all gates against live Git. This explains the current snapshot. */
function branchBlocker(
  room: RoomView,
  branch: RoomBranch,
  diff: BranchComparison | undefined,
  target: ProjectBranches["target"],
) {
  const row = room.tasks.find((r) => r.task.id === branch.taskId);
  if (!diff) return "이 분기를 읽지 못했어요. 연결과 체크아웃을 확인해 주세요.";
  if (!branch.current || row?.workProjectId !== branch.workProjectId)
    return "이전 작업 자리예요. 같은 작업의 최신 분기에서 합칠 수 있어요.";
  if (diff.dirty) return "이 작업에 커밋하지 않은 변경이 있어요.";
  if (!diff.ahead) return branch.merged ? "기준 브랜치에 합쳤어요." : "기준에 없는 커밋이 없어요.";
  if (room.room.stoppedAt) return "멈춘 방이에요. 먼저 방에서 작업을 재개해 주세요.";
  if (target.dirty) return "기준 브랜치에 커밋하지 않은 변경이 있어요.";
  if (row.mergeReasons?.some((r) => r.startsWith("open-handoff-")))
    return "작업을 막고 있는 질문에 먼저 답해 주세요.";
  if (!["review", "done"].includes(row.task.status)) return "작업이 끝나면 합칠 수 있어요.";
  if (!validReviews(row, diff)) return "현재 커밋과 지시의 정확성·의도를 다시 검토해 주세요.";
  return null;
}

type CommandProps = { busy: boolean; act: Change };
function BranchActions({
  room,
  diff,
  request,
  holding,
  reason,
  busy,
  act,
  workProjectId,
}: CommandProps & {
  room: RoomView;
  diff: BranchComparison | undefined;
  request: MergeRequest | null;
  holding: boolean;
  reason: string | null;
  workProjectId: string;
}) {
  const { api, mutationAllowed } = useAgentApp();
  const stream = useStream();
  if (!mutationAllowed)
    return (
      <button
        className="d-chip"
        type="button"
        disabled={stream.takingControl}
        onClick={() => stream.guard(() => undefined)}
      >
        이 기기에서 제어하기
      </button>
    );
  const canReopen = room.completedAt && reason && diff?.ahead !== 0;
  return (
    <>
      {canReopen && <ReopenRoom roomId={room.room.id} {...{ act, busy }} />}
      {!reason && diff && !holding && (
        <MergeChoice
          key={request?.id ?? "new"}
          {...{ room, workProjectId, diff, busy, act, request }}
        />
      )}
      {request && request.person !== "declined" && (
        <button
          className="d-link"
          type="button"
          disabled={busy}
          onClick={() =>
            void act("합치지 않고 따로 남겼어요.", () =>
              api.answerMerge(request.id, "person", false),
            )
          }
        >
          따로 두기
        </button>
      )}
    </>
  );
}

function ReopenRoom({ roomId, busy, act }: CommandProps & { roomId: string }) {
  const { api } = useAgentApp();
  const [followUp, setFollowUp] = useState("");
  return (
    <ReadMore label="방 다시 열기">
      <p>작업자에게 새 지시를 보내고 정리한 에이전트를 다시 시작해요. 이전 검토는 만료돼요.</p>
      <label>
        이어서 할 일
        <textarea
          className="d-inp"
          rows={3}
          maxLength={2000}
          value={followUp}
          onChange={(e) => setFollowUp(e.target.value)}
        />
      </label>
      <button
        type="button"
        className="d-chip"
        disabled={busy || !followUp.trim()}
        onClick={() =>
          void act("방을 다시 열었어요", async () => {
            const result = await api.reopenJob(roomId, followUp.trim());
            if (result.failed.length)
              throw new Error(
                "방은 열었지만 일부 에이전트가 시작하지 못했어요. 방에서 확인해 주세요.",
              );
          })
        }
      >
        지시를 보내고 방 다시 열기
      </button>
    </ReadMore>
  );
}

function MergeChoice({
  room,
  workProjectId,
  diff,
  busy,
  act,
  request,
}: CommandProps & {
  room: RoomView;
  workProjectId: string;
  diff: BranchComparison;
  request: MergeRequest | null;
}) {
  const { api } = useAgentApp();
  const { pair } = diff;
  const reasons = room.tasks.find((r) => r.workProjectId === workProjectId)?.mergeReasons;
  const run = (kind: "prepare" | "merge") =>
    api.branchAction(kind, workProjectId, pair, request?.id ?? null, room.completedAt);
  if (
    !request ||
    request.person === "declined" ||
    request.workProjectId !== workProjectId ||
    (request.roomCompletedAt ?? null) !== room.completedAt ||
    request.headCommit !== pair.headCommit ||
    request.targetBranch !== pair.targetBranch ||
    request.targetCommit !== pair.targetCommit ||
    reasons?.includes("stale-merge-instructions")
  ) {
    return (
      <div className="d-map-choice">
        <p>정확성·의도 검토 통과</p>
        <button
          className="d-chip"
          type="button"
          disabled={busy}
          onClick={() => void act("총괄에게 순서 확인을 요청했어요.", () => run("prepare"))}
        >
          합치기 준비
        </button>
        <small>
          {request?.lead === "wait" &&
          request.headCommit === pair.headCommit &&
          !reasons?.includes("stale-merge-instructions")
            ? "이전 보류는 유지돼요. 총괄에게 순서를 다시 확인해요."
            : "총괄에게 작업 순서만 확인해요. 최종 결정은 여기서 직접 해요."}
        </small>
      </div>
    );
  }
  const decision = mergeDecision(room, request);
  if (decision.canStandIn)
    return (
      <ReadMore label="총괄 응답이 없을 때">
        <button
          className="d-chip"
          type="button"
          disabled={busy}
          onClick={() =>
            void act("총괄 대신 순서를 허락했어요.", () =>
              api.answerMerge(request.id, "lead", true),
            )
          }
        >
          총괄 대신 허락
        </button>
      </ReadMore>
    );
  if (!decision.canApprove) return null;
  return (
    <ConfirmMerge
      diff={diff}
      busy={busy}
      commit={() => void act("선택한 커밋을 합쳤어요.", () => run("merge"))}
    />
  );
}

/** Keep focus on the same button as it becomes Cancel. A repeated Enter cannot approve. */
function ConfirmMerge({
  diff,
  busy,
  commit,
}: {
  diff: BranchComparison;
  busy: boolean;
  commit: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const target = diff.pair.targetBranch;
  return (
    <div className="d-map-choice">
      {confirm && (
        <p>
          파일 {diff.files}개의 변경을 <b>{target}</b>에 반영해요.{" "}
          {diff.includes.length > 0 && (
            <strong>다른 분기 {diff.includes.length}개의 커밋도 함께 들어가요. </strong>
          )}
          원격에는 보내지 않아요.
        </p>
      )}
      <div className="d-acts">
        <button
          className="d-chip"
          type="button"
          disabled={busy}
          aria-expanded={confirm}
          onClick={() => setConfirm((value) => !value)}
        >
          {confirm ? "취소" : "합치기"}
        </button>
        {confirm && (
          <button
            type="button"
            className="d-chip"
            data-variant="primary"
            disabled={busy}
            onClick={() => {
              setConfirm(false);
              commit();
            }}
          >
            {target}에 합치기
          </button>
        )}
      </div>
    </div>
  );
}
