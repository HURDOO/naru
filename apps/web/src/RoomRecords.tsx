import { useEffect, useState } from "react";
import type { RoomChangesView, RoomView } from "@naru/contracts/naru-agent/v1/room";
import { useAgentApp } from "./agent-context";
import { useStream } from "./stream-context";
import { ChatMarkdown } from "./agent-ui";
import { SafeMarkdown } from "./document-markdown";
import { ReadMore, ShortText } from "./Reading";
import { excerpt, mergeSubject, testResult, attachedDocument } from "./reading-model";
import { clock, type Turn } from "./stream-model";

export function RoomDocuments({
  view,
  chosen,
  setChosen,
  onTurn,
}: {
  readonly view: RoomView;
  readonly chosen: string | null;
  readonly setChosen: (id: string) => void;
  readonly onTurn: (turn: Turn) => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const document = view.documents.find((d) => d.id === chosen) ?? view.documents[0];
  const documentId = document?.id;
  const key = document && document.id + ":" + document.updatedAt;
  const [text, setText] = useState<{ key: string; text: string; failed: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!documentId || !key) return;
    let live = true;
    void app.api.roomDocument(view.room.id, documentId).then(
      (result) => {
        if (live) setText({ key, text: result.text, failed: false });
      },
      () => {
        if (live) setText({ key, text: "문서를 읽지 못했어요.", failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [app.api, documentId, key, view.room.id, retry]);
  if (!document) return <p className="d-work-empty">이 방에서 공유한 문서가 없어요.</p>;
  // A room-wide choice may have nothing to do with this document. Link only explicit attachments.
  const attached = view.handoffs.filter(
    (h) =>
      h.status === "open" &&
      h.payload.attachments?.some(
        (a) =>
          (a.kind === "doc" || a.kind === "file") &&
          a.path === document.path &&
          attachedDocument(view, h, a.path)?.id === document.id,
      ),
  );
  return (
    <div className="d-doc">
      <div className="d-doc-heading">
        {view.documents.length > 1 ? (
          <select
            aria-label="문서 선택"
            value={document.id}
            onChange={(e) => setChosen(e.target.value)}
          >
            {view.documents.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        ) : (
          <b>{document.title}</b>
        )}
        <time dateTime={document.updatedAt}>{clock(document.updatedAt)}</time>
      </div>
      {attached.map((h) => (
        <button
          type="button"
          className="d-brief-ask"
          key={h.id}
          onClick={() => onTurn({ kind: "request", handoff: h, at: h.createdAt })}
        >
          <b>{h.payload.urgentReason ? "긴급" : "질문"}</b>
          <span>{excerpt(h.payload.reason, 52)}</span>
          <span aria-hidden="true">›</span>
        </button>
      ))}
      {text === null || text.key !== key ? (
        <p className="d-faint">읽는 중…</p>
      ) : text.failed ? (
        <p role="alert">
          {text.text}{" "}
          <button
            className="d-link"
            type="button"
            onClick={() => {
              setText(null);
              setRetry((r) => r + 1);
            }}
          >
            다시 읽기
          </button>
        </p>
      ) : (
        <DocumentText key={key} text={text.text} path={document.path} />
      )}
    </div>
  );
}

function DocumentText({
  text,
  path,
}: {
  readonly text: string;
  readonly path: string;
}): React.JSX.Element {
  if (text.trim() === "") return <p className="d-faint">빈 문서예요.</p>;
  const full = (
    <div className="d-doc-body">
      <SafeMarkdown markdown={text} />
      <p className="d-doc-path">{path}</p>
    </div>
  );
  if (text.length <= 180 && text.split("\n").length <= 7) return full;
  return (
    <div className="d-doc-summary">
      <p>{excerpt(text, 120)}</p>
      <ReadMore label="문서 전체 보기">{full}</ReadMore>
    </div>
  );
}

export function RoomChanges({
  view,
  changes,
  first,
}: {
  readonly view: RoomView;
  readonly changes: RoomChangesView | null;
  readonly first: string | null;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [open, setOpen] = useState<{
    readonly taskId: string;
    readonly workProjectId: string;
    readonly path: string;
  } | null>(null);
  const [diff, setDiff] = useState<{ readonly key: string; readonly text: string } | null>(null);
  const key = open === null ? null : `${open.workProjectId}:${open.path}`;
  useEffect(() => {
    if (open === null || key === null) return;
    let live = true;
    void app.api.roomDiff(view.room.id, open.taskId, open.path, open.workProjectId).then(
      (result) => live && setDiff({ key, text: result.diff }),
      (error: unknown) =>
        live &&
        setDiff({ key, text: error instanceof Error ? error.message : "diff를 읽지 못했어요" }),
    );
    return () => {
      live = false;
    };
  }, [app.api, key, open, view.room.id]);
  if (changes === null) return <p className="d-work-empty">변경을 읽는 중…</p>;
  if (changes.places.length === 0) {
    return <p className="d-work-empty">아직 비교할 작업 자리가 없어요.</p>;
  }
  return (
    <div className="d-changes">
      {changes.places
        .toSorted((a, b) => Number(b.workProjectId === first) - Number(a.workProjectId === first))
        .map((place) => {
          const row = view.tasks.find((item) => item.task.id === place.taskId);
          const request = view.mergeRequests.find(
            (m) =>
              m.status === "open" &&
              m.taskId === place.taskId &&
              (m.workProjectId ?? row?.workProjectId) === place.workProjectId,
          );
          const test = row?.workProjectId === place.workProjectId ? row.latestTest : undefined;
          const title = request
            ? mergeSubject(view, request)
            : excerpt(row?.task.title ?? place.name, 60);
          const failed = test && test.exitCode !== null && test.exitCode !== 0;
          const detail =
            (!!request && request.note.trim() !== title) ||
            (!!row && row.task.title !== title) ||
            !!test?.summary;
          return (
            <section key={place.workProjectId} className="d-change-box">
              <h3 className="d-change-title">
                <b>{title}</b>
                <button
                  className="d-link"
                  type="button"
                  onClick={() => stream.openBranches(row?.task.projectId, place.workProjectId)}
                >
                  워크트리 지도 ›
                </button>
              </h3>
              {test && (
                <p className={failed ? "d-warning" : "d-faint"}>
                  최근 시험 · {testResult(test)}
                  {test.summary ? " · " + excerpt(test.summary, 42) : ""}
                </p>
              )}
              {place.error !== null && (
                <div className="d-warning" role="alert">
                  <b>변경을 확인할 수 없어요.</b>{" "}
                  <ShortText text={place.error} limit={48} label="오류 전체 보기" />
                </div>
              )}
              {!place.error && !place.files.length && (
                <p className="d-faint">바뀐 파일이 없어요.</p>
              )}
              {place.files.length > 0 && (
                <ReadMore label={`바뀐 파일 ${place.files.length}개 보기`}>
                  <p className="d-change-title">
                    {place.name}
                    {place.branch !== null && <span className="d-mono"> · {place.branch}</span>}
                    {place.base !== null && <span className="d-mono"> → {place.base}</span>}
                  </p>
                  <ul className="d-files">
                    {place.files.map((file) => {
                      const isOpen =
                        open?.workProjectId === place.workProjectId && open.path === file.path;
                      return (
                        <li key={file.path}>
                          <button
                            className="d-file"
                            type="button"
                            aria-expanded={isOpen}
                            onClick={() => {
                              setDiff(null);
                              setOpen(
                                isOpen
                                  ? null
                                  : {
                                      taskId: place.taskId,
                                      workProjectId: place.workProjectId,
                                      path: file.path,
                                    },
                              );
                            }}
                          >
                            <span className="d-mono">{file.path}</span>
                            {file.added !== null && <span className="d-plus">+{file.added}</span>}
                            {file.removed !== null && file.removed > 0 && (
                              <span className="d-minus">−{file.removed}</span>
                            )}
                            {file.added === null && <span className="d-faint">줄 수 없음</span>}
                          </button>
                          {isOpen && (
                            <pre className="d-diff">
                              {diff?.key === key
                                ? diff.text.split("\n").map((line, index) => (
                                    <span
                                      key={index}
                                      data-line={
                                        line.startsWith("+")
                                          ? "add"
                                          : line.startsWith("-")
                                            ? "del"
                                            : line.startsWith("@@")
                                              ? "hunk"
                                              : undefined
                                      }
                                    >
                                      {line}
                                      {"\n"}
                                    </span>
                                  ))
                                : "읽는 중…"}
                            </pre>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </ReadMore>
              )}
              {detail && (
                <ReadMore label="작업 설명 보기">
                  {row && row.task.title !== title && <p>{row.task.title}</p>}
                  {request && request.note.trim() !== title && <ChatMarkdown text={request.note} />}
                  {test?.summary && (
                    <div>
                      <b>시험 보고 · {testResult(test)}</b>
                      <ChatMarkdown text={test.summary} />
                    </div>
                  )}
                </ReadMore>
              )}
            </section>
          );
        })}
    </div>
  );
}
