import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RoomView } from "@naru/contracts/naru-agent/v1/room";
import { AgentAppContext } from "./agent-context";
import { useAgentData } from "./agent-data";
import { useMedia } from "./agent-dom";
import type { NaruApi, WorkPreviewView } from "./api";
import { NextScreenContext, type NextScreen } from "./next-context";
import { PlaceScreen } from "./PlaceScreen";
import { useReadingHistory } from "./conversation-reading";
import { WorktreeMap } from "./WorktreeMap";
import { RoomScreen } from "./RoomScreen";
import {
  StreamContext,
  type StreamScreen,
  type StreamTerminal,
  type WorkTab,
} from "./stream-context";
import { projectTile, roomTurn, type RoomTurn } from "./stream-model";
import { Brand, StreamColumn } from "./StreamCards";
import "./agent-app.css";
import "./stream-app.css";

const PHONE = "(max-width: 760px)";
const CONTROL_WAIT_MS = 8_000;
const ROOMS_POLL_MS = 3_000;
const PREVIEW_POLL_MS = 5_000;

type View =
  | { readonly kind: "stream" }
  | {
      readonly kind: "room";
      readonly roomId: string;
      readonly tab: WorkTab | null;
      readonly targetId: string | null;
      readonly at: number;
    }
  | { readonly kind: "project"; readonly projectId: string };

interface StreamAppProps {
  readonly api: NaruApi;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly currentProjectId: string;
  readonly mutationAllowed: boolean;
  readonly onTakeControl: () => void;
  readonly terminal: StreamTerminal;
  /** A Pane opens in the workspace of the old screen. */
  readonly onOpenPane: (paneId: string, projectId: string | null) => void;
  readonly onLeave: () => void;
  /** Jobs given before rooms open on the new screen C, where they go on as they were. */
  readonly onOpenNext: () => void;
}

/**
 * The stream and rooms (시안 D, AP-D092), chosen per device: a stream of the person's turns across
 * rooms, a room per piece of work where they talk with its workers, and each project's place where
 * they ask its orchestrator about now.
 */
