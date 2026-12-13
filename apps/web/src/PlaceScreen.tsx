import { Fragment, type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectPlaceView, Talk } from "@naru/contracts/naru-agent/v1/room";
import { HistoryGap, ScrollLinks } from "./CatchUp";
import { useConversationReading, useTalkWindow } from "./conversation-reading";
import { useAgentApp } from "./agent-context";
import { autosize, submitOnEnter } from "./agent-dom";
import { ChatMarkdown } from "./agent-ui";
import { ShortText } from "./Reading";
import { roomNow, turnTitle } from "./room-now";
import { excerpt } from "./reading-model";
import { useDraft } from "./draft-storage";
import { useStream } from "./stream-context";
import { clock, placementKey, projectTile, talkPlacement } from "./stream-model";
import { EyeIcon } from "./RoomScreen";
import { Face, SendButton } from "./StreamCards";

const PLACE_POLL_MS = 4_000;

/**
 * A project's place (시안 D 3번): the person asks its orchestrator about now, sees the rooms and
 * documents of the project, and when and why the orchestrator stepped into a room.
 */
export function PlaceScreen({ projectId }: { readonly projectId: string }): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [place, setPlace] = useState<ProjectPlaceView | null>(null);
  const [reads, setReads] = useState(0);
  const [phoneTab, setPhoneTab] = useState<"talk" | "side">("talk");
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () =>
      void app.api.projectPlace(projectId).then(
        (view) => live && setPlace(view),
        () => undefined,
      );
    read();
    const timer = window.setInterval(read, PLACE_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [app.api, projectId, reads]);
  const tile = projectTile(projectId, app.projects);
  const projectName = app.projectName(projectId);
  const lead = place?.lead ?? null;
  const leadName = lead?.nameWord ?? "총괄";
  const refresh = () => setReads((count) => count + 1);
  return (
    <div className="d-place-layout">
      <main className="d-main d-place" aria-label={`${projectName} 자리`}>
        <header className="d-room-head">
          {stream.phone && (
            <button
              className="d-icon d-touch"
              type="button"
              aria-label="줄기로"
              onClick={() => stream.openStream()}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                aria-hidden="true"
              >
                <path d="M15 6l-6 6 6 6" />
              </svg>
            </button>
          )}
          <span className="d-tile d-tile-sm" style={{ background: tile.color }} aria-hidden="true">
            {tile.glyph}
          </span>
          <h1>{projectName}</h1>
          {!stream.phone && (
            <span className="d-watchers d-place-about">
              <EyeIcon />
              총괄 {leadName} · 방 사이의 충돌과 막힌 일을 조율해요.
            </span>
          )}
          <span className="d-gap" />
          <button type="button" className="d-chip" onClick={() => stream.openBranches(projectId)}>
            워크트리
          </button>
          <div className="d-menu-wrap">
            <button
              className="d-icon d-touch"
              type="button"
              aria-label="더 보기"
              aria-expanded={menu}
              onClick={() => setMenu((open) => !open)}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
            </button>
            {menu && (
              <div className="d-menu" role="menu">
                <button
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setMenu(false);
                    stream.guard(() => {
                      void app
                        .act(`${projectName}의 에이전트를 모두 멈췄어요`, () =>
                          app.api.stopProject(projectId),
                        )
                        .then(() => {
                          refresh();
                          stream.refreshRooms();
                        });
                    });
                  }}
                >
                  이 프로젝트 모두 멈추기
                </button>
              </div>
            )}
          </div>
        </header>
        {place !== null && <Guidance place={place} refresh={refresh} />}
        {stream.phone && (
          <div className="d-doc-pick d-place-tabs" role="tablist">
            <button
              className="d-to"
              type="button"
              role="tab"
              aria-selected={phoneTab === "talk"}
              aria-pressed={phoneTab === "talk"}
              onClick={() => setPhoneTab("talk")}
            >
              총괄과 대화
            </button>
            <button
              className="d-to"
              type="button"
              role="tab"
              aria-selected={phoneTab === "side"}
              aria-pressed={phoneTab === "side"}
              onClick={() => setPhoneTab("side")}
            >
              일과 기록
            </button>
          </div>
        )}
        {(!stream.phone || phoneTab === "talk") && (
          <>
            <PlaceTalk place={place} projectId={projectId} leadName={leadName} />
            <PlaceComposer projectId={projectId} leadName={leadName} onSent={refresh} />
          </>
        )}
        {stream.phone && phoneTab === "side" && place !== null && <PlaceSide place={place} />}
      </main>
      {!stream.phone && place !== null && <PlaceSide place={place} />}
    </div>
  );
}

