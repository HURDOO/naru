import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { AgentSession, Handoff } from "@naru/contracts/naru-agent/v1";
import { ROOM_LIMITS, type RoomView } from "@naru/contracts/naru-agent/v1/room";
import { useAgentApp } from "./agent-context";
import { autosize, submitOnEnter } from "./agent-dom";
import type { InboxItem } from "./agent-model";
import type { HandoffDrafts } from "./api";
import { useDraft } from "./draft-storage";
import { seenDraftFor, useHandoffDrafts } from "./handoff-drafts";
import { oneLine } from "./next-model";
import { openAddressInTab, opensThroughEntrance } from "./preview-open";
import { MovedNotice, RequestDetails } from "./RequestDetails";
import { useStream } from "./stream-context";
import {
  clock,
  foldedRooms,
  handTag,
  projectTile,
  roomName,
  runningRooms,
  type RoomTurn,
} from "./stream-model";

/** The stream (시안 D): turns as cards, the rooms that run, and a new room's first words. */
export function StreamColumn({
  mode,
  onFold,
}: {
  /** A page of its own, the column beside a room, or a phone's first screen. */
  readonly mode: "page" | "column" | "phone";
  readonly onFold?: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [mountedAt] = useState(() => Date.now());
  const [projectsOpen, setProjectsOpen] = useState(false);
  const cards = useMemo(
    () =>
      stream.rooms
        .map((view) => ({ view, turn: stream.turns.get(view.room.id) ?? null }))
        .filter((item): item is { view: RoomView; turn: RoomTurn } => item.turn !== null)
        .sort((left, right) => left.turn.turn.at.localeCompare(right.turn.turn.at)),
    [stream.rooms, stream.turns],
  );
  // Answered rooms fold to one line for six hours (AP-D092).
  const folded = useMemo(
    () => foldedRooms(stream.rooms, stream.turns, app.now - 6 * 3_600_000),
    [app.now, stream.rooms, stream.turns],
  );
  const running = useMemo(
    () => runningRooms(stream.rooms, app.working),
    [app.working, stream.rooms],
  );
  // Jobs given before rooms wait in the new screen C, as they were.
  const roomIds = useMemo(() => new Set(stream.rooms.map((view) => view.room.id)), [stream.rooms]);
  const older = app.inbox.filter((item) => !inRooms(item, roomIds)).length;
  const firstNew = cards.findIndex((card) => Date.parse(card.turn.turn.at) > mountedAt);
  const listRef = useRef<HTMLDivElement | null>(null);
  // New cards come at the bottom; a reader at the bottom stays there, one scrolled up stays put.
  const atBottom = useRef(true);
  useEffect(() => {
    const list = listRef.current;
    if (list !== null && atBottom.current) list.scrollTop = list.scrollHeight;
  }, [cards.length, folded.length]);

  return (
    <section className="d-stream" data-mode={mode} aria-label="줄기">
      <header className="d-stream-head">
        {mode === "phone" && <Brand />}
        {mode === "column" ? <h2>줄기</h2> : <h1>줄기</h1>}
        <span className="d-head-meta">
          내 차례 {cards.length}
          {mode === "page" ? ` · 돌고 있는 일 ${running.length}` : ""}
        </span>
        {mode === "column" && onFold !== undefined && (
          <button className="d-icon" type="button" aria-label="줄기 칸 접기" onClick={onFold}>
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M11 17l-5-5 5-5M18 17l-5-5 5-5" />
            </svg>
          </button>
        )}
        {mode === "phone" && (
          <button
            className="d-icon d-touch"
            type="button"
            aria-label="프로젝트"
            aria-expanded={projectsOpen}
            onClick={() => setProjectsOpen((open) => !open)}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
              <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
              <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
              <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
            </svg>
          </button>
        )}
      </header>
      {mode === "phone" && projectsOpen && <ProjectsMenu onClose={() => setProjectsOpen(false)} />}
      <Running running={mode === "page" ? running : running} compact={mode !== "page"} />
      <div
        ref={listRef}
        className="d-stream-list"
        onScroll={(event) => {
          const list = event.currentTarget;
          atBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
        }}
      >
        <div className="d-stream-items">
          {cards.length === 0 && folded.length === 0 && (
            <p className="d-empty-line">
              지금은 내 차례가 없어요. 작업자가 보고할 게 생기면 여기에 와요.
            </p>
          )}
          {folded.map((row) => (
            <FoldRow
              key={row.view.room.id}
              view={row.view}
              to={row.to}
              text={row.text}
              at={row.at}
              compact={mode !== "page"}
            />
          ))}
          {older > 0 && (
            <button className="d-fold d-fold-older" type="button" onClick={stream.onOpenNext}>
              <span>이전 방식의 일에서 기다리는 것 {older}건</span>
              <span className="d-time">새 화면 C에서 보기 ›</span>
            </button>
          )}
          {cards.map((card, index) => (
            <div key={card.view.room.id} className="d-card-slot">
              {index === firstNew && (
                <div className="d-newline">
                  <i />
                  새로 온 차례 · {clock(card.turn.turn.at)}
                  <i />
                </div>
              )}
              <StreamCard view={card.view} turn={card.turn} mode={mode} />
            </div>
          ))}
        </div>
      </div>
      <NewRoom mode={mode} />
    </section>
  );
}

function inRooms(item: InboxItem, roomIds: ReadonlySet<string>): boolean {
  if (item.kind === "handoff") return roomIds.has(item.handoff.jobGoalId ?? "");
  if (item.kind === "approval") return false;
  return false;
}

function Running({
  running,
  compact,
}: {
  readonly running: ReturnType<typeof runningRooms>;
  readonly compact: boolean;
}): React.JSX.Element | null {
  const app = useAgentApp();
  const stream = useStream();
  const [open, setOpen] = useState(false);
  if (running.length === 0) return null;
  if (compact) {
    return (
      <div className="d-run-line">
        <button
          className="d-run-toggle"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="d-pulse" />
          돌고 있는 일 {running.length}
          <span className="d-faint">· {running.map((row) => roomName(row.view)).join(" · ")}</span>
        </button>
        {open && (
          <ul className="d-run-list">
            {running.map((row) => (
              <li key={row.view.room.id}>
                <button
                  className="d-run"
                  type="button"
                  onClick={() => stream.openRoom(row.view.room.id)}
                >
                  <b>{roomName(row.view)}</b>
                  <span>{app.identity(row.agent).name}</span>
                  <span className="d-now">{row.activity}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <div className="d-running">
      <div className="d-running-box">
        <div className="d-running-title">돌고 있는 일 {running.length}</div>
        {running.map((row) => (
          <button
            key={row.view.room.id}
            className="d-run"
            type="button"
            onClick={() => stream.openRoom(row.view.room.id)}
          >
            <span className="d-pulse" />
            <b>
              {app.projectName(row.view.room.projectId)} · {roomName(row.view)}
            </b>
            <span>{row.agent.nameWord ?? app.identity(row.agent).name}</span>
            <span className="d-now">{row.activity}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function FoldRow({
  view,
  to,
  text,
  at,
  compact,
}: {
  readonly view: RoomView;
  readonly to: readonly string[];
  readonly text: string;
  readonly at: string;
  readonly compact: boolean;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const names = to
    .map((id) => (id === "all" ? "모두" : (app.agentById(id)?.nameWord ?? "작업자")))
    .join(", ");
  return (
    <button className="d-fold" type="button" onClick={() => stream.openRoom(view.room.id)}>
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="var(--d-green)"
        strokeWidth="2.4"
        aria-hidden="true"
      >
        <path d="M5 12l5 5L20 7" />
      </svg>
      <b>
        {compact ? "" : `${app.projectName(view.room.projectId)} · `}
        {roomName(view)}
      </b>
      <span className="d-fold-text">
        {names}에게 보냈어요{compact ? "" : `: “${oneLine(text)}”`}
      </span>
      <span className="d-time">{clock(at)}</span>
    </button>
  );
}

/** One room's turn as a card (시안 D 1·5·6번): who asks what, and what ends it here. */
export function StreamCard({
  view,
  turn,
  mode,
}: {
  readonly view: RoomView;
  readonly turn: RoomTurn;
  readonly mode: "page" | "column" | "phone";
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [sheet, setSheet] = useState(false);
  const tile = projectTile(view.room.projectId, app.projects);
  const speaker = turn.speaker === null ? undefined : app.agentById(turn.speaker);
  const speakerName =
    speaker?.nameWord ?? (speaker === undefined ? "방" : app.identity(speaker).name);
  const current = stream.currentRoomId === view.room.id;
  const hand = turn.turn.kind === "request" ? handTag(turn.turn.handoff) : null;
  const urgent = turn.turn.kind === "request" && turn.turn.handoff.kind === "security-or-external";
  const page = mode === "page";
  const label = `${app.projectName(view.room.projectId)} ${roomName(view)}, 내 차례${urgent ? ", 사람 손" : ""}`;
  const said = cardText(turn, (id) => app.agentById(id));
  const handoff = turn.turn.kind === "request" ? turn.turn.handoff : null;
  const drafts = handoff === null ? [] : draftOptions(handoff);
  // The draft shown with the request goes with every answer from this card (AP-D079).
  const { drafts: versions, refresh: refreshVersions } = useHandoffDrafts(handoff);
  const seen = handoff === null ? null : seenDraftFor(versions, handoff);
  const [details, setDetails] = useState(false);
  const detailsId = `request-more-${view.room.id}-${mode}`;

  if (current && mode === "column") {
    return (
      <section
        className="d-card"
        data-current="true"
        aria-label={`${label}, 오른쪽 방에서 보는 중`}
        aria-current="true"
      >
        <CardHead view={view} tile={tile} at={turn.turn.at} hand={null} />
        <p className="d-txt">
          <span className="d-spk">{speakerName}</span>
          {oneLine(said)}
        </p>
        <div className="d-acts">
          <span className="d-viewing">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              aria-hidden="true"
            >
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
            오른쪽 방에서 보는 중
          </span>
        </div>
      </section>
    );
  }
  return (
    <section className="d-card" data-hot={urgent ? "true" : undefined} aria-label={label}>
      <CardHead
        view={view}
        tile={tile}
        at={turn.turn.at}
        hand={hand}
        more={turn.more}
        state={page ? cardState(turn) : null}
      />
      {page ? (
        <div className="d-say">
          {speaker !== undefined ? (
            <Face agent={speaker} />
          ) : (
            <span className="d-face" aria-hidden="true">
              ·
            </span>
          )}
          <div className="d-st">
            <span className="d-who">
              <b>{speakerName}</b>
              {speaker !== undefined &&
                ` · ${roleLabel(speaker, view.room.projectId, (id) => app.projectName(id))}`}
            </span>
            <p className="d-txt d-txt-big">{oneLine(said)}</p>
          </div>
        </div>
      ) : (
        <p className="d-txt">
          <span className="d-spk">{speakerName}</span>
          {oneLine(said)}
        </p>
      )}
      {handoff !== null && <MovedNotice drafts={versions} />}
      {drafts.length > 0 && (
        <DraftPictures drafts={drafts} mode={mode} onOpen={() => setSheet(true)} />
      )}
      {details && handoff !== null && (
        <RequestDetails
          id={detailsId}
          handoff={handoff}
          drafts={versions}
          onTerminal={() => stream.openRoom(view.room.id, "terminal")}
        />
      )}
      <CardActions
        view={view}
        turn={turn}
        mode={mode}
        speakerName={speakerName}
        onSheet={() => setSheet(true)}
        drafts={drafts.length}
        seen={seen}
        onRefused={refreshVersions}
        details={
          handoff === null
            ? null
            : { open: details, id: detailsId, toggle: () => setDetails((value) => !value) }
        }
      />
      {sheet && handoff !== null && (
        <DraftSheet
          view={view}
          turn={turn}
          handoff={handoff}
          versions={versions}
          seen={seen}
          onRefused={refreshVersions}
          speakerName={speakerName}
          onClose={() => setSheet(false)}
        />
      )}
    </section>
  );
}

function CardHead({
  view,
  tile,
  at,
  hand,
  more = 0,
  state = null,
}: {
  readonly view: RoomView;
  readonly tile: { readonly glyph: string; readonly color: string };
  readonly at: string;
  readonly hand: string | null;
  readonly more?: number;
  readonly state?: string | null;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  return (
    <div className="d-ch">
      <span className="d-mt" style={{ background: tile.color }} aria-hidden="true">
        {tile.glyph}
      </span>
      <button className="d-ch-title" type="button" onClick={() => stream.openRoom(view.room.id)}>
        <b>
          {app.projectName(view.room.projectId)} · {roomName(view)}
        </b>
      </button>
      {state !== null && <span className="d-ch-state">· {state}</span>}
      {hand !== null && <span className="d-tag d-hand">{hand}</span>}
      {more > 0 && <span className="d-ch-more">그 밖에 {more}건</span>}
      <span className="d-time">{clock(at)}</span>
    </div>
  );
}

function cardState(turn: RoomTurn): string | null {
  switch (turn.turn.kind) {
    case "request": {
      const drafts = turn.turn.handoff.payload.options.filter(
        (option) => option.draftId !== undefined,
      );
      return drafts.length > 0 ? `시안 ${drafts.length}개 나옴` : null;
    }
    case "merge":
      return "변경을 합치려 해요";
    case "limit":
      return "작업자를 더 부르려 해요";
    case "exchanges":
      return "작업자끼리 주고받다 멈춤";
    case "report":
      return null;
  }
}

function cardText(
  turn: RoomTurn,
  agentById: (id: string | null) => AgentSession | undefined,
): string {
  switch (turn.turn.kind) {
    case "request":
      return turn.turn.handoff.payload.reason;
    case "merge":
      return `합칠까요? ${turn.turn.merge.note}`;
    case "limit":
      return `작업자를 하나 더 부르려 해요.${turn.turn.why === "" ? "" : ` ${turn.turn.why}`}`;
    case "exchanges":
      return `작업자끼리 ${ROOM_LIMITS.exchanges}번 주고받고 멈췄어요. 한마디 해 주시면 이어 가요.${
        turn.turn.talk === null
          ? ""
          : ` 마지막 말: ${agentById(turn.turn.talk.authorAgentSessionId)?.nameWord ?? ""} “${oneLine(turn.turn.talk.text)}”`
      }`;
    case "report":
      return turn.turn.talk.text;
  }
}

function roleLabel(
  agent: AgentSession,
  roomProjectId: string,
  projectName: (projectId: string | null) => string,
): string {
  const role = agent.role === "reviewer" ? "리뷰어" : "작업자";
  const own = agent.projectId === roomProjectId;
  return `${projectName(agent.projectId)} ${role}${own ? "" : " · 이 일에 함께"}`;
}

interface DraftOption {
  readonly label: string;
  readonly draftId: string;
  readonly recommended: boolean;
}

function draftOptions(handoff: Handoff): DraftOption[] {
  return handoff.payload.options.flatMap((option) =>
    option.draftId === undefined
      ? []
      : [
          {
            label: option.label,
            draftId: option.draftId,
            recommended: handoff.payload.recommendation.includes(option.label),
          },
        ],
  );
}

function DraftPictures({
  drafts,
  mode,
  onOpen,
}: {
  readonly drafts: readonly DraftOption[];
  readonly mode: "page" | "column" | "phone";
  readonly onOpen: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  if (mode === "page") {
    return (
      <div className="d-drs">
        {drafts.map((draft, index) => (
          <button key={draft.draftId} className="d-dr" type="button" onClick={onOpen}>
            <img
              className="d-pv"
              data-rec={draft.recommended ? "true" : undefined}
              src={app.api.draftPictureUrl(draft.draftId)}
              alt={`시안 ${index + 1}: ${draft.label}`}
              loading="lazy"
            />
            <span className="d-drl">
              <b>{index + 1}</b>
              {draft.label}
              {draft.recommended && <span className="d-warm">· 추천</span>}
            </span>
          </button>
        ))}
      </div>
    );
  }
  return (
    <button
      className="d-mini"
      type="button"
      aria-label={`시안 ${drafts.length}개 펼쳐 보기`}
      onClick={onOpen}
    >
      {drafts.map((draft, index) => (
        <img
          key={draft.draftId}
          className="d-mpv"
          data-rec={draft.recommended ? "true" : undefined}
          src={app.api.draftPictureUrl(draft.draftId)}
          alt={`시안 ${index + 1}`}
          loading="lazy"
        />
      ))}
    </button>
  );
}

/** What a card's buttons and input do, by why it is the person's turn. */
function CardActions({
  view,
  turn,
  mode,
  speakerName,
  drafts,
  onSheet,
  seen,
  onRefused,
  details,
}: {
  readonly view: RoomView;
  readonly turn: RoomTurn;
  readonly mode: "page" | "column" | "phone";
  readonly speakerName: string;
  readonly drafts: number;
  readonly onSheet: () => void;
  /** The draft shown with a request, sent as what the person saw (AP-D079). */
  readonly seen: string | null;
  /** A refused answer is usually a newer draft: read it again to show it. */
  readonly onRefused: () => void;
  /** A request's "자세히" (F3); null for other turns. */
  readonly details: {
    readonly open: boolean;
    readonly id: string;
    readonly toggle: () => void;
  } | null;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [text, setText] = useDraft(`card:${view.room.id}`);
  const [replying, setReplying] = useState(mode === "page");
  const run = (label: string, action: () => Promise<unknown>) =>
    stream.guard(() => {
      void app.act(label, action).then((done) => {
        if (!done) onRefused();
        stream.refreshRooms();
      });
    });
  const end = turn.here ? (
    <span className="d-end" data-here="true">
      카드에서 끝나요
    </span>
  ) : (
    <span className="d-end">방에서 해야 해요</span>
  );
  const chips: React.JSX.Element[] = [];
  let reply: ((words: string) => Promise<unknown>) | null = null;
  const item = turn.turn;
  switch (item.kind) {
    case "request": {
      const handoff = item.handoff;
      if (handoff.kind === "terminal-control") {
        chips.push(
          <button
            key="term"
            className="d-chip"
            data-variant="primary"
            type="button"
            onClick={() => stream.openRoom(view.room.id, "terminal")}
          >
            터미널 열기
          </button>,
        );
      } else {
        const options = handoff.payload.options;
        const shown =
          mode === "page"
            ? options
            : options
                .filter((option) => handoff.payload.recommendation.includes(option.label))
                .slice(0, 1);
        for (const option of shown) {
          const recommended = handoff.payload.recommendation.includes(option.label);
          const short =
            option.draftId !== undefined ? `${options.indexOf(option) + 1}로` : option.label;
          chips.push(
            <button
              key={option.label}
              className="d-chip"
              data-variant={options.length === 1 ? "primary" : recommended ? "rec" : undefined}
              type="button"
              disabled={stream.takingControl}
              onClick={() =>
                run(`${speakerName}에게 답했어요`, () =>
                  app.api.resolveHandoff(handoff.id, option.label, option.label, seen),
                )
              }
            >
              {short}
            </button>,
          );
        }
        if (options.length === 0 && handoff.kind !== "product-decision") {
          chips.push(
            <button
              key="done"
              className="d-chip"
              data-variant="primary"
              type="button"
              onClick={() =>
                run(`${speakerName}에게 알렸어요`, () =>
                  app.api.resolveHandoff(handoff.id, "했어요", null, seen),
                )
              }
            >
              했어요
            </button>,
          );
        }
        if (drafts > 0 && mode !== "page") {
          chips.push(
            <button key="sheet" className="d-chip" type="button" onClick={onSheet}>
              펼쳐 보기
            </button>,
          );
        }
        for (const attachment of handoff.payload.attachments ?? []) {
          if (attachment.kind !== "url") continue;
          chips.push(
            <a
              key={attachment.url}
              className="d-chip"
              href={attachment.url}
              target="_blank"
              rel="noreferrer noopener"
              onClick={(event) => {
                // A server on Naru's computer opens through the preview entrance, so the link
                // works from a phone or another network too (2026-12-11: a container address).
                if (!opensThroughEntrance(app.api, attachment.url)) return;
                event.preventDefault();
                void openAddressInTab(app.api, attachment.url);
              }}
            >
              {attachment.label ?? "열기"}
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                aria-hidden="true"
              >
                <path d="M7 17L17 7M9 7h8v8" />
              </svg>
            </a>,
          );
        }
      }
      if (details !== null) {
        chips.push(
          <button
            key="more"
            className="d-chip"
            type="button"
            aria-expanded={details.open}
            aria-controls={details.open ? details.id : undefined}
            onClick={details.toggle}
          >
            {details.open ? "접기" : "자세히"}
          </button>,
        );
      }
      reply = (words) => app.api.resolveHandoff(handoff.id, words, null, seen);
      break;
    }
    case "merge": {
      const merge = item.merge;
      chips.push(
        <button
          key="yes"
          className="d-chip"
          data-variant="primary"
          type="button"
          onClick={() =>
            run("합치기를 허락했어요", () => app.api.answerMerge(merge.id, "person", true))
          }
        >
          합쳐도 돼요
        </button>,
        <button
          key="no"
          className="d-chip"
          type="button"
          onClick={() =>
            run("합치기를 미뤘어요", () => app.api.answerMerge(merge.id, "person", false))
          }
        >
          아직
        </button>,
        <button
          key="changes"
          className="d-chip"
          type="button"
          onClick={() => stream.openRoom(view.room.id, "changes")}
        >
          변경 보기
        </button>,
      );
      if (merge.lead === null && mode === "page") {
        chips.push(
          <button
            key="lead"
            className="d-chip"
            type="button"
            onClick={() =>
              run("총괄 대신 허락했어요", () => app.api.answerMerge(merge.id, "lead", true))
            }
          >
            총괄 대신 허락
          </button>,
        );
      }
      if (turn.speaker !== null)
        reply = (words) => app.api.sayInRoom(view.room.id, [turn.speaker!], words);
      break;
    }
    case "limit":
      chips.push(
        <button
          key="allow"
          className="d-chip"
          data-variant="primary"
          type="button"
          onClick={() =>
            run("작업자 하나를 더 허락했어요", () => app.api.answerWorkerLimit(view.room.id, true))
          }
        >
          하나 더 허락
        </button>,
        <button
          key="deny"
          className="d-chip"
          type="button"
          onClick={() =>
            run("작업자를 더 부르지 않게 했어요", () =>
              app.api.answerWorkerLimit(view.room.id, false),
            )
          }
        >
          안 돼요
        </button>,
      );
      reply = (words) => app.api.sayInRoom(view.room.id, [item.by], words);
      break;
    case "exchanges":
      reply = (words) => app.api.sayInRoom(view.room.id, ["all"], words);
      break;
    case "report":
      if (turn.speaker !== null)
        reply = (words) => app.api.sayInRoom(view.room.id, [turn.speaker!], words);
      chips.push(
        <button
          key="room"
          className="d-chip"
          type="button"
          onClick={() => stream.openRoom(view.room.id)}
        >
          방에서 보기
        </button>,
      );
      break;
  }
  const to = item.kind === "exchanges" ? "모두" : speakerName;
  const placeholder = `${to}에게 답하기`;
  const send = (event: FormEvent) => {
    event.preventDefault();
    const words = text.trim();
    if (words === "" || reply === null) return;
    const answer = reply;
    stream.guard(() => {
      void app
        .act(`${to}에게 보냈어요`, () => answer(words))
        .then((done) => {
          if (done) setText("");
          else onRefused();
          stream.refreshRooms();
        });
    });
  };
  return (
    <form className="d-acts" onSubmit={send}>
      {chips}
      {reply !== null &&
        (replying ? (
          <>
            <label className="d-sr" htmlFor={`reply-${view.room.id}-${mode}`}>
              {placeholder}
            </label>
            <input
              id={`reply-${view.room.id}-${mode}`}
              className="d-inp"
              placeholder={placeholder}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </>
        ) : (
          <button className="d-chip" type="button" onClick={() => setReplying(true)}>
            답하기
          </button>
        ))}
      {end}
    </form>
  );
}

/** A phone's card opened as a sheet (시안 D 6번): drafts big, swiped, chosen there. */
function DraftSheet({
  view,
  turn,
  handoff,
  versions,
  seen,
  onRefused,
  speakerName,
  onClose,
}: {
  readonly view: RoomView;
  readonly turn: RoomTurn;
  readonly handoff: Handoff;
  readonly versions: HandoffDrafts | null;
  /** The draft shown with the request, sent as what the person saw (AP-D079). */
  readonly seen: string | null;
  readonly onRefused: () => void;
  readonly speakerName: string;
  readonly onClose: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const drafts = draftOptions(handoff);
  const start = Math.max(
    0,
    drafts.findIndex((draft) => draft.recommended),
  );
  const [index, setIndex] = useState(start);
  const [text, setText] = useDraft(`request:${handoff.id}`);
  const rail = useRef<HTMLDivElement | null>(null);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const speaker = turn.speaker === null ? undefined : app.agentById(turn.speaker);
  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) element.showModal();
    const slide = rail.current?.children[start] as HTMLElement | undefined;
    slide?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [start]);
  const choose = (draft: DraftOption) =>
    stream.guard(() => {
      void app
        .act(`${speakerName}에게 답했어요`, () =>
          app.api.resolveHandoff(handoff.id, draft.label, draft.label, seen),
        )
        .then((done) => {
          stream.refreshRooms();
          if (done) onClose();
          else onRefused();
        });
    });
  const shown = drafts[index];
  return (
    <dialog
      ref={dialog}
      className="d-sheet"
      aria-label={`${roomName(view)} 시안 펼침`}
      onClose={onClose}
    >
      <div className="d-grip" aria-hidden="true" />
      <div className="d-ch">
        <b>
          {app.projectName(view.room.projectId)} · {roomName(view)}
        </b>
        <span>{clock(turn.turn.at)}</span>
        <button className="d-icon d-touch" type="button" aria-label="닫고 줄기로" onClick={onClose}>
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
      </div>
      <div className="d-say">
        {speaker !== undefined && <Face agent={speaker} />}
        <div className="d-st">
          <span className="d-who">
            <b>{speakerName}</b>
          </span>
          <p className="d-txt">{oneLine(handoff.payload.reason)}</p>
        </div>
      </div>
      <MovedNotice drafts={versions} />
      <div
        ref={rail}
        className="d-carousel"
        onScroll={(event) => {
          const element = event.currentTarget;
          const next = Math.round(element.scrollLeft / Math.max(1, element.clientWidth * 0.8));
          if (next !== index && next >= 0 && next < drafts.length) setIndex(next);
        }}
      >
        {drafts.map((draft, position) => (
          <img
            key={draft.draftId}
            className="d-slide"
            data-on={position === index ? "true" : undefined}
            src={app.api.draftPictureUrl(draft.draftId)}
            alt={`시안 ${position + 1}: ${draft.label}`}
          />
        ))}
      </div>
      {shown !== undefined && (
        <div className="d-slide-meta">
          <b>
            {index + 1} / {drafts.length}
          </b>
          {shown.label}
          {shown.recommended && <span className="d-warm">· 추천</span>}
          <a
            className="d-faint-link"
            href={app.api.draftPictureUrl(shown.draftId)}
            target="_blank"
            rel="noreferrer noopener"
          >
            새 탭으로 ↗
          </a>
        </div>
      )}
      <div className="d-acts">
        {shown !== undefined && (
          <button
            className="d-chip"
            data-variant="primary"
            type="button"
            onClick={() => choose(shown)}
          >
            {index + 1}로 하기
          </button>
        )}
        {drafts.map((draft, position) =>
          position === index ? null : (
            <button
              key={draft.draftId}
              className="d-chip"
              type="button"
              onClick={() => choose(draft)}
            >
              {position + 1}로
            </button>
          ),
        )}
      </div>
      <form
        className="d-sheet-reply"
        onSubmit={(event) => {
          event.preventDefault();
          const words = text.trim();
          if (words === "") return;
          stream.guard(() => {
            void app
              .act(`${speakerName}에게 보냈어요`, () =>
                app.api.resolveHandoff(handoff.id, words, null, seen),
              )
              .then((done) => {
                stream.refreshRooms();
                if (done) onClose();
                else onRefused();
              });
          });
        }}
      >
        <label className="d-sr" htmlFor={`sheet-${handoff.id}`}>
          {speakerName}에게 답하기
        </label>
        <input
          id={`sheet-${handoff.id}`}
          placeholder={`${speakerName}에게 답하기`}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <SendButton />
      </form>
      <button
        className="d-faint-link d-center"
        type="button"
        onClick={() => stream.openRoom(view.room.id)}
      >
        여러 번 주고받을 거면 방으로 들어가기 ›
      </button>
    </dialog>
  );
}

/** Coding agents a room's first worker can run on; left unpicked, the project's own (AP-D094). */
const ROOM_RUNTIMES = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "antigravity", label: "Antigravity" },
] as const;

/** A new room's first words, for the project the person picks (AP-D087: the person's button). */
function NewRoom({ mode }: { readonly mode: "page" | "column" | "phone" }): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const [text, setText] = useDraft("new-room");
  const [busy, setBusy] = useState(false);
  const [runtime, setRuntime] = useState<"" | (typeof ROOM_RUNTIMES)[number]["value"]>("");
  const area = useRef<HTMLTextAreaElement | null>(null);
  const project = app.projects.find((each) => each.id === stream.newRoomProject) ?? app.projects[0];
  const picked = ROOM_RUNTIMES.find((each) => each.value === runtime);
  const send = (event: FormEvent) => {
    event.preventDefault();
    const words = text.trim();
    if (words === "" || project === undefined || busy) return;
    stream.guard(() => {
      setBusy(true);
      let opened: string | null = null;
      void app
        .act("새 일을 열었어요", async () => {
          opened = (
            await app.api.openRoom(project.id, words, undefined, picked?.value ?? undefined)
          ).room.id;
        })
        .then((done) => {
          setBusy(false);
          stream.refreshRooms();
          if (done) {
            setText("");
            if (opened !== null) stream.openRoom(opened);
          }
        });
    });
  };
  return (
    <form className="d-new" data-mode={mode} onSubmit={send}>
      <div className="d-new-box">
        <label className="d-project-pick">
          <span className="d-sr">새 일의 프로젝트</span>
          <select
            value={project?.id ?? ""}
            onChange={(event) => stream.setNewRoomProject(event.target.value)}
            aria-label={`새 일의 프로젝트: ${project?.name ?? ""}`}
          >
            {app.projects.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            aria-hidden="true"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </label>
        {/* Narrow boxes keep their room for the words; there the room's worker calls another. */}
        {mode === "page" && (
          <label className="d-project-pick" data-kind="runtime">
            <span className="d-sr">새 일의 작업자</span>
            <select
              value={runtime}
              onChange={(event) => setRuntime(event.target.value as typeof runtime)}
              aria-label={`새 일의 작업자: ${picked?.label ?? "프로젝트 기본"}`}
            >
              <option value="">기본 작업자</option>
              {ROOM_RUNTIMES.map((each) => (
                <option key={each.value} value={each.value}>
                  {each.label}
                </option>
              ))}
            </select>
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              aria-hidden="true"
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </label>
        )}
        <label className="d-sr" htmlFor={`newroom-${mode}`}>
          새 일
        </label>
        <textarea
          id={`newroom-${mode}`}
          ref={area}
          rows={1}
          placeholder={mode === "page" ? "새 일 · 그 프로젝트 작업자가 바로 받아요" : "새 일"}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            autosize(area.current, 6);
          }}
          onKeyDown={submitOnEnter}
        />
        {mode !== "column" && <SendButton busy={busy} />}
      </div>
    </form>
  );
}

/** The projects as a phone lists them: each one's place, and the way back to the old screen. */
function ProjectsMenu({ onClose }: { readonly onClose: () => void }): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  return (
    <nav className="d-projects-menu" aria-label="프로젝트">
      {app.projects.map((project) => {
        const tile = projectTile(project.id, app.projects);
        return (
          <button
            key={project.id}
            className="d-projects-item"
            type="button"
            onClick={() => {
              onClose();
              stream.openProject(project.id);
            }}
          >
            <span className="d-tile" style={{ background: tile.color }} aria-hidden="true">
              {tile.glyph}
            </span>
            {project.name}
          </button>
        );
      })}
      <button className="d-projects-item d-faint" type="button" onClick={stream.onLeave}>
        옛 화면으로
      </button>
    </nav>
  );
}

export function Face({
  agent,
  small = false,
}: {
  readonly agent: AgentSession;
  readonly small?: boolean;
}): React.JSX.Element {
  const app = useAgentApp();
  const identity = app.identity(agent);
  const letter = (agent.nameWord ?? identity.glyph)[0]?.toUpperCase() ?? identity.glyph;
  return (
    <span
      className="d-face"
      data-size={small ? "xs" : undefined}
      style={{ background: identity.color }}
      aria-hidden="true"
    >
      {letter}
    </span>
  );
}

export function SendButton({
  busy = false,
  label = "보내기",
}: {
  readonly busy?: boolean;
  readonly label?: string;
}): React.JSX.Element {
  return (
    <button
      className="d-send"
      type="submit"
      aria-label={label}
      aria-busy={busy ? "true" : undefined}
      disabled={busy}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        aria-hidden="true"
      >
        <path d="M12 19V5M5 12l7-7 7 7" />
      </svg>
    </button>
  );
}

export function Brand(): React.JSX.Element {
  return (
    <svg className="d-brand" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M5 19c3-1 4-4 4-8s3-6 6-6c2 0 4 1 4 3-3 0-5 2-5 5s-2 6-6 6H5z"
        fill="var(--d-accent)"
      />
    </svg>
  );
}
