import { useState, type ReactNode } from "react";
import type { Handoff } from "@naru/contracts/naru-agent/v1";
import type { MergeRequest, RoomView } from "@naru/contracts/naru-agent/v1/room";
import { useAgentApp } from "./agent-context";
import { currentAppBasePath } from "./app-base-path";
import type { HandoffDrafts } from "./api";
import { browserStorage } from "./next-choice";
import { useNextScreen } from "./next-context";
import { useStream } from "./stream-context";
import { clock, roomName } from "./stream-model";
import { blockedSteps, describeChange, returnEvents, type ReturnEvent } from "./return-model";

const badge: Record<ReturnEvent["kind"], string> = {
  test: "시험 보고",
  answered: "답변 저장",
  delivered: "답변 전달",
  read: "답변 확인",
  done: "완료",
  review: "검토 중",
  resumed: "진행 재개",
  preview: "자동 복구",
  check: "확인 필요",
  waiting: "재확인 중",
};

function readThrough(key: string): number {
  try {
    const last = Number(browserStorage()?.getItem(key));
    return Number.isFinite(last) && last > 0 && last <= Date.now() ? last : 0;
  } catch {
    return 0;
  }
}

/** Read progress and consent are separate. Highlight open issues even after clearing history. */
export function ReturnSummary({
  count,
  urgent,
}: {
  readonly count: number;
  readonly urgent: number;
}): React.JSX.Element {
  const stream = useStream();
  const app = useAgentApp();
  const { previews } = useNextScreen();
  const key = "naru.stream.through:" + currentAppBasePath();
  const [last, setLast] = useState(() => readThrough(key));
  const [all, setAll] = useState(false);
  const since = last || app.now - 86_400_000;
  const events = returnEvents(stream.rooms, previews, since);
  const alerts = events.filter((event) => event.kind === "check").length;
  const mark = () => {
    // Mark only changes already returned by the server. A slow poll must not lose a newer event.
    const at = Math.max(
      last,
      ...events
        .filter((event) => event.kind !== "waiting" && event.kind !== "check")
        .map((event) => Date.parse(event.at)),
    );
    if (at <= last) return;
    setLast(at);
    try {
      browserStorage()?.setItem(key, String(at));
    } catch {
      /* In-memory reading still works. */
    }
  };
  const limit = Math.max(2, alerts);
  const canMark = events.some((e) => e.kind !== "check" && e.kind !== "waiting");
  const label =
    last === 0
      ? "최근 24시간"
      : new Date(last).toLocaleString("ko-KR", {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }) + " 이후";
  return (
    <section className="d-return" aria-label="다녀온 사이">
      <div className="d-return-head">
        <h2>다녀온 사이</h2>
        <span className="d-return-count" aria-live="polite">
          {count > 0 ? "내 차례 " + count + "건" : "기다리는 요청 없음"}
          {urgent > 0 ? " · 긴급 " + urgent + "건" : ""}
        </span>
        <small>{label}</small>
      </div>
      {events.length > 0 && (
        <>
          <ul className="d-history">
            {(all ? events : events.slice(0, limit)).map((event) => {
              const view = stream.rooms.find((v) => v.room.id === event.roomId);
              const line = (
                <>
                  <span data-status={event.kind}>{badge[event.kind]}</span>
                  <span>{event.title}</span>
                  <time dateTime={event.at}>{clock(event.at)}</time>
                </>
              );
              return (
                <li key={event.id}>
                  {view ? (
                    <button
                      type="button"
                      title={roomName(view)}
                      onClick={() =>
                        stream.openRoom(
                          view.room.id,
                          event.kind === "preview" ? "preview" : undefined,
                        )
                      }
                    >
                      {line}
                    </button>
                  ) : (
                    <div>{line}</div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="d-history-links">
            {events.length > limit && (
              <button
                type="button"
                className="d-link"
                aria-expanded={all}
                onClick={() => setAll(!all)}
              >
                {all ? "접기" : "기록 " + events.length + "건 모두 보기"}
              </button>
            )}
            {canMark && (all || events.length <= limit) && (
              <button className="d-link" type="button" onClick={mark}>
                여기까지 읽음
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export function DecisionContext({
  view,
  handoff,
  drafts,
}: {
  readonly view: RoomView;
  readonly handoff: Handoff;
  readonly drafts: HandoffDrafts | null;
}): React.JSX.Element {
  const app = useAgentApp();
  const { payload } = handoff;
  const blocked = blockedSteps(view, handoff);
  const current = drafts?.current;
  const original = view.goal.verbatim?.trim();
  const observations = payload.observations ?? [];
  return (
    <div className="d-reasons">
      {payload.urgentReason && (
        <p className="d-warning">
          <b>긴급</b> · {payload.urgentReason}
        </p>
      )}
      {original && original !== payload.reason && (
        <p className="d-origin">
          “{original.length > 155 ? original.slice(0, 152) + "…" : original}”
        </p>
      )}
      {observations.length > 0 && (
        <div className="d-proof" role="group" aria-label="작업자가 보고한 확인 결과">
          <small className="d-round">작업자가 확인한 결과</small>
          {observations.map((item, i) => (
            <div key={i}>
              <span>{item.check}</span>
              <strong data-outcome={item.outcome}>{item.result}</strong>
            </div>
          ))}
        </div>
      )}
      {payload.risks.length > 0 && <p className="d-warning">{payload.risks[0]}</p>}
      {payload.recommendation &&
        !payload.options.some((o) => o.label === payload.recommendation) && (
          <p>
            <b>제안</b> · {payload.recommendation}
          </p>
        )}
      {blocked.length > 0 && (
        <p>
          <b>답을 기다리는 일</b> · {blocked.join(", ")}
        </p>
      )}
      {payload.independentWorkToContinue.length > 0 && (
        <p>
          <b>따로 진행할 일</b> · {payload.independentWorkToContinue.join(", ")}
        </p>
      )}
      <p className="d-round">
        {handoff.round ?? 1}차 질문
        {current != null && (
          <>
            {" "}
            · 지금 {current.seq}판
            {current.picture === "taken" && (
              <>
                {" "}
                ·{" "}
                <a
                  className="d-link"
                  href={app.api.draftPictureUrl(current.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  지금 판 열기 ↗
                </a>
              </>
            )}
          </>
        )}
      </p>
    </div>
  );
}

/** A refreshed question or picture cannot silently rebind the buttons under a person's fingers. */
export function DecisionGuard({
  handoff,
  drafts,
  refresh,
  children,
}: {
  readonly handoff: Handoff;
  readonly drafts: HandoffDrafts | null;
  readonly refresh: () => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [seen, setSeen] = useState(() => ({ handoff, id: handoff.draftId ?? null }));
  const current = drafts?.current?.id ?? handoff.draftId ?? null;
  if (handoff.draftId != null && drafts?.current == null)
    return (
      <p className="d-recheck" role="status">
        시안 정보를 확인하고 있어요.{" "}
        <button type="button" className="d-link" onClick={refresh}>
          다시 불러오기
        </button>
      </p>
    );
  const changed =
    seen.handoff.id === handoff.id &&
    ((seen.handoff.round ?? 1) !== (handoff.round ?? 1) || seen.id !== current);
  if (!changed) return <>{children}</>;
  const differences = describeChange(seen.handoff, handoff);
  return (
    <div role="alert" className="d-recheck">
      <b>
        {seen.handoff.round !== handoff.round
          ? "질문이 " + (handoff.round ?? 1) + "차로 바뀌었어요"
          : "새 시안이 올라왔어요"}
      </b>
      {differences.map((change, i) => (
        <p key={i}>{change}</p>
      ))}
      {current !== seen.id && drafts?.current && (
        <p>확인할 시안이 {drafts.current.seq}판으로 바뀌었어요.</p>
      )}
      <button type="button" className="d-chip" onClick={() => setSeen({ handoff, id: current })}>
        바뀐 내용 확인하고 답하기
      </button>
    </div>
  );
}

export function MergeEvidence({
  view,
  merge,
}: {
  readonly view: RoomView;
  readonly merge: MergeRequest;
}): React.JSX.Element {
  const stream = useStream();
  const row = view.tasks.find((r) => r.task.id === merge.taskId);
  const reasons = row?.mergeReasons ?? [];
  return (
    <div className="d-reasons">
      <p>
        <b>합칠 커밋</b> · <code title={merge.headCommit}>{merge.headCommit.slice(0, 12)}</code> ·{" "}
        <button
          type="button"
          className="d-link"
          onClick={() => stream.openRoom(view.room.id, "changes")}
        >
          변경 보기
        </button>
      </p>
      <div className="d-proof">
        {(["correctness", "intent"] as const).map((kind) => {
          const review = row?.reviews?.find((r) => r.kind === kind);
          const stale = reasons.some((r) => r.startsWith("stale-" + kind));
          return (
            <div key={kind}>
              <span>
                {kind === "intent" ? "사용자 의도" : "정확성"}
                {review?.findings ? " · " + review.findings : ""}
              </span>
              <strong
                data-outcome={
                  stale
                    ? "problem"
                    : review === undefined
                      ? "info"
                      : review.verdict === "pass"
                        ? "pass"
                        : "problem"
                }
              >
                {stale
                  ? "재검토 필요"
                  : !review
                    ? "검토 전"
                    : review.verdict === "pass"
                      ? "통과"
                      : "수정 필요"}
              </strong>
            </div>
          );
        })}
      </div>
      {reasons.some((r) => r.startsWith("stale-")) && (
        <p className="d-warning">
          검토한 커밋이나 지시가 달라졌어요. 새 검토와 합치기 요청이 필요해요.
        </p>
      )}
      {reasons.some((r) => r.startsWith("open-handoff-")) && (
        <p className="d-warning">이 작업에 걸린 질문이 남아 있어요.</p>
      )}
      {merge.overlaps?.map((other) => {
        const room = stream.rooms.find((item) => item.room.id === other.roomId);
        return (
          <p key={other.requestId} className="d-warning">
            {room ? (
              <button
                type="button"
                className="d-link"
                onClick={() => stream.openRoom(room.room.id, "changes")}
              >
                {roomName(room)}
              </button>
            ) : (
              "다른 방"
            )}{" "}
            작업과 파일 {other.files}개가 겹쳐요.{" "}
            {other.lead === "ok"
              ? "그쪽이 먼저 합쳐요."
              : merge.lead === "ok"
                ? "이쪽이 먼저 합쳐요."
                : "총괄이 순서를 정해요."}
          </p>
        );
      })}
      <p>
        총괄 · {merge.lead === "ok" ? "허락" : merge.lead === "wait" ? "보류" : "확인 중"}
        {merge.leadNote ? " · " + merge.leadNote : ""}
      </p>
    </div>
  );
}
