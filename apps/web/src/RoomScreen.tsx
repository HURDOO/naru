import { type FormEvent, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { Pane } from "@naru/contracts";
import type { AgentSession, Handoff, SharedProcess } from "@naru/contracts/naru-agent/v1";
import type { RoomChangesView, RoomView, Talk } from "@naru/contracts/naru-agent/v1/room";
import { useAgentApp } from "./agent-context";
import { autosize, submitOnEnter, useMedia } from "./agent-dom";
import { ChatMarkdown } from "./agent-ui";
import { DraftStrip } from "./DraftStrip";
import { SafeMarkdown } from "./document-markdown";
import { useDraft } from "./draft-storage";
import { seenDraftFor, useHandoffDrafts } from "./handoff-drafts";
import { EndJob } from "./NextEnd";
import { useNextScreen } from "./next-context";
import { foldText, liveActivity, oneLine } from "./next-model";
import { PreviewFrame } from "./PreviewFrame";
import { MovedNotice, RequestDetails } from "./RequestDetails";
import { useStream, type WorkTab } from "./stream-context";
import {
  defaultRecipient,
  handTag,
  memberLabel,
  noteText,
  projectTile,
  roomName,
  placementKey,
  stageSteps,
  talkHeader,
  talkPlacement,
  clock,
  workRows,
} from "./stream-model";
import { DecisionContext, DecisionGuard, MergeEvidence } from "./ReturnSummary";
import { decisionKey, mergePaused } from "./return-model";
import { Face, SendButton, StreamColumn } from "./StreamCards";
import { PREVIEW_STATE_LABELS, shortCommit } from "./work-previews";

const TerminalPane = lazy(async () => {
  const module = await import("./TerminalPane");
  return { default: module.TerminalPane };
});

const ROOM_POLL_MS = 3_000;
const WORK_TAB_LABELS: Readonly<Record<WorkTab, string>> = {
  doc: "문서",
  terminal: "터미널",
  preview: "미리보기",
  changes: "변경",
};
const WIDE = "(min-width: 1280px)";
const WORK_BESIDE = "(min-width: 1100px)";

/**
 * One room (시안 D 2·4·7번): the person and its workers talking like a channel, its stage, and its
 * work place beside it. The stream stays on the left, folded or not.
 */
export function RoomScreen({
  roomId,
  tab,
}: {
  readonly roomId: string;
  readonly tab: WorkTab | null;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const wide = useMedia(WIDE);
  const beside = useMedia(WORK_BESIDE);
  const listed = stream.rooms.find((each) => each.room.id === roomId) ?? null;
  const [full, setFull] = useState<RoomView | null>(null);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    const read = () =>
      void app.api.room(roomId).then(
        (view) => live && setFull(view),
        () => undefined,
      );
    read();
    const timer = window.setInterval(read, ROOM_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [app.api, roomId, reads, listed?.talk.length]);
  const view = full ?? listed;
  const [streamFolded, setStreamFolded] = useState(false);
  // The tab that matters first: a terminal asked for, the plan while planning, else the work.
  const [chosenTab, setWorkTab] = useState<WorkTab | null>(tab);
  const workTab: WorkTab =
    chosenTab ??
    (view?.handoffs.some(
      (handoff) => handoff.status === "open" && handoff.kind === "terminal-control",
    )
      ? "terminal"
      : view?.stage === "doc" || (view?.stage !== "build" && (view?.documents.length ?? 0) > 0)
        ? "doc"
        : view?.stage === "build"
          ? "changes"
          : "doc");
  const [workOpen, setWorkOpen] = useState(tab !== null);
  const [menu, setMenu] = useState(false);
  const [ending, setEnding] = useState(false);
  const refresh = () => {
    setReads((count) => count + 1);
    stream.refreshRooms();
  };

  if (view === null) {
    return (
      <main className="d-main">
        <p className="d-empty" role="status">
          방을 불러오는 중…
        </p>
      </main>
    );
  }
  const tile = projectTile(view.room.projectId, app.projects);
  const name = roomName(view);
  const workers = view.members
    .map((member) => view.agents.find((agent) => agent.id === member.agentSessionId))
    .filter((agent): agent is AgentSession => agent !== undefined && agent.role !== "reviewer");
  const job = app.jobs.find((each) => each.goal.id === view.room.id);
  const openHandoffs = view.handoffs.filter((handoff) => handoff.status === "open");
  const showStream = !stream.phone && wide && !streamFolded;
  const workVisible = !stream.phone && beside;
  const openWork = (next: WorkTab) => {
    setWorkTab(next);
    setWorkOpen(true);
  };
  const otherTurn = stream.phone ? otherRoomTurn(stream, roomId) : null;

  return (
    <div className="d-room-layout" data-stream={showStream ? "open" : undefined}>
      {showStream && (
        <aside className="d-streamcol">
          <StreamColumn mode="column" onFold={() => setStreamFolded(true)} />
        </aside>
      )}
      <main className="d-main d-room" aria-label={`방 · ${name}`}>
        <header className="d-room-head">
          {stream.phone ? (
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
          ) : (
            !showStream && (
              <button
                className="d-icon"
                type="button"
                aria-label="줄기 칸 펼치기"
                onClick={() => (wide ? setStreamFolded(false) : stream.openStream())}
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
                  <path d="M13 17l5-5-5-5M6 17l5-5-5-5" />
                </svg>
              </button>
            )
          )}
          <span className="d-mt d-mt-lg" style={{ background: tile.color }} aria-hidden="true">
            {tile.glyph}
          </span>
          <div className="d-room-title">
            <h1>{name}</h1>
            {stream.phone && (
              <div className="d-room-sub">
                {app.projectName(view.room.projectId)}
                {workers.map((agent) => (
                  <Face key={agent.id} agent={agent} small />
                ))}
                <Watchers count={view.watcherAgentSessionIds.length} />
              </div>
            )}
          </div>
          {!stream.phone && (
            <>
              <span className="d-people">
                {workers.map((agent) => (
                  <span
                    key={agent.id}
                    className="d-person"
                    title={memberLabel(agent, view.room.projectId, (id) => app.projectName(id))}
                  >
                    <Face agent={agent} small />
                    <span className="d-person-name">
                      {memberLabel(agent, view.room.projectId, (id) => app.projectName(id))}
                    </span>
                  </span>
                ))}
              </span>
              <Stage view={view} />
              <Watchers count={view.watcherAgentSessionIds.length} />
            </>
          )}
          <span className="d-gap" />
          {!stream.phone && job !== undefined && view.completedAt === null && (
            <button className="d-chip" type="button" onClick={() => setEnding(true)}>
              끝내기
            </button>
          )}
          {!workVisible && !stream.phone && (
            <button
              className="d-chip"
              type="button"
              aria-expanded={workOpen}
              onClick={() => setWorkOpen((open) => !open)}
            >
              작업 칸
            </button>
          )}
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
                {stream.phone &&
                  (["doc", "terminal", "preview", "changes"] as const).map((each) => (
                    <button
                      key={each}
                      role="menuitem"
                      type="button"
                      onClick={() => {
                        setMenu(false);
                        openWork(each);
                      }}
                    >
                      {WORK_TAB_LABELS[each]}
                    </button>
                  ))}
                {stream.phone && job !== undefined && view.completedAt === null && (
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setMenu(false);
                      setEnding(true);
                    }}
                  >
                    끝내기
                  </button>
                )}
                <button
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setMenu(false);
                    stream.openProject(view.room.projectId);
                  }}
                >
                  {app.projectName(view.room.projectId)} 자리로
                </button>
                {view.completedAt === null && (
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setMenu(false);
                      stream.guard(() => {
                        void app
                          .act("방을 멈췄어요", () => app.api.stopRoom(view.room.id))
                          .then(refresh);
                      });
                    }}
                  >
                    이 방 모두 멈추기
                  </button>
                )}
              </div>
            )}
          </div>
        </header>
        {stream.phone && otherTurn !== null && (
          <button
            className="d-other-turn"
            type="button"
            onClick={() => stream.openRoom(otherTurn.view.room.id)}
          >
            <span className="d-other-text">
              <b>
                다른 일에 내 차례 · {roomName(otherTurn.view)} · {clock(otherTurn.at)}
              </b>
              <span>{otherTurn.line}</span>
            </span>
            <span className="d-other-go">보기 ›</span>
          </button>
        )}
        <RoomTalk view={view} onOpenWork={openWork} />
        <RoomComposer view={view} onSent={refresh} />
      </main>
      {(workVisible || workOpen) && (
        <RoomWork
          view={view}
          tab={workTab}
          onTab={setWorkTab}
          overlay={!workVisible}
          onClose={() => setWorkOpen(false)}
          onChanged={refresh}
        />
      )}
      {ending && job !== undefined && (
        <EndJob
          job={job}
          unanswered={openHandoffs.length}
          onClose={() => {
            setEnding(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function otherRoomTurn(
  stream: ReturnType<typeof useStream>,
  roomId: string,
): { readonly view: RoomView; readonly at: string; readonly line: string } | null {
  let found: { view: RoomView; at: string; line: string } | null = null;
  for (const view of stream.rooms) {
    if (view.room.id === roomId) continue;
    const turn = stream.turns.get(view.room.id);
    if (turn == null) continue;
    if (found !== null && found.at >= turn.turn.at) continue;
    const line =
      turn.turn.kind === "request"
        ? turn.turn.handoff.payload.reason
        : turn.turn.kind === "report"
          ? turn.turn.talk.text
          : turn.turn.kind === "merge"
            ? `합칠까요? ${turn.turn.merge.note}`
            : "내 차례예요";
    found = { view, at: turn.turn.at, line: oneLine(line) };
  }
  return found;
}

function Watchers({ count }: { readonly count: number }): React.JSX.Element | null {
  if (count === 0) return null;
  return (
    <span className="d-watchers" title={`총괄 ${count} 지켜봄`}>
      <EyeIcon />
      <span className="d-watchers-text">총괄 {count} 지켜봄</span>
    </span>
  );
}

function Stage({ view }: { readonly view: RoomView }): React.JSX.Element {
  const steps = stageSteps(view.stage, view.documents.length);
  const label = `이 방의 단계: ${steps.map((step) => `${step.label}${step.state === "now" ? "(지금)" : ""}`).join(", ")}`;
  return (
    <span className="d-stage" aria-label={label}>
      {steps.map((step, index) => (
        <span key={step.label} className="d-stage-step">
          {index > 0 && <i aria-hidden="true">›</i>}
          <span data-state={step.state}>{step.label}</span>
        </span>
      ))}
    </span>
  );
}

type Line =
  | {
      readonly kind: "talk";
      readonly at: string;
      readonly talk: Talk;
      /** The person's words no agent took in yet: whom they wait for (AP-D095). */
      readonly waitingFor: readonly string[];
    }
  | {
      readonly kind: "work";
      readonly at: string;
      readonly id: string;
      readonly who: string | null;
      readonly what: string;
    };

/** The room's channel: everything said in it, with who said it to whom (AP-D088). */
function RoomTalk({
  view,
  onOpenWork,
}: {
  readonly view: RoomView;
  readonly onOpenWork: (tab: WorkTab) => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const nameOf = (id: string) => app.agentById(id)?.nameWord ?? "에이전트";
  const lines = useMemo<Line[]>(() => {
    // The person's words stand where an agent took them in; until then they wait at the end.
    const gone = (id: string) => app.agentById(id)?.retiredAt != null;
    const talk: Line[] = view.talk.map((each) => {
      const placement = talkPlacement(each, gone);
      return {
        kind: "talk",
        at: placementKey(placement, each.createdAt),
        talk: each,
        waitingFor: placement.waiting ? placement.waitingFor : [],
      };
    });
    const work: Line[] = workRows(
      view,
      app.events,
      (id) => app.agentById(id)?.nameWord ?? "에이전트",
    ).map((row) => ({ kind: "work", at: row.at, id: row.id, who: row.who, what: row.what }));
    return [...talk, ...work].sort((left, right) => left.at.localeCompare(right.at));
  }, [app, view]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    const list = listRef.current;
    if (list !== null && atBottom.current) list.scrollTop = list.scrollHeight;
  }, [lines.length]);
  const live = view.agents.filter(
    (agent) =>
      agent.role !== "project-orchestrator" &&
      agent.role !== "main-orchestrator" &&
      app.working.has(agent.id),
  );
  const openRequests = view.handoffs.filter((handoff) => handoff.status === "open");
  const openMerges = view.mergeRequests.filter((merge) => merge.status === "open");
  return (
    <div
      ref={listRef}
      className="d-talk-scroll"
      onScroll={(event) => {
        const list = event.currentTarget;
        atBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
      }}
    >
      <div className="d-talk">
        {view.earlier && <p className="d-pill">앞선 말은 줄였어요</p>}
        <p className="d-pill">새 일 · {clock(view.goal.createdAt)}</p>
        <div className="d-mine">
          <span className="d-time">{clock(view.goal.createdAt)}</span>
          <div className="d-bub">{view.goal.verbatim ?? ""}</div>
        </div>
        {lines.map((line) =>
          line.kind === "work" ? (
            <div key={line.id} className="d-tool">
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                aria-hidden="true"
              >
                <path d="M9 6l6 6-6 6" />
              </svg>
              {line.who !== null && <b>{line.who}</b>}
              {line.what}
              <span className="d-time">{clock(line.at)}</span>
            </div>
          ) : (
            <TalkLine
              key={line.talk.id}
              talk={line.talk}
              view={view}
              nameOf={nameOf}
              waitingFor={line.waitingFor}
            />
          ),
        )}
        {openRequests.map((handoff) => (
          <RoomRequest
            key={handoff.id}
            view={view}
            handoff={handoff}
            onTerminal={() => onOpenWork("terminal")}
          />
        ))}
        {openMerges.map((merge) => (
          <div key={merge.id} className="d-watch d-merge">
            <div className="d-stack">
              <p className="d-name">
                <b>{merge.requestedBy === "person" ? "나" : nameOf(merge.requestedBy)}</b> · 합치기
                부탁 · {clock(merge.createdAt)}
              </p>
              <p>{merge.note}</p>
              <MergeEvidence view={view} merge={merge} />
              <p className="d-faint">
                사람 승인{" "}
                {merge.person === "approved"
                  ? "✓"
                  : merge.person === "declined"
                    ? "미룸"
                    : "기다림"}{" "}
                · 총괄{" "}
                {merge.lead === "ok"
                  ? "허락 ✓"
                  : merge.lead === "wait"
                    ? "기다리라고 함"
                    : "기다림"}
              </p>
              <div className="d-acts">
                {merge.person === null && (
                  <>
                    <button
                      className="d-chip"
                      data-variant="primary"
                      type="button"
                      disabled={stream.takingControl || mergePaused(view, merge)}
                      onClick={() =>
                        stream.guard(
                          () =>
                            void app
                              .act("합치기를 허락했어요", () =>
                                app.api.answerMerge(merge.id, "person", true),
                              )
                              .then(stream.refreshRooms),
                        )
                      }
                    >
                      합쳐도 돼요
                    </button>
                    <button
                      className="d-chip"
                      type="button"
                      onClick={() =>
                        stream.guard(
                          () =>
                            void app
                              .act("합치기를 미뤘어요", () =>
                                app.api.answerMerge(merge.id, "person", false),
                              )
                              .then(stream.refreshRooms),
                        )
                      }
                    >
                      아직
                    </button>
                  </>
                )}
                {merge.lead !== "ok" && merge.person !== "declined" && (
                  <button
                    disabled={stream.takingControl || mergePaused(view, merge, true)}
                    className="d-chip"
                    type="button"
                    onClick={() =>
                      stream.guard(
                        () =>
                          void app
                            .act("총괄 대신 허락했어요", () =>
                              app.api.answerMerge(merge.id, "lead", true),
                            )
                            .then(stream.refreshRooms),
                      )
                    }
                  >
                    총괄 대신 허락
                  </button>
                )}
                <button className="d-chip" type="button" onClick={() => onOpenWork("changes")}>
                  변경 보기
                </button>
              </div>
            </div>
          </div>
        ))}
        {live.map((agent) => (
          <div key={agent.id} className="d-tool d-tool-live">
            <span className="d-pulse" />
            <b>{agent.nameWord ?? app.identity(agent).name}</b>
            {liveActivity(app.working.get(agent.id)) ?? "일하는 중"}
          </div>
        ))}
        {view.room.stoppedAt !== null && (
          <p className="d-pill">이 방은 멈춰 있어요 · 말을 걸면 다시 움직여요</p>
        )}
        {view.completedAt !== null && (
          <p className="d-pill">끝난 방이에요 · {clock(view.completedAt)}</p>
        )}
      </div>
    </div>
  );
}

function TalkLine({
  talk,
  view,
  nameOf,
  waitingFor = [],
}: {
  readonly talk: Talk;
  readonly view: RoomView;
  readonly nameOf: (id: string) => string;
  readonly waitingFor?: readonly string[];
}): React.JSX.Element {
  const app = useAgentApp();
  const [open, setOpen] = useState(false);
  if (talk.kind === "joined") {
    const agent =
      talk.authorAgentSessionId === null ? undefined : app.agentById(talk.authorAgentSessionId);
    const where =
      agent === undefined
        ? ""
        : `(${app.projectName(agent.projectId)} ${agent.role === "reviewer" ? "리뷰어" : "작업자"})`;
    return (
      <p className="d-pill">
        {agent?.nameWord ?? "에이전트"}
        {where}가 들어왔어요{talk.text === "" ? "" : ` · ${talk.text}`} · {clock(talk.createdAt)}
      </p>
    );
  }
  if (talk.kind === "note") {
    return (
      <div className="d-tool">
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          aria-hidden="true"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
        {talk.authorAgentSessionId !== null && <b>{nameOf(talk.authorAgentSessionId)}</b>}
        {noteText(talk, view, nameOf)}
        <span className="d-time">{clock(talk.createdAt)}</span>
      </div>
    );
  }
  const header = talkHeader(talk, nameOf);
  if (header.mine) {
    if (waitingFor.length > 0) {
      // Not taken in yet (AP-D095): a busy agent reads it when its running turn ends.
      const names = waitingFor.map(nameOf).join(", ");
      const busy = waitingFor.some((id) => app.agentById(id)?.status === "active");
      return (
        <div className="d-mine" data-waiting="true">
          <div className="d-wait-stack">
            <div className="d-bub">{talk.text}</div>
            <span className="d-wait">
              {busy ? `${names}에게는 하던 일을 마치면 전해져요` : `${names}에게 전하는 중이에요`} ·{" "}
              {clock(talk.createdAt)}
            </span>
          </div>
        </div>
      );
    }
    return (
      <div className="d-mine">
        <span className="d-time">
          {header.to !== "" && <span className="d-to">{header.to}에게 · </span>}
          {clock(talk.createdAt)}
        </span>
        <div className="d-bub">{talk.text}</div>
      </div>
    );
  }
  const author = app.agentById(talk.authorAgentSessionId);
  const folded = foldText(talk.text);
  const body = open || !folded.folded ? talk.text : folded.lead;
  if (talk.kind === "watch") {
    return (
      <div className="d-watch">
        <EyeIcon />
        <div className="d-stack">
          <p className="d-name">
            <b>{header.from}</b> →{" "}
            {header.toMe ? <span className="d-me">{header.to}</span> : header.to} ·{" "}
            {app.projectName(author?.projectId ?? null)} 총괄 · 지켜보다 끼어듦 ·{" "}
            {clock(talk.createdAt)}
          </p>
          <ChatMarkdown text={body} />
          {folded.folded && (
            <button className="d-link" type="button" onClick={() => setOpen((value) => !value)}>
              {open ? "접기" : "자세히"}
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="d-them">
      {author !== undefined ? <Face agent={author} /> : <span className="d-face" />}
      <div className="d-stack">
        <p className="d-name">
          <b>{header.from}</b> →{" "}
          {header.toMe ? <span className="d-me">{header.to}</span> : header.to} ·{" "}
          {clock(talk.createdAt)}
        </p>
        <div className="d-bub" data-side={header.toMe ? undefined : "true"}>
          <ChatMarkdown text={body} />
          {folded.folded && (
            <button className="d-link" type="button" onClick={() => setOpen((value) => !value)}>
              {open ? "접기" : "자세히"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** An open request in the room's channel: its words, its evidence behind "자세히", the answer. */
function RoomRequest({
  handoff,
  view,
  onTerminal,
}: {
  readonly view: RoomView;
  readonly handoff: Handoff;
  readonly onTerminal: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const { drafts, refresh } = useHandoffDrafts(handoff);
  const [open, setOpen] = useState(false);
  const requester =
    handoff.requestedBy.kind === "agent"
      ? app.agentById(handoff.requestedBy.agentSessionId)
      : undefined;
  const tag = handTag(handoff);
  const id = `room-request-${handoff.id}`;
  return (
    <div className="d-them">
      {requester !== undefined ? <Face agent={requester} /> : <span className="d-face" />}
      <div className="d-stack">
        <p className="d-name">
          <b>{requester?.nameWord ?? "에이전트"}</b> → <span className="d-me">나</span> · 요청 ·{" "}
          {clock(handoff.createdAt)}
        </p>
        <div className="d-bub">
          <ChatMarkdown text={handoff.payload.reason} />
          <button
            className="d-link"
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "접기" : "자세히"}
          </button>
        </div>
        <DecisionContext view={view} handoff={handoff} drafts={drafts} />
        {open && (
          <RequestDetails
            id={id}
            handoff={handoff}
            drafts={drafts}
            withWords={false}
            onTerminal={onTerminal}
          />
        )}
        <div className="d-reqrow">
          {tag !== null && <span className="d-tag d-hand">{tag}</span>}
          {handoff.kind === "terminal-control" && (
            <button className="d-chip" data-variant="primary" type="button" onClick={onTerminal}>
              터미널 열기
            </button>
          )}
          {(handoff.kind !== "terminal-control" ||
            (handoff.round ?? 1) > 1 ||
            handoff.draftId != null) && (
            <DecisionGuard handoff={handoff} drafts={drafts} refresh={refresh}>
              <RequestAnswer
                handoff={handoff}
                seen={seenDraftFor(drafts, handoff)}
                onRefused={refresh}
              />
            </DecisionGuard>
          )}
        </div>
      </div>
    </div>
  );
}

function RequestAnswer({
  handoff,
  seen,
  onRefused,
}: {
  readonly handoff: Handoff;
  /** The draft shown with the request, sent as what the person saw (AP-D079). */
  readonly seen: string | null;
  readonly onRefused: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const handoffId = handoff.id;
  const options = handoff.payload.options.map((option) => option.label);
  const [text, setText] = useDraft("request:" + decisionKey(handoff, seen));
  const answer = (decision: string, chosen: string | null) =>
    stream.guard(() => {
      void app
        .act("답했어요", () => app.api.resolveHandoff(handoff, decision, chosen, seen))
        .then((done) => {
          if (done) setText("");
          // A refused answer is usually a newer draft: read it again to show it.
          else onRefused();
          stream.refreshRooms();
        });
    });
  return (
    <form
      className="d-acts"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() !== "") answer(text.trim(), null);
      }}
    >
      {options.map((option) => (
        <button
          key={option}
          className="d-chip"
          type="button"
          onClick={() => answer(text.trim() ? option + "\n\n" + text.trim() : option, option)}
        >
          {option}
        </button>
      ))}
      {options.length === 0 && (
        <button
          className="d-chip"
          data-variant="primary"
          type="button"
          onClick={() => answer("했어요", null)}
        >
          했어요
        </button>
      )}
      <label className="d-sr" htmlFor={`answer-${handoffId}`}>
        다르게 답하기
      </label>
      <input
        id={`answer-${handoffId}`}
        className="d-inp"
        placeholder="다르게 답하기"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </form>
  );
}

/** Whom the person speaks to in the room, and what they say (AP-D088). */
function RoomComposer({
  view,
  onSent,
}: {
  readonly view: RoomView;
  readonly onSent: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const members = view.members
    .map((member) => view.agents.find((agent) => agent.id === member.agentSessionId))
    .filter((agent): agent is AgentSession => agent !== undefined && !agent.retiredAt);
  const [chosen, setChosen] = useState<string | null>(null);
  const to = chosen ?? defaultRecipient(view) ?? "all";
  const [text, setText] = useDraft(`room:${view.room.id}`);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const toName = to === "all" ? "모두" : (app.agentById(to)?.nameWord ?? "작업자");
  if (view.completedAt !== null) {
    return <p className="d-composer-closed">끝난 방이에요. 이어 하려면 새 일로 열어 주세요.</p>;
  }
  const send = (event: FormEvent) => {
    event.preventDefault();
    const words = text.trim();
    if (words === "" || busy) return;
    stream.guard(() => {
      setBusy(true);
      void app
        .act(`${toName}에게 보냈어요`, () => app.api.sayInRoom(view.room.id, [to], words))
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
    <form className="d-composer" onSubmit={send}>
      <div className="d-to-row" role="group" aria-label="받는 쪽">
        받는 쪽
        {!stream.phone && (
          <button
            className="d-to"
            type="button"
            aria-pressed={to === "all"}
            onClick={() => setChosen("all")}
          >
            모두
          </button>
        )}
        {members.map((agent) => (
          <button
            key={agent.id}
            className="d-to"
            type="button"
            aria-pressed={to === agent.id}
            onClick={() => setChosen(agent.id)}
          >
            {agent.nameWord ?? app.identity(agent).name}
          </button>
        ))}
      </div>
      <div className="d-say-box">
        <label className="d-sr" htmlFor={`say-${view.room.id}`}>
          {toName}에게 말하기
        </label>
        <textarea
          id={`say-${view.room.id}`}
          ref={area}
          rows={stream.phone ? 1 : 2}
          placeholder={`${toName}에게 말하기`}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            autosize(area.current);
          }}
          onKeyDown={submitOnEnter}
        />
        <SendButton busy={busy} />
      </div>
    </form>
  );
}

/** The room's work place (시안 D): its documents, terminal, preview and changes, as tabs. */
function RoomWork({
  view,
  tab,
  onTab,
  overlay,
  onClose,
  onChanged,
}: {
  readonly view: RoomView;
  readonly tab: WorkTab;
  readonly onTab: (tab: WorkTab) => void;
  readonly overlay: boolean;
  readonly onClose: () => void;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const terminals = useRoomProcesses(view);
  const asking = view.handoffs.some(
    (handoff) => handoff.status === "open" && handoff.kind === "terminal-control",
  );
  const [changes, setChanges] = useState<RoomChangesView | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      void app.api.roomChanges(view.room.id).then(
        (result) => live && setChanges(result),
        () => undefined,
      );
    read();
    const timer = window.setInterval(read, 10_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [app.api, view.room.id]);
  const changed = changes?.places.reduce((count, place) => count + place.files.length, 0) ?? 0;
  const tabs: { readonly id: WorkTab; readonly label: string; readonly dot?: boolean }[] = [
    { id: "doc", label: "문서" },
    { id: "terminal", label: "터미널", dot: asking },
    { id: "preview", label: "미리보기" },
    { id: "changes", label: changed > 0 ? `변경 ${changed}` : "변경" },
  ];
  return (
    <aside className="d-work" data-overlay={overlay ? "true" : undefined} aria-label="작업 자리">
      <div className="d-tabs" role="tablist">
        {tabs.map((each) => (
          <button
            key={each.id}
            className="d-tab"
            type="button"
            role="tab"
            aria-selected={tab === each.id}
            onClick={() => onTab(each.id)}
          >
            {each.label}
            {each.dot === true && <span className="d-dot" aria-label="사람 손 요청" />}
          </button>
        ))}
        {overlay && (
          <button
            className="d-icon d-touch d-tabs-close"
            type="button"
            aria-label="작업 칸 닫기"
            onClick={onClose}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
      </div>
      <div className="d-work-body" role="tabpanel">
        {tab === "doc" && <RoomDocuments view={view} />}
        {tab === "terminal" && (
          <RoomTerminal view={view} processes={terminals} onChanged={onChanged} />
        )}
        {tab === "preview" && <RoomPreview view={view} />}
        {tab === "changes" && <RoomChanges view={view} changes={changes} />}
      </div>
    </aside>
  );
}

function RoomDocuments({ view }: { readonly view: RoomView }): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [chosen, setChosen] = useState<string | null>(null);
  const document = view.documents.find((each) => each.id === chosen) ?? view.documents[0];
  const [text, setText] = useState<{ readonly key: string; readonly text: string } | null>(null);
  const key = document === undefined ? null : `${document.id}:${document.updatedAt}`;
  useEffect(() => {
    if (document === undefined || key === null) return;
    let live = true;
    void app.api.roomDocument(view.room.id, document.id).then(
      (result) => live && setText({ key, text: result.text }),
      (error: unknown) =>
        live &&
        setText({
          key,
          text: `문서를 읽지 못했어요. ${error instanceof Error ? error.message : ""}`,
        }),
    );
    return () => {
      live = false;
    };
  }, [app.api, document, key, view.room.id]);
  // A decision the worker asked about the plan comes with it (시안 D 4번).
  const decision = view.handoffs.find(
    (handoff) => handoff.status === "open" && handoff.kind === "product-decision",
  );
  const { drafts: decisionDrafts, refresh: refreshDecision } = useHandoffDrafts(decision ?? null);
  if (document === undefined) {
    return (
      <p className="d-work-empty">
        아직 문서가 없어요. 큰 일은 작업자가 계획 문서부터 써서 여기에 보여요. 작은 일은 문서 없이
        만들어요.
      </p>
    );
  }
  const by = document.byAgentSessionId === null ? null : app.agentById(document.byAgentSessionId);
  return (
    <div className="d-doc">
      {view.documents.length > 1 && (
        <div className="d-doc-pick" role="group" aria-label="문서">
          {view.documents.map((each) => (
            <button
              key={each.id}
              className="d-to"
              type="button"
              aria-pressed={each.id === document.id}
              onClick={() => setChosen(each.id)}
            >
              {each.title}
            </button>
          ))}
        </div>
      )}
      <p className="d-doc-path">
        <span className="d-mono">{document.path}</span> · {clock(document.updatedAt)}
        {by !== null && by !== undefined && ` · ${by.nameWord ?? ""}`}
      </p>
      <div className="d-doc-body">
        {text?.key === key ? (
          <SafeMarkdown markdown={text.text} />
        ) : (
          <p className="d-faint">읽는 중…</p>
        )}
      </div>
      {decision !== undefined && (
        <div className="d-doc-decide">
          <p>{oneLine(decision.payload.reason)}</p>
          <MovedNotice drafts={decisionDrafts} />
          <DecisionGuard
            key={decision.id}
            handoff={decision}
            drafts={decisionDrafts}
            refresh={refreshDecision}
          >
            <div className="d-acts">
              {decision.payload.options.map((option, index) => (
                <button
                  key={option.label}
                  className="d-chip"
                  data-variant={index === 0 ? "primary" : undefined}
                  type="button"
                  onClick={() =>
                    stream.guard(
                      () =>
                        void app
                          .act("답했어요", () =>
                            app.api.resolveHandoff(
                              decision,
                              option.label,
                              option.label,
                              seenDraftFor(decisionDrafts, decision),
                            ),
                          )
                          .then((done) => {
                            if (!done) refreshDecision();
                            stream.refreshRooms();
                          }),
                    )
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </DecisionGuard>
          {decision.payload.recommendation !== "" &&
            !decision.payload.options.some(
              (option) => option.label === decision.payload.recommendation.trim(),
            ) && <p className="d-faint">{oneLine(decision.payload.recommendation)}</p>}
        </div>
      )}
    </div>
  );
}

/** The room's agents' terminals that run (or ended last), newest first. */
function useRoomProcesses(view: RoomView): SharedProcess[] {
  const app = useAgentApp();
  return useMemo(() => {
    const ids = new Set(view.agents.map((agent) => agent.id));
    return app.board.projects
      .flatMap((project) => project.processes)
      .filter(
        (process) =>
          process.agentSessionId !== null &&
          ids.has(process.agentSessionId) &&
          process.paneId !== null &&
          !process.retiredAt &&
          (process.status === "running" || process.status === "starting"),
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }, [app.board.projects, view.agents]);
}

function RoomTerminal({
  view,
  processes,
  onChanged,
}: {
  readonly view: RoomView;
  readonly processes: readonly SharedProcess[];
  readonly onChanged: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const asked = view.handoffs.find(
    (handoff) => handoff.status === "open" && handoff.kind === "terminal-control",
  );
  const askedProcess = asked?.payload.attachments?.find(
    (attachment) => attachment.kind === "process",
  );
  const [chosen, setChosen] = useState<string | null>(
    askedProcess?.kind === "process" ? askedProcess.processId : null,
  );
  const process = processes.find((each) => each.id === chosen) ?? processes[0];
  const [pane, setPane] = useState<Pane | null>(null);
  useEffect(() => {
    if (process === undefined || process.paneId === null) return;
    let live = true;
    void app.api.workspace(process.projectId).then(
      (workspace) =>
        live && setPane(workspace.panes.find((each) => each.id === process.paneId) ?? null),
      () => live && setPane(null),
    );
    return () => {
      live = false;
    };
  }, [app.api, process]);
  if (process === undefined) {
    return <p className="d-work-empty">지금 이 방의 작업자가 띄운 터미널이 없어요.</p>;
  }
  const owner = process.agentSessionId === null ? undefined : app.agentById(process.agentSessionId);
  const held = process.humanHoldSince !== null;
  const hold = (next: boolean) =>
    stream.guard(() => {
      void app
        .act(next ? "터미널을 잡았어요" : "터미널을 돌려줬어요", () =>
          app.api.setProcessHold(process.id, next),
        )
        .then(onChanged);
    });
  const terminal = stream.terminal;
  return (
    <div className="d-term-place">
      {processes.length > 1 && (
        <div className="d-doc-pick" role="group" aria-label="터미널">
          {processes.map((each) => (
            <button
              key={each.id}
              className="d-to"
              type="button"
              aria-pressed={each.id === process.id}
              onClick={() => setChosen(each.id)}
            >
              {each.purpose}
            </button>
          ))}
        </div>
      )}
      <div className="d-term-head">
        {owner?.nameWord ?? "에이전트"}의 터미널 · {process.purpose}
        <span className="d-gap" />
        {held ? (
          <>
            <span className="d-warm-strong">내가 잡고 있어요</span>
            <button className="d-chip" type="button" onClick={() => hold(false)}>
              놓기
            </button>
          </>
        ) : (
          <button
            className="d-chip"
            data-variant={asked !== undefined ? "primary" : undefined}
            type="button"
            onClick={() => hold(true)}
          >
            끼어들기
          </button>
        )}
      </div>
      {asked !== undefined && !held && (
        <p className="d-term-ask">
          {oneLine(asked.payload.reason)} ·{" "}
          {(asked.round ?? 1) > 1 || asked.draftId != null
            ? "입력 후 방에서 현재 요청을 확인하고 답해 주세요."
            : "끼어들어 입력하고 놓으면 " + (owner?.nameWord ?? "작업자") + "가 이어 가요"}
        </p>
      )}
      <div className="d-term-frame">
        {pane === null || terminal.connection === null ? (
          <p className="d-work-empty">터미널을 여는 중…</p>
        ) : (
          <Suspense fallback={<p className="d-work-empty">터미널을 여는 중…</p>}>
            <TerminalPane
              key={pane.id}
              pane={pane}
              active
              panelId={`room-terminal-${pane.id}`}
              tabPanel={false}
              connection={terminal.connection}
              connectionStatus={terminal.connectionStatus}
              mutationAllowed={app.mutationAllowed}
              screenReaderMode={terminal.screenReaderMode}
              agentControlled={!held}
              onActivate={() => undefined}
              onRestart={() => Promise.resolve()}
              onStartNewSession={() => Promise.resolve()}
              onClose={() => Promise.resolve(false)}
            />
          </Suspense>
        )}
      </div>
      <button
        className="d-faint-link"
        type="button"
        onClick={() => stream.onOpenPane(process.paneId!, process.projectId)}
      >
        옛 화면 작업공간에서 열기 ›
      </button>
    </div>
  );
}

function RoomPreview({ view }: { readonly view: RoomView }): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const stream = useStream();
  const places = useMemo(() => {
    const ids = new Set([
      view.room.projectId,
      ...view.tasks.flatMap((item) => (item.workProjectId === null ? [] : [item.workProjectId])),
    ]);
    return next.previews.filter((preview) => ids.has(preview.workProjectId));
  }, [next.previews, view]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const preview =
    places.find((each) => each.workProjectId === chosen) ??
    places.find((each) => each.state !== "off") ??
    places[0];
  if (preview === undefined) {
    return (
      <p className="d-work-empty">
        이 방의 작업 자리에 켜진 미리보기가 없어요. 작업자가 미리보기를 켜면 여기에 보여요.
      </p>
    );
  }
  const url = preview.url ?? preview.tailnetUrl;
  const act = (label: string, action: () => Promise<unknown>) =>
    stream.guard(() => {
      void app.act(label, action).then(() => {
        setReload((count) => count + 1);
        next.refreshPreviews();
      });
    });
  return (
    <div className="d-preview">
      {places.length > 1 && (
        <div className="d-doc-pick" role="group" aria-label="작업 자리">
          {places.map((each) => (
            <button
              key={each.workProjectId}
              className="d-to"
              type="button"
              aria-pressed={each.workProjectId === preview.workProjectId}
              onClick={() => setChosen(each.workProjectId)}
            >
              {each.name}
            </button>
          ))}
        </div>
      )}
      <p className="d-doc-path">
        {preview.name} · {PREVIEW_STATE_LABELS[preview.state]} · 시작 커밋{" "}
        {shortCommit(preview.commit)}
        {preview.commit && preview.currentCommit && preview.commit !== preview.currentCommit && (
          <span className="d-warning">
            {" "}
            · 현재 커밋 {shortCommit(preview.currentCommit)}과 달라요
          </span>
        )}
        {preview.autoRestart && preview.state === "running" && (
          <span className="d-recovered">
            {" "}
            · {clock(preview.autoRestart.at)}{" "}
            {preview.autoRestart.samePort ? "같은 포트" : "새 포트"}에서 자동 복구
          </span>
        )}
      </p>
      <div className="d-acts">
        <button className="d-chip" type="button" onClick={() => setReload((count) => count + 1)}>
          새로고침
        </button>
        <button
          className="d-chip"
          type="button"
          onClick={() =>
            act("미리보기를 다시 띄웠어요", () => app.api.restartPreview(preview.workProjectId))
          }
        >
          다시 띄우기
        </button>
        {preview.state !== "off" && (
          <button
            className="d-chip"
            type="button"
            onClick={() =>
              act("미리보기를 껐어요", () => app.api.stopPreview(preview.workProjectId))
            }
          >
            끄기
          </button>
        )}
      </div>
      <div className="d-preview-frame">
        {url === null ? (
          <p className="d-work-empty">이 미리보기는 주소가 없어요.</p>
        ) : (
          <PreviewFrame
            key={preview.processId ?? preview.workProjectId}
            api={app.api}
            url={url}
            title={`${preview.name} 미리보기`}
            reload={reload}
          />
        )}
      </div>
      <DraftStrip workProjectId={preview.workProjectId} name={preview.name} />
    </div>
  );
}

function RoomChanges({
  view,
  changes,
}: {
  readonly view: RoomView;
  readonly changes: RoomChangesView | null;
}): React.JSX.Element {
  const app = useAgentApp();
  const [open, setOpen] = useState<{ readonly taskId: string; readonly path: string } | null>(null);
  const [diff, setDiff] = useState<{ readonly key: string; readonly text: string } | null>(null);
  const key = open === null ? null : `${open.taskId}:${open.path}`;
  useEffect(() => {
    if (open === null || key === null) return;
    let live = true;
    void app.api.roomDiff(view.room.id, open.taskId, open.path).then(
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
    return (
      <p className="d-work-empty">
        아직 이 방에 worktree가 없어요. 작업자가 만들기를 시작하면 바뀐 파일이 여기에 보여요.
      </p>
    );
  }
  return (
    <div className="d-changes">
      {changes.places.map((place) => (
        <section key={place.taskId} className="d-change-box">
          <p className="d-change-title">
            <b>바뀌는 것 {place.files.length}</b> · {place.name}
            {place.branch !== null && <span className="d-mono"> · {place.branch}</span>}
          </p>
          {place.error !== null && <p className="d-faint">{place.error}</p>}
          <ul className="d-files">
            {place.files.map((file) => {
              const isOpen = open?.taskId === place.taskId && open.path === file.path;
              return (
                <li key={file.path}>
                  <button
                    className="d-file"
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setOpen(isOpen ? null : { taskId: place.taskId, path: file.path })
                    }
                  >
                    <span className="d-mono">{file.path}</span>
                    {file.added !== null && <span className="d-plus">+{file.added}</span>}
                    {file.removed !== null && file.removed > 0 && (
                      <span className="d-minus">−{file.removed}</span>
                    )}
                    {file.added === null && <span className="d-faint">새 파일</span>}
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
        </section>
      ))}
    </div>
  );
}

export function EyeIcon(): React.JSX.Element {
  return (
    <svg
      className="d-eye"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