function Guidance({
  place,
  refresh,
}: {
  readonly place: ProjectPlaceView;
  readonly refresh: () => void;
}): React.JSX.Element {
  const stream = useStream();
  const app = useAgentApp();
  const current = place.guidance;
  const revision = current?.revision ?? 0;
  const [edit, setEdit] = useState<{ revision: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = edit !== null && edit.revision !== revision;
  const start = () => setEdit({ revision, text: current?.text ?? "" });
  const save = (text: string | null) => {
    if (edit === null || changed || busy) return;
    stream.guard(() => {
      setBusy(true);
      void app
        .act(text === null ? "프로젝트 기준을 철회했어요" : "프로젝트 기준을 저장했어요", () =>
          app.api.setProjectGuidance(place.projectId, text, edit.revision),
        )
        .then((done) => {
          if (done) setEdit(null);
          refresh();
          stream.refreshRooms();
        })
        .finally(() => setBusy(false));
    });
  };
  return (
    <section className="d-guide" aria-label="프로젝트 기준">
      <div>
        <b>프로젝트 기준</b>
        {current?.text && <small>{current.revision}판</small>}
        {!edit && (
          <button type="button" className="d-link" onClick={start}>
            {current?.text ? "수정" : "기준 정하기"}
          </button>
        )}
      </div>
      {edit === null ? (
        current?.text ? (
          <ShortText text={current.text} key={current.revision} label="기준 전체 보기" />
        ) : (
          <p>작업마다 지킬 기준을 정할 수 있어요.</p>
        )
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (edit.text.trim()) save(edit.text.trim());
          }}
        >
          <label htmlFor="project-guidance">
            이 프로젝트의 작업자와 검토자에게 다음 차례부터 전달해요. 승인 권한은 생기지 않아요.
          </label>
          <textarea
            id="project-guidance"
            rows={3}
            maxLength={1200}
            value={edit.text}
            onChange={(e) => setEdit({ ...edit, text: e.target.value })}
            placeholder="예를 들어 설치 예시는 항상 pnpm으로 작성해 줘."
          />
          {changed && (
            <p role="alert">
              다른 화면에서 기준이 바뀌었어요.{" "}
              <button type="button" className="d-link" onClick={start}>
                최신 내용 불러오기
              </button>
            </p>
          )}
          <div className="d-acts">
            <button
              type="submit"
              className="d-chip"
              data-variant="primary"
              disabled={busy || changed || !edit.text.trim() || edit.text.trim() === current?.text}
            >
              저장
            </button>
            <button className="d-chip" type="button" disabled={busy} onClick={() => setEdit(null)}>
              취소
            </button>
            {current?.text && (
              <button
                className="d-link"
                type="button"
                disabled={busy || changed}
                onClick={() => save(null)}
              >
                기준 철회
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

function PlaceTalk({
  place,
  projectId,
  leadName,
}: {
  readonly place: ProjectPlaceView | null;
  readonly projectId: string;
  readonly leadName: string;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  // The person's words stand where the orchestrator took them in; until then at the end (AP-D095).
  const id = "place:" + projectId;
  const page = useTalkWindow(
    id,
    place?.talk ?? [],
    (place?.talk.length ?? 0) >= 100,
    place !== null,
  );
  const placed = useMemo(() => {
    const gone = (id: string) => app.agentById(id)?.retiredAt != null;
    return page.talk
      .map((each) => ({ each, placement: talkPlacement(each, gone) }))
      .sort((left, right) =>
        placementKey(left.placement, left.each.createdAt).localeCompare(
          placementKey(right.placement, right.each.createdAt),
        ),
      );
  }, [app, page.talk]);
  const talk = useMemo(() => placed.map((line) => line.each), [placed]);
  const waiting = useMemo(
    () =>
      new Map(
        placed
          .filter((line) => line.placement.waiting)
          .map((line) => [line.each.id, line.placement.waitingFor] as const),
      ),
    [placed],
  );
  const { list, marker, ...reading } = useConversationReading(id, page, place !== null, app.now);
  const words = useMemo(() => new Map(talk.map((each) => [each.id, each])), [talk]);
  const open = (from: Talk) =>
    stream.guard(() => {
      let opened: string | null = null;
      void app
        .act("새 일을 열었어요", async () => {
          opened = (await app.api.openRoom(projectId, from.text, from.id)).room.id;
        })
        .then((done) => {
          stream.refreshRooms();
          if (done && opened !== null) stream.openRoom(opened);
        });
    });
  const lead = place?.lead ?? null;
  const working = lead !== null && app.working.has(lead.id);
  return (
    <>
      <div
        ref={list}
        tabIndex={0}
        aria-label="프로젝트 대화"
        className="d-talk-scroll"
        onScroll={reading.onScroll}
      >
        <div className="d-talk d-talk-narrow">
          {talk.length === 0 && (
            <p className="d-empty-line">
              {leadName}에게 지금 도는 일, 순서, 겹침, 합치기를 물어보세요. 새 기능이나 계획은 새
              일로 열어 작업자와 바로 이야기해요.
            </p>
          )}
          {page.initial && (
            <p role="status" className="d-pill">
              읽던 위치를 찾는 중…
            </p>
          )}
          {talk.map((each) => {
            const gap =
              page.gap && each.id === place?.talk[0]?.id ? (
                <HistoryGap page={page} marker={reading.missingStart ? marker : null} />
              ) : null;
            if (each.authorAgentSessionId === null) {
              const waitingFor = waiting.get(each.id);
              if (waitingFor !== undefined) {
                const busy = waitingFor.some((id) => app.agentById(id)?.status === "active");
                return (
                  <Fragment key={each.id}>
                    {gap}
                    <div className="d-mine" data-waiting="true">
                      <div className="d-wait-stack">
                        <div className="d-bub">{each.text}</div>
                        <span className="d-wait">
                          {busy
                            ? `${leadName}에게는 하던 일을 마치면 전해져요`
                            : `${leadName}에게 전하는 중이에요`}{" "}
                          · {clock(each.createdAt)}
                        </span>
                      </div>
                    </div>
                  </Fragment>
                );
              }
              return (
                <Fragment key={each.id}>
                  {gap}
                  <div className="d-mine">
                    <span className="d-time">{clock(each.createdAt)}</span>
                    <div className="d-bub">{each.text}</div>
                  </div>
                </Fragment>
              );
            }
            const author = app.agentById(each.authorAgentSessionId);
            const from = each.opensFrom === null ? undefined : words.get(each.opensFrom);
            return (
              <Fragment key={each.id}>
                {gap}
                {each.id === reading.first && (
                  <div className="d-catch d-catch-head" ref={marker} tabIndex={-1}>
                    <b>
                      여기부터 안 읽음 · {reading.unread.length}개{page.gap && " 이상"}
                    </b>
                    <button type="button" className="d-link" onClick={reading.jumpLatest}>
                      최신으로 ↓
                    </button>
                  </div>
                )}
                <div className="d-them" data-read-talk={each.id}>
                  {author !== undefined ? (
                    <Face agent={author} />
                  ) : (
                    <span className="d-face">총</span>
                  )}
                  <div className="d-stack">
                    <p className="d-name">
                      <b>{author?.nameWord ?? leadName}</b> · {app.projectName(projectId)} 총괄 ·{" "}
                      {clock(each.createdAt)}
                    </p>
                    <div className="d-bub">
                      <ChatMarkdown text={each.text} />
                    </div>
                    {from !== undefined && (
                      <div className="d-acts">
                        <button
                          className="d-chip"
                          data-variant="primary"
                          type="button"
                          onClick={() => open(from)}
                        >
                          새 일로 열기
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </Fragment>
            );
          })}
          {working && (
            <div className="d-tool d-tool-live">
              <span className="d-pulse" />
              <b>{leadName}</b>
              생각하는 중
            </div>
          )}
        </div>
      </div>
      <ScrollLinks reading={reading} />
    </>
  );
}

function PlaceComposer({
  projectId,
  leadName,
  onSent,
}: {
  readonly projectId: string;
  readonly leadName: string;
  readonly onSent: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [text, setText] = useDraft(`place:${projectId}`);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const send = (event: FormEvent) => {
    event.preventDefault();
    const words = text.trim();
    if (words === "" || busy) return;
    stream.guard(() => {
      setBusy(true);
      void app
        .act(`${leadName}에게 물었어요`, () => app.api.sayInPlace(projectId, words))
        .then((done) => {
          setBusy(false);
          if (done) {
            setText("");
            autosize(area.current);
          }
          onSent();
        });
    });
  };
  return (
    <form className="d-composer d-composer-narrow" onSubmit={send}>
      <div className="d-say-box">
        <label className="d-sr" htmlFor={`place-${projectId}`}>
          {leadName}에게 말하기
        </label>
        <textarea
          id={`place-${projectId}`}
          ref={area}
          rows={stream.phone ? 1 : 2}
          placeholder={`${leadName}에게 묻기 · 지금 도는 일, 순서, 겹침`}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            autosize(area.current);
          }}
          onKeyDown={submitOnEnter}
        />
        <SendButton busy={busy} />
      </div>
      <p className="d-hint">
        새 기능이나 계획은{" "}
        <button className="d-link" type="button" onClick={() => stream.openStream(projectId)}>
          새 일
        </button>
        로 열어 작업자와 바로 이야기해요
      </p>
    </form>
  );
}

function PlaceSide({ place }: { readonly place: ProjectPlaceView }): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [showDone, setShowDone] = useState(false);
  const open = place.rooms.filter((room) => room.completedAt === null);
  const done = place.rooms.filter((room) => room.completedAt !== null);
  const roomOf = (id: string) => stream.rooms.find((view) => view.room.id === id);
  const state = (
    id: string,
    stoppedAt: string | null,
  ): { readonly label: string; readonly kind: string } => {
    const turn = stream.turns.get(id);
    if (turn?.turn.kind === "report") return { label: "새 소식", kind: "done" };
    if (turn != null) return { label: "내 차례", kind: "mine" };
    if (stoppedAt !== null) return { label: "멈춤", kind: "stop" };
    const view = roomOf(id);
    if (
      view?.agents.some(
        (agent) => agent.role !== "project-orchestrator" && app.working.has(agent.id),
      )
    ) {
      return { label: "돌고 있음", kind: "run" };
    }
    return { label: "쉬는 중", kind: "rest" };
  };
  const roomTitle = (id: string) => place.rooms.find((room) => room.id === id)?.title ?? "방";
  return (
    <aside className="d-side" aria-label={`${app.projectName(place.projectId)}의 일과 총괄 기록`}>
      <div className="d-sec">일</div>
      {open.length === 0 && <p className="d-faint d-side-empty">열린 방이 없어요.</p>}
      {open.map((room) => {
        const view = roomOf(room.id);
        const worker =
          view?.members[0] === undefined
            ? undefined
            : app.agentById(view.members[0].agentSessionId);
        const now = state(room.id, room.stoppedAt);
        const brief = view && roomNow(view, app.working);
        const row = brief?.featured[0];
        const first = brief?.actions[0];
        return (
          <button
            key={room.id}
            className="d-job"
            type="button"
            onClick={() => stream.openRoom(room.id, "now")}
          >
            {worker !== undefined ? (
              <Face agent={worker} small />
            ) : (
              <span className="d-face" data-size="xs" />
            )}
            <span className="d-job-text">
              <span className="d-jn">{room.title}</span>
              <span className="d-jw">
                {view && first
                  ? turnTitle(first)
                  : row
                    ? row.state + " · " + excerpt(row.row.task.title, 40)
                    : brief?.report
                      ? excerpt(brief.report.text, 40)
                      : (worker?.nameWord ?? "")}
                {room.projectId !== place.projectId
                  ? ` · ${app.projectName(room.projectId)}의 방`
                  : ""}
              </span>
            </span>
            <span className="d-st" data-kind={now.kind}>
              {now.label}
            </span>
          </button>
        );
      })}
      {done.length > 0 && (
        <button
          className="d-faint-link"
          type="button"
          aria-expanded={showDone}
          onClick={() => setShowDone((value) => !value)}
        >
          끝난 일 {done.length}개 {showDone ? "⌃" : "›"}
        </button>
      )}
      {showDone &&
        done.map((room) => (
          <button
            key={room.id}
            className="d-job"
            data-done="true"
            type="button"
            onClick={() => stream.openRoom(room.id, "now")}
          >
            <span className="d-job-text">
              <span className="d-jn">{room.title}</span>
              <span className="d-jw">끝남 · {clock(room.completedAt!)}</span>
            </span>
          </button>
        ))}
      <div className="d-sec">문서</div>
      {place.documents.length === 0 && (
        <p className="d-faint d-side-empty">방에서 공유한 문서가 여기에 모여요.</p>
      )}
      {place.documents.map((document) => {
        const by =
          document.byAgentSessionId === null ? undefined : app.agentById(document.byAgentSessionId);
        return (
          <button
            key={document.id}
            className="d-job"
            type="button"
            onClick={() => stream.openRoom(document.roomId, "doc", document.id)}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M7 3h7l5 5v13H7z" />
              <path d="M14 3v5h5" />
            </svg>
            <span className="d-job-text">
              <span className="d-jn">{document.title}</span>
              <span className="d-jw">
                {by?.nameWord ?? "작업자"} · {roomTitle(document.roomId)} 방에서 씀
              </span>
            </span>
            <span className="d-st" data-kind="done">
              {clock(document.updatedAt)}
            </span>
          </button>
        );
      })}
      <div className="d-sec">총괄이 끼어든 기록</div>
      {place.interventions.length === 0 && (
        <p className="d-faint d-side-empty">아직 끼어든 적이 없어요.</p>
      )}
      {place.interventions.map((talk) => (
        <button
          key={talk.id}
          className="d-log"
          type="button"
          onClick={() => talk.roomId !== null && stream.openRoom(talk.roomId)}
        >
          <span className="d-lh">
            {clock(talk.createdAt)} · <b>{talk.roomId === null ? "" : roomTitle(talk.roomId)}</b> →{" "}
            {talk.to
              .map((who) =>
                who === "person"
                  ? "나"
                  : who === "all"
                    ? "모두"
                    : (app.agentById(who)?.nameWord ?? "작업자"),
              )
              .join(", ")}
          </span>
          <span className="d-lt">{talk.roomId ? excerpt(talk.text) : talk.text}</span>
        </button>
      ))}
    </aside>
  );
}
