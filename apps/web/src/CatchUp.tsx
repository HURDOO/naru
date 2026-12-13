import { useState } from "react";
import type { RoomView } from "@naru/contracts/naru-agent/v1/room";
import { useStream } from "./stream-context";
import { useAgentApp } from "./agent-context";
import { bookmark, roomDelta } from "./catch-up";
import { clock, roomName } from "./stream-model";
import { excerpt } from "./reading-model";
import type { useConversationReading, useTalkWindow } from "./conversation-reading";
import "./catch-up.css";

type Conversation = ReturnType<typeof useConversationReading>;
type Reading = Omit<Conversation, "list" | "marker">;

/** Shortcuts are navigation only. Decisions always remain in the original request. */
export function CatchUp({
  view,
  reading,
  marker,
  question,
  gap,
}: {
  gap: boolean;
  marker: Conversation["marker"];
  view: RoomView;
  reading: Reading;
  question: (id: string) => void;
}) {
  const stream = useStream();
  const [expanded, setExpanded] = useState(false);
  const diff = roomDelta(view, reading.baseline, reading.visitAt);
  const { changes, asks } = diff;
  // A single message sits directly under this divider and needs no second copy.
  const report = diff.messages.length > 1 ? diff.report : undefined;
  const first = asks[0];
  const source = report && view.agents.find((a) => a.id === report.authorAgentSessionId)?.nameWord;
  return (
    <div ref={marker} tabIndex={-1} className="d-catch" role="group" aria-label="안 읽은 대화부터">
      <div className="d-catch-head">
        <b>
          여기부터 안 읽음 · {diff.messages.length}개{(gap || diff.partial) && " 이상"}
        </b>
        <button className="d-link" type="button" onClick={reading.jumpLatest}>
          최신으로 ↓
        </button>
      </div>
      {(report || changes.length > 0 || first) && (
        <div className="d-catch-lines">
          {report && !changes[0]?.problem && (
            <p>
              <span>{source ?? "보고"}</span>
              {excerpt(report.text, 86)}
            </p>
          )}
          {changes.slice(0, expanded ? undefined : 2).map((item) => {
            const row = item.row;
            const line = (
              <>
                <span>{item.action}</span>
                {excerpt(row.task.title, 34)}
                {item.outcome && <em> · {item.outcome}</em>}
              </>
            );
            return (
              <div
                className="d-catch-change"
                key={row.task.id}
                data-issue={item.problem || undefined}
              >
                {row.workProjectId ? (
                  <button
                    type="button"
                    onClick={() =>
                      stream.openBranches(row.task.projectId, row.workProjectId ?? undefined)
                    }
                  >
                    {line}
                    <span aria-hidden="true"> ›</span>
                  </button>
                ) : (
                  <p>{line}</p>
                )}
                {(item.issue || item.summary) && (
                  <small>{excerpt(item.issue || item.summary || "", 58)}</small>
                )}
              </div>
            );
          })}
          {changes.length > 2 && (
            <button
              className="d-link"
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "접기" : "나머지 변화 " + (changes.length - 2) + "건"}
            </button>
          )}
          {first && (
            <button type="button" className="d-catch-request" onClick={() => question(first.id)}>
              <span>
                {first.payload.urgentReason ? "긴급" : "내 차례"} {asks.length}건
              </span>
              {excerpt(first.payload.urgentReason || first.payload.reason, 42)} ›
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function HistoryGap({
  page,
  marker,
}: {
  page: ReturnType<typeof useTalkWindow>;
  marker: Conversation["marker"] | null;
}) {
  return (
    <div className="d-talk-gap" role="status" tabIndex={-1} ref={marker}>
      <span>{page.failed ? "앞선 대화를 읽지 못했어요." : "이 사이에 더 있어요."}</span>
      <button type="button" disabled={page.waiting} className="d-link" onClick={page.load}>
        {page.waiting ? "불러오는 중…" : page.failed ? "다시 시도" : "이어서 보기"}
      </button>
    </div>
  );
}

export function ScrollLinks({ reading }: { reading: Reading }) {
  if (reading.following && !reading.missingStart) return null;
  return (
    <div className="d-read-links">
      {(reading.first || reading.missingStart) && (
        <button className="d-link" type="button" onClick={reading.jumpFirst}>
          안 읽은 시작점
        </button>
      )}
      <button className="d-link" type="button" onClick={reading.jumpLatest}>
        최신으로 ↓
      </button>
    </div>
  );
}

export function ReturnRooms() {
  const app = useAgentApp();
  const stream = useStream();
  const [all, setAll] = useState(false);
  const rows = stream.rooms
    .map((view) => ({ view, diff: roomDelta(view, stream.history.read(view.room.id), app.now) }))
    .filter(({ diff }) => diff.messages.length || diff.changes.length)
    .sort(
      (a, b) =>
        Number(!!b.diff.asks[0]?.payload.urgentReason) -
          Number(!!a.diff.asks[0]?.payload.urgentReason) ||
        Number(!!b.diff.changes[0]?.problem) - Number(!!a.diff.changes[0]?.problem) ||
        b.diff.at.localeCompare(a.diff.at),
    );
  if (!rows.length) return null;
  return (
    <div className="d-recap-list" aria-label="방별 새 소식">
      {rows.slice(0, all ? undefined : 3).map(({ view, diff }) => {
        const { messages, changes, asks, result, headline } = diff;
        const first = changes[0];
        const detail = first?.issue || first?.summary;
        const extra = changes.length > 1 ? " 외 " + (changes.length - 1) + "건" : "";
        const room = roomName(view);
        return (
          <div className="d-recap-item" key={view.room.id}>
            <button
              type="button"
              className="d-recap"
              data-problem={first?.problem || undefined}
              onClick={() => stream.openRoom(view.room.id, messages.length ? undefined : "now")}
            >
              <span className="d-recap-top">
                <b>{excerpt(room, 32)}</b>
                {!!messages.length && <strong>안 읽음 {diff.count}</strong>}
                {!!asks.length && <em>내 차례 {asks.length}</em>}
                <time dateTime={diff.at}>{clock(diff.at)}</time>
              </span>
              <span>
                {headline || "작업자들이 주고받은 대화가 있어요."}
                {headline === result && extra}
              </span>
              {first && (result !== headline || detail) && (
                <small>{detail ? excerpt(detail, 58) : result + extra}</small>
              )}
            </button>
            <button
              className="d-recap-read"
              type="button"
              aria-label={room + " 소식 읽음"}
              title="이 방의 새 소식을 여기까지 읽음으로 표시"
              onClick={() => stream.history.save(view.room.id, bookmark(view.talk, view))}
            >
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <path d="M2 8l4 4 8-9" />
              </svg>
              읽음
            </button>
          </div>
        );
      })}
      {rows.length > 3 && (
        <button type="button" className="d-link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "방 접기" : "다른 방 " + (rows.length - 3) + "개 더 보기"}
        </button>
      )}
    </div>
  );
}
