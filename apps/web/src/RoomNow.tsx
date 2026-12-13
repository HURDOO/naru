import type { RoomChangesView, RoomView } from "@naru/contracts/naru-agent/v1/room";
import { useAgentApp } from "./agent-context";
import { ReadMore, ShortText } from "./Reading";
import { excerpt, testResult } from "./reading-model";
import { actionLabel, roomNow, turnTitle } from "./room-now";
import { clock, type Turn } from "./stream-model";
import { useStream, type WorkTab } from "./stream-context";

/** A place to resume. Decision links navigate to the existing controls and never answer anything. */
export function RoomNow({
  view,
  changes,
  onTab,
  onTurn,
}: {
  readonly view: RoomView;
  readonly changes: RoomChangesView | null;
  readonly onTab: (tab: WorkTab) => void;
  readonly onTurn: (turn: Turn) => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const now = roomNow(view, app.working);
  const approvals = app.inbox.filter(
    (item) =>
      item.kind === "approval" &&
      view.members.some((member) => member.agentSessionId === item.agent.id),
  );
  const requests = now.actions.length + approvals.length;
  const goal = view.goal.verbatim?.trim();
  const places = changes?.places;
  const files = places?.reduce((n, p) => n + p.files.length, 0);
  const last = now.recentTest?.test;
  const failed = now.failed[0];
  const closed =
    view.completedAt !== null ? "끝난 방" : view.room.stoppedAt !== null ? "멈춘 방" : null;
  const line = (item: (typeof now.rows)[number]) => (
    <div className="d-brief-row" key={item.row.task.id} data-warning={item.problem || undefined}>
      <span>{item.state}</span>
      <div>{excerpt(item.row.task.title, 48)}</div>
      <time dateTime={item.at}>{clock(item.at)}</time>
    </div>
  );
  const decision = (item: Turn) => (
    <button
      key={item.kind === "request" ? item.handoff.id : item.kind}
      className="d-brief-ask"
      type="button"
      onClick={() => onTurn(item)}
    >
      <b>{actionLabel(item)}</b>
      <span>{turnTitle(item)}</span>
      <span aria-hidden="true">›</span>
    </button>
  );
  const visible = Math.max(
    2,
    now.actions.filter((t) => t.kind === "request" && t.handoff.payload.urgentReason).length,
  );
  const moreTasks =
    now.rows.length > now.progress.length ||
    now.rows.some(
      ({ row }) =>
        row.latestTest ||
        excerpt(row.task.title, 48) !== row.task.title ||
        row.task.assigneeAgentSessionId,
    );
  const testBadge = last && !failed && (
    <span className="d-brief-test" data-outcome={last.exitCode === 0 ? "pass" : "info"}>
      <b>최근 시험 · {testResult(last)}</b>
    </span>
  );
  return (
    <section aria-label="지금 이 방" className="d-brief">
      {requests > 0 && (
        <div className="d-brief-attention">
          <h3>내 차례 {requests}건</h3>
          {approvals.length > 0 && (
            <button type="button" className="d-brief-ask" onClick={() => stream.openStream()}>
              <b>실행 승인</b>
              <span>줄기에서 명령 확인 · {approvals.length}건</span>
              <span aria-hidden="true">›</span>
            </button>
          )}
          {now.actions.slice(0, visible).map(decision)}
          {now.actions.length > visible && (
            <ReadMore label={`나머지 ${now.actions.length - visible}건 보기`}>
              {now.actions.slice(visible).map(decision)}
            </ReadMore>
          )}
        </div>
      )}
      <div className="d-brief-goal">
        <h3>맡긴 일 {closed && <span>{closed}</span>}</h3>
        {goal ? (
          <ShortText label="처음 부탁 전체 보기" text={goal} limit={88} />
        ) : (
          <p className="d-faint">남아 있는 원문이 없어요.</p>
        )}
        {now.person && now.person.text !== goal && (
          <div className="d-brief-message">
            <small>내 마지막 말 · {clock(now.person.at)}</small>
            <ShortText
              key={now.person.at}
              label="내 말 전체 보기"
              text={now.person.text}
              limit={60}
            />
          </div>
        )}
      </div>
      <div className="d-brief-progress">
        <h3>진행 상황 {now.counts && <span>{now.counts}</span>}</h3>
        {now.active.slice(0, 2).map(({ agent, activity }) => (
          <div className="d-brief-live" key={agent.id}>
            <span className="d-pulse" />
            <b>{agent.nameWord ?? "작업자"}</b>
            {excerpt(activity, 44)}
          </div>
        ))}
        {now.active.length > 2 && <small>외 {now.active.length - 2}명 작업 중</small>}
        {now.recovery && <p className="d-warning">{now.recovery.title}</p>}
        {now.important.length > 1 && (
          <p className="d-warning">실패·막힘·재검토 {now.important.length}건</p>
        )}
        {now.progress.map(line)}
        {now.atExchangeLimit && (
          <ReadMore label="한도 안내" before={<small>작업자 간 메시지 한도 도달</small>}>
            <p>
              반복 대화를 막으려고 작업자 간 메시지를 {view.exchanges}개로 제한했어요. 작업과 보고는
              계속할 수 있어요.
            </p>
            <p>방에 글을 쓰면 한도가 초기화돼요. 새 지시로 기록돼서 재검토가 필요해요.</p>
          </ReadMore>
        )}
        {failed && (
          <p className="d-warning">
            시험 실패 · {excerpt(failed.task.title, 32)}
            {now.failed.length > 1 && " 외 " + (now.failed.length - 1) + "건"}
            {failed.test.summary && " — " + excerpt(failed.test.summary, 48)}
          </p>
        )}
        {!now.rows.length && !now.active.length && !closed && !now.recovery && (
          <p className="d-faint">
            {requests ? "답을 기다리고 있어요." : "아직 기록된 작업이 없어요."}
          </p>
        )}
        {moreTasks && (
          <ReadMore before={testBadge} label={`작업 ${now.rows.length}개 상세 보기`}>
            <ul className="d-brief-tasks">
              {now.rows.map(({ row, state, problem }) => (
                <li key={row.task.id}>
                  <small className={problem ? "d-warning" : undefined}>
                    {state} ·{" "}
                    {app.agentById(row.task.assigneeAgentSessionId)?.nameWord ?? "담당자 미지정"}
                  </small>
                  <p>{row.task.title}</p>
                  {row.latestTest && (
                    <p
                      className={
                        row.latestTest.exitCode !== null && row.latestTest.exitCode !== 0
                          ? "d-warning"
                          : "d-faint"
                      }
                    >
                      시험 보고 {testResult(row.latestTest)} · {row.latestTest.summary}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </ReadMore>
        )}
      </div>
      {now.report && (
        <div className="d-brief-news">
          <h3>
            마지막 보고 <time dateTime={now.report.createdAt}>{clock(now.report.createdAt)}</time>
          </h3>
          <ShortText
            key={now.report.id}
            text={now.report.text}
            label="보고 전체 보기"
            limit={90}
            markdown
          />
        </div>
      )}
      <div className="d-brief-links">
        {view.tasks.some((row) => row.workProjectId) && (
          <button
            type="button"
            onClick={() => {
              const row = view.tasks.find((r) => r.workProjectId);
              stream.openBranches(row?.task.projectId, row?.workProjectId ?? undefined);
            }}
          >
            워크트리 지도 <span aria-hidden="true">›</span>
          </button>
        )}
        {view.documents.length > 0 && (
          <button type="button" onClick={() => onTab("doc")}>
            문서 {view.documents.length}개 <span aria-hidden="true">›</span>
          </button>
        )}
        {!!places?.length && (
          <button type="button" onClick={() => onTab("changes")}>
            {places.some((p) => p.error) ? "변경 확인 필요" : "바뀐 파일 " + files + "개"}{" "}
            <span aria-hidden="true">›</span>
          </button>
        )}
      </div>
    </section>
  );
}