export default function StreamApp(props: StreamAppProps): React.JSX.Element {
  const { api, projects, currentProjectId, mutationAllowed, onTakeControl } = props;
  const data = useAgentData({ api, projects, currentProjectId, mutationAllowed });
  const phone = useMedia(PHONE);
  const history = useReadingHistory();
  const [view, setView] = useState<View>({ kind: "stream" });
  const [branches, setBranches] = useState<{
    projectId: string | undefined;
    workProjectId: string | undefined;
  } | null>(null);
  const openBranches = useCallback(
    (projectId?: string, workProjectId?: string) => setBranches({ projectId, workProjectId }),
    [],
  );
  const [newRoomProject, setNewRoomProject] = useState(currentProjectId);

  // A press made while another screen controls Naru runs here once this device has control.
  const pending = useRef<(() => void) | null>(null);
  const [takingControl, setTakingControl] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const guard = useCallback(
    (run: () => void) => {
      if (mutationAllowed) {
        run();
        return;
      }
      pending.current = run;
      setTakingControl(true);
      onTakeControl();
    },
    [mutationAllowed, onTakeControl],
  );
  useEffect(() => {
    if (!mutationAllowed || pending.current === null) return;
    const run = pending.current;
    pending.current = null;
    setTakingControl(false);
    run();
  }, [mutationAllowed]);
  useEffect(() => {
    if (!takingControl) return;
    const timer = window.setTimeout(() => {
      if (pending.current === null) return;
      pending.current = null;
      setTakingControl(false);
      setNotice("이 기기로 제어를 가져오지 못했어요. 다시 눌러 주세요.");
    }, CONTROL_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [takingControl]);

  // A failure stays until dismissed; a success shows briefly.
  const [seenError, setSeenError] = useState(data.error);
  const [seenStatus, setSeenStatus] = useState(data.status);
  const [toast, setToast] = useState<string | null>(null);
  if (data.error !== seenError) {
    setSeenError(data.error);
    if (data.error !== null) setNotice(data.error);
  }
  if (data.status !== seenStatus) {
    setSeenStatus(data.status);
    if (data.status !== "" && data.status !== data.error) setToast(data.status);
  }
  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => setToast(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Rooms with their last words, read again while the screen is open.
  const [rooms, setRooms] = useState<readonly RoomView[] | null>(null);
  const [roomReads, setRoomReads] = useState(0);
  const refreshRooms = useCallback(() => setRoomReads((count) => count + 1), []);
  useEffect(() => {
    let live = true;
    const read = () =>
      void api.rooms().then(
        (result) => live && setRooms(result.rooms),
        () => undefined,
      );
    read();
    const timer = window.setInterval(read, ROOMS_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [api, roomReads]);

  // Work places' previews for a room's preview tab and the end-of-job sheet.
  const [previews, setPreviews] = useState<readonly WorkPreviewView[]>([]);
  const [previewReads, setPreviewReads] = useState(0);
  const refreshPreviews = useCallback(() => setPreviewReads((count) => count + 1), []);
  const needsPreviews =
    view.kind === "room" || (view.kind === "stream" && (rooms?.length ?? 0) > 0);
  useEffect(() => {
    if (!needsPreviews) return;
    let live = true;
    const read = () =>
      void api.previews().then(
        (result) => live && setPreviews(result.previews),
        () => undefined,
      );
    read();
    const timer = window.setInterval(read, PREVIEW_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [api, needsPreviews, previewReads]);

  const openStream = useCallback((projectId?: string) => {
    if (projectId !== undefined) setNewRoomProject(projectId);
    setView({ kind: "stream" });
  }, []);
  const openRoom = useCallback((roomId: string, tab?: WorkTab, targetId?: string) => {
    setBranches(null);
    setView({ kind: "room", roomId, tab: tab ?? null, targetId: targetId ?? null, at: Date.now() });
  }, []);
  const openProject = useCallback((projectId: string) => {
    setView({ kind: "project", projectId });
  }, []);

  const context = data.context({
    openChat: () => undefined,
    openFlow: () => undefined,
    openDecision: () => setView({ kind: "stream" }),
    openJob: (job) => openRoom(job.goal.id),
    openPane: props.onOpenPane,
    openConversation: (goalId) => openRoom(goalId),
  });
  const approvalCount = context?.inbox.filter((item) => item.kind === "approval").length ?? 0;
  const working = context?.working;
  const turns = useMemo(() => {
    const map = new Map<string, RoomTurn | null>();
    for (const room of rooms ?? []) {
      map.set(
        room.room.id,
        roomTurn(room, (id) => working?.has(id) ?? false),
      );
    }
    return map;
  }, [rooms, working]);

  const screen = useMemo<StreamScreen>(
    () => ({
      rooms: rooms ?? [],
      turns,
      guard,
      takingControl,
      openStream,
      openRoom,
      openProject,
      openBranches,
      history,
      mapOpen: branches !== null,
      currentRoomId: view.kind === "room" ? view.roomId : null,
      refreshRooms,
      newRoomProject,
      setNewRoomProject,
      phone,
      terminal: props.terminal,
      onOpenPane: props.onOpenPane,
      onOpenNext: props.onOpenNext,
      onLeave: props.onLeave,
    }),
    [
      guard,
      newRoomProject,
      openBranches,
      branches,
      history,
      openProject,
      openRoom,
      openStream,
      phone,
      props.onLeave,
      props.onOpenNext,
      props.onOpenPane,
      props.terminal,
      refreshRooms,
      rooms,
      takingControl,
      turns,
      view,
    ],
  );
  // The end-of-job sheet (AP-D081) is shared with the new screen C.
  const nextScreen = useMemo<NextScreen>(
    () => ({
      guard,
      takingControl,
      openJob: (goalId: string) => openRoom(goalId),
      openThread: () => undefined,
      threadAgentId: null,
      openWork: (goalId: string) => openRoom(goalId, "preview"),
      workGoalId: null,
      previews,
      refreshPreviews,
    }),
    [guard, openRoom, previews, refreshPreviews, takingControl],
  );

  if (context === null || rooms === null) {
    return (
      <div className="d" data-loading="true">
        <p className="d-empty" role="status">
          {data.error ?? "불러오는 중…"}
        </p>
      </div>
    );
  }
  const myTurns =
    [...turns.values()].reduce(
      (n, turn) => n + (turn === null || turn.turn.kind === "report" ? 0 : turn.more + 1),
      0,
    ) + approvalCount;
  return (
    <AgentAppContext.Provider value={context}>
      <NextScreenContext.Provider value={nextScreen}>
        <StreamContext.Provider value={screen}>
          <div className="d" data-view={view.kind} data-phone={phone ? "true" : undefined}>
            {!phone && (
              <Rail
                view={view}
                turns={myTurns}
                projects={projects}
                onStream={() => openStream()}
                onProject={openProject}
                onLeave={props.onLeave}
              />
            )}
            {notice !== null && (
              <p className="d-notice" role="alert">
                {notice}{" "}
                <button className="d-link" type="button" onClick={() => setNotice(null)}>
                  닫기
                </button>
              </p>
            )}
            {view.kind === "stream" && (
              <main className="d-main d-stream-page">
                <StreamColumn mode={phone ? "phone" : "page"} />
              </main>
            )}
            {view.kind === "room" && (
              <RoomScreen
                key={`${view.roomId}:${view.at}`}
                roomId={view.roomId}
                tab={view.tab}
                targetId={view.targetId}
              />
            )}
            {view.kind === "project" && (
              <PlaceScreen key={view.projectId} projectId={view.projectId} />
            )}
            {branches && <WorktreeMap initial={branches} close={() => setBranches(null)} />}
            {toast !== null && (
              <p className="d-toast" role="status">
                {toast}
              </p>
            )}
          </div>
        </StreamContext.Provider>
      </NextScreenContext.Provider>
    </AgentAppContext.Provider>
  );
}

/** The left rail (시안 D): the stream with how many turns wait, then each project's place. */
function Rail({
  view,
  turns,
  projects,
  onStream,
  onProject,
  onLeave,
}: {
  readonly view: View;
  readonly turns: number;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly onStream: () => void;
  readonly onProject: (projectId: string) => void;
  readonly onLeave: () => void;
}): React.JSX.Element {
  const streamOn = view.kind !== "project";
  return (
    <nav className="d-rail" aria-label="자리">
      <Brand />
      <button
        className="d-rl"
        type="button"
        data-on={streamOn ? "true" : undefined}
        aria-current={view.kind === "stream" ? "page" : undefined}
        onClick={onStream}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="16" height="5" rx="1.5" />
          <rect x="4" y="11" width="16" height="5" rx="1.5" />
          <path d="M6 20h12" />
        </svg>
        줄기
        {turns > 0 && <span className="d-rbadge">{turns}</span>}
      </button>
      <span className="d-sep" aria-hidden="true" />
      {projects.map((project) => {
        const tile = projectTile(project.id, projects);
        const on = view.kind === "project" && view.projectId === project.id;
        return (
          <button
            key={project.id}
            className="d-rl"
            type="button"
            data-on={on ? "true" : undefined}
            aria-current={on ? "page" : undefined}
            onClick={() => onProject(project.id)}
          >
            <span className="d-tile" style={{ background: tile.color }} aria-hidden="true">
              {tile.glyph}
            </span>
            <span className="d-rl-name">{project.name}</span>
          </button>
        );
      })}
      <span className="d-rail-gap" />
      <button className="d-rl d-rl-leave" type="button" onClick={onLeave}>
        옛 화면으로
      </button>
    </nav>
  );
}
