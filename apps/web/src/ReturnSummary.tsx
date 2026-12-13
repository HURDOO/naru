import { useState, type ReactNode } from "react";
import type { Handoff } from "@naru/contracts/naru-agent/v1";
import type { MergeRequest, RoomView } from "@naru/contracts/naru-agent/v1/room";
import { ChatMarkdown } from "./agent-ui";
import { ReadMore } from "./Reading";
import { excerpt, mergeSummary, needsFullRequest } from "./reading-model";
import { ReturnRooms } from "./CatchUp";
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
  review: "검토 요청",
  "lead-hold": "총괄 보류",
  "lead-check": "총괄 확인 중",
  "merge-order": "순서 대기",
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
  // A completed result already includes its test status in the room recap.
  const results = new Set(
    stream.rooms.flatMap((view) =>
      view.tasks
        .filter((row) => row.task.status === "done" && row.latestTest?.exitCode === 0)
        .map((row) => "test-" + row.task.id),
    ),
  );
  const highlight = events.filter(
    (e) => e.kind !== "done" && e.kind !== "review" && !results.has(e.id),
  );
  const limit = Math.max(2, alerts);
  const displayed = all ? events : highlight.slice(0, limit);
  const folded = events.length > Math.min(limit, highlight.length);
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
      </div>
      <ReturnRooms />
      {events.length > 0 && (
        <>
          {displayed.length > 0 && (
            <ul className="d-history">
              {displayed.map((event) => {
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
                            event.kind === "preview" ? "preview" : "now",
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
          )}
          <div className="d-history-links">
            <small>{label}</small>
            {folded && (
              <button
                type="button"
                className="d-link"
                aria-expanded={all}
                onClick={() => setAll(!all)}
              >
                {all ? "접기" : "기록 " + events.length + "건 모두 보기"}
              </button>
            )}
            {canMark && (all || !folded) && (
              <button className="d-link" type="button" onClick={mark}>
                기록만 읽음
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
  const issues = observations.filter((item) => item.outcome === "problem");
  const evidence = issues[0] ?? observations.find((i) => i.outcome === "info") ?? observations[0];
  const sensitive = needsFullRequest(handoff);
  const risks = payload.risks.filter((r) => r.trim());
  const propose = payload.recommendation.trim();
  const showSuggestion =
    propose !== "" &&
    !payload.options.some((o) => o.label === propose) &&
    propose !== payload.reason.trim();
  const continuing = payload.independentWorkToContinue;
  const showGoal = handoff.kind === "design-deviation" && original && original !== payload.reason;
  const round = handoff.round ?? 1;
  const showVersion =
    current != null &&
    (current.picture === "taken" || current.seq > 1 || payload.options.some((o) => o.draftId));
  return (
    <div className="d-reasons">
      {payload.urgentReason && (
        <p className="d-warning">
          <b>긴급</b> · {payload.urgentReason}
        </p>
      )}
      {showGoal && <p className="d-origin">“{excerpt(original, 48)}”</p>}
      {evidence && (
        <div className="d-proof" role="group" aria-label="작업자가 보고한 확인 결과">
          <div>
            <span>{excerpt(evidence.check, 26)}</span>
            <strong data-outcome={evidence.outcome}>{excerpt(evidence.result, 40)}</strong>
          </div>
          {issues.length > 1 && (
            <small className="d-warning">다른 문제 {issues.length - 1}건 더 있음</small>
          )}
        </div>
      )}
      {(sensitive ? risks : risks.slice(0, 1)).map((risk, i) => (
        <p className="d-warning" key={i}>
          <b>주의</b> · {sensitive ? risk : excerpt(risk, 60)}
          {!sensitive && risks.length > 1 && ` 외 ${risks.length - 1}건`}
        </p>
      ))}
      {showSuggestion && (
        <p>
          <b>제안</b> · {sensitive ? propose : excerpt(propose, 52)}
        </p>
      )}
      {(blocked.length > 0 || continuing.length > 0) && (
        <p className="d-work-hint">
          {blocked.length > 0 && (
            <span>
              <b>대기</b> {blocked.length === 1 ? excerpt(blocked[0]!, 23) : blocked.length + "건"}
            </span>
          )}
          {continuing.length > 0 && (
            <span>
              <b>계속</b>{" "}
              {continuing.length === 1 ? excerpt(continuing[0]!, 23) : continuing.length + "건"}
            </span>
          )}
        </p>
      )}
      {(round > 1 || showVersion) && (
        <p className="d-round">
          {round > 1 && round + "차 질문"}
          {showVersion && (
            <>
              {round > 1 && " · "}지금 {current.seq}판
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
                    판 열기 ↗
                  </a>
                </>
              )}
            </>
          )}
        </p>
      )}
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
  onChanges,
}: {
  readonly view: RoomView;
  readonly merge: MergeRequest;
  readonly onChanges?: (() => void) | null;
}): React.JSX.Element {
  const stream = useStream();
  const { row, reviews, warnings, statuses, testStatus } = mergeSummary(view, merge);
  const overlaps = merge.overlaps ?? [];
  const first = overlaps.find((other) => other.lead === "ok") ?? overlaps[0];
  const overlap = (other: (typeof overlaps)[number]) => {
    const room = stream.rooms.find((item) => item.room.id === other.roomId);
    return (
      <p key={other.requestId} className="d-warning">
        {room ? (
          <button
            type="button"
            className="d-link"
            onClick={() => stream.openRoom(room.room.id, "changes")}
          >
            {excerpt(roomName(room), 24)}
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
  };
  return (
    <div className="d-reasons d-merge-evidence">
      {warnings.map((warning) => (
        <p className="d-warning" key={warning}>
          {warning}
        </p>
      ))}
      {first && (
        <div>
          {overlap(first)}
          {overlaps.length > 1 && (
            <span className="d-warning">외 {overlaps.length - 1}개 방과 겹침</span>
          )}
        </div>
      )}
      <ReadMore
        label="근거 보기"
        before={
          <>
            {statuses && <span className="d-merge-status">{statuses}</span>}
            {onChanges && (
              <button type="button" className="d-link" onClick={onChanges}>
                변경 보기
              </button>
            )}
          </>
        }
      >
        <div className="d-merge-detail">
          <p>
            <b>합칠 커밋</b> · <code>{merge.headCommit}</code>
          </p>
          {row && (
            <p>
              <b>작업</b> · {row.task.title}
            </p>
          )}
          <div>
            <b>작업자 설명</b>
            <ChatMarkdown text={merge.note} />
          </div>
          {reviews.map((review) => (
            <div key={review.kind}>
              <b>
                {review.label} · {review.status}
              </b>
              {review.findings && <ChatMarkdown text={review.findings} />}
            </div>
          ))}
          {row?.latestTest && (
            <div>
              <b>최근 시험 보고 · {testStatus}</b>
              {row.latestTest.summary && <ChatMarkdown text={row.latestTest.summary} />}
            </div>
          )}
          {merge.leadNote && (
            <div>
              <b>총괄 의견</b>
              <ChatMarkdown text={merge.leadNote} />
            </div>
          )}
          {overlaps.filter((other) => other !== first).map(overlap)}
        </div>
      </ReadMore>
    </div>
  );
}
