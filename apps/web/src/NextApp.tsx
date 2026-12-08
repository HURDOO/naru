import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentAppContext, useAgentApp } from "./agent-context";
import { messageOf, useAgentData } from "./agent-data";
import { autosize, submitOnEnter, useMedia } from "./agent-dom";
import { isLive, projectOrchestrator, type InboxItem } from "./agent-model";
import { PaneConversation } from "./AgentChat";
import type { NaruApi, WorkPreviewView } from "./api";
import { currentAppBasePath } from "./app-base-path";
import { useConversationMapData } from "./conversation-map";
import { AskItem, Face } from "./NextAsks";
import { useSpeaker } from "./next-speaker";
import {
  browserStorage,
  readOpenJob,
  readSeenWords,
  writeOpenJob,
  writeSeenWords,
} from "./next-choice";
import { NextScreenContext, type NextScreen, useNextScreen } from "./next-context";
import { Arrow, Chevron, NextJob } from "./NextConversation";
import {
  itemJob,
  jobTitle,
  latestJobWords,
  listEntries,
  oneLine,
  seeJobWords,
  startingJob,
  unseenJobWords,
  type JobWord,
  type ListEntry,
  type SeenWords,
} from "./next-model";
import { WorkPlace } from "./NextWork";
import "./agent-app.css";
import "./next-app.css";

const NARROW = "(max-width: 760px)";
const CONTROL_WAIT_MS = 8_000;

type View =
  | { readonly kind: "waiting" }
  | { readonly kind: "job"; readonly goalId: string }
  | { readonly kind: "new" };

/** What opens beside the conversation: a worker's thread or the job's work place. */
type Side =
  | { readonly kind: "thread"; readonly agentId: string }
  | { readonly kind: "work"; readonly goalId: string; readonly focus: string | null };

const PREVIEW_POLL_MS = 5_000;

interface NextAppProps {
  readonly api: NaruApi;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly currentProjectId: string;
  /** Changes need this device to control Naru (AP-D005 first layer). */
  readonly mutationAllowed: boolean;
  /** Asks to control Naru from this device; `mutationAllowed` turns true once it does. */
  readonly onTakeControl: () => void;
  /** A Pane opens in the workspace of the old screen. */
  readonly onOpenPane: (paneId: string, projectId: string | null) => void;
  readonly onLeave: () => void;
}

/**
 * The new screen (시안 C, opt-in): one list of conversations, 나를 기다림, a job as one
 * conversation with a place per worker, and a worker's live thread beside it.
 */
export default function NextApp(props: NextAppProps): React.JSX.Element {
  const { api, projects, currentProjectId, mutationAllowed, onTakeControl, onOpenPane } = props;
  const data = useAgentData({ api, projects, currentProjectId, mutationAllowed });
  const narrow = useMedia(NARROW);
  const [view, setView] = useState<View | null>(null);
  const [side, setSide] = useState<Side | null>(null);
  const threadAgentId = side?.kind === "thread" ? side.agentId : null;
  const workGoalId = side?.kind === "work" ? side.goalId : null;
  // On a phone the side takes the screen ("thread"), the job its own ("main").
  const [screen, setScreen] = useState<"list" | "main" | "thread">("list");
  const storage = useMemo(() => browserStorage(), []);
  const basePath = useMemo(() => {
    try {
      return currentAppBasePath();
    } catch {
      return "/";
    }
  }, []);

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

  // A failure stays until dismissed (the board's next read would clear it); a success shows briefly.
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

  const openJob = useCallback((goalId: string) => {
    setView({ kind: "job", goalId });
    setSide(null);
    setScreen("main");
  }, []);
  const openThread = useCallback((agentSessionId: string) => {
    setSide({ kind: "thread", agentId: agentSessionId });
    setScreen("thread");
  }, []);
  const openWork = useCallback((goalId: string, workProjectId?: string) => {
    setSide({ kind: "work", goalId, focus: workProjectId ?? null });
    setScreen("thread");
  }, []);

  // Every work place's preview (AP-D073), read again while a job is on screen.
  const [previews, setPreviews] = useState<readonly WorkPreviewView[]>([]);
  const [previewReads, setPreviewReads] = useState(0);
  const refreshPreviews = useCallback(() => setPreviewReads((count) => count + 1), []);
  const onJob = view?.kind === "job";
  useEffect(() => {
    if (!onJob) return;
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
  }, [api, onJob, previewReads]);
  const context = data.context({
    openChat: openThread,
    openFlow: () => undefined,
    openDecision: () => {
      setView({ kind: "waiting" });
      setScreen("main");
    },
    openJob: (job) => openJob(job.goal.id),
    openPane: onOpenPane,
    openConversation: openJob,
  });
  const screenValue = useMemo<NextScreen>(
    () => ({
      guard,
      takingControl,
      openJob,
      openThread,
      threadAgentId,
      openWork,
      workGoalId,
      previews,
      refreshPreviews,
    }),
    [
      guard,
      openJob,
      openThread,
      openWork,
      previews,
      refreshPreviews,
      takingControl,
      threadAgentId,
      workGoalId,
    ],
  );

  // The first screen: what waits, else the job this device had open, else the open job the
  // person spoke in last (jobs come newest first), else a new one.
  const chosen: View | null =
    view ??
    (context === null
      ? null
      : context.inbox.length > 0
        ? { kind: "waiting" }
        : (() => {
            const goalId = startingJob(context.jobs, readOpenJob(basePath, storage));
            return goalId === null ? { kind: "new" } : { kind: "job", goalId };
          })());
  // A job the screen opened on stays open: the list reordering must never swap the conversation,
  // and its composer, under the person.
  if (view === null && chosen?.kind === "job") setView(chosen);
  useEffect(() => {
    if (view?.kind === "job") writeOpenJob(basePath, view.goalId, storage);
  }, [basePath, storage, view]);

  // New words in other jobs (AP-D085): what this device saw, kept per Naru app.
  const [seen, setSeen] = useState<SeenWords | null>(() => readSeenWords(basePath, storage));
  const events = context?.events;
  const words = useMemo(() => latestJobWords(events ?? []), [events]);
  // The job the person reads now; on a phone the list covers it.
  const reading = chosen?.kind === "job" && !(narrow && screen === "list") ? chosen.goalId : null;
  const readingSeq = reading === null ? null : (words.get(reading)?.seq ?? null);
  // The first time on this device, what was said before is not news; what the person reads is
  // seen as it comes. Both settle during this render, as the board's notices above do.
  if (seen === null && context !== null) {
    setSeen({ since: events?.at(-1)?.seq ?? 0, jobs: {} });
  } else if (seen !== null && reading !== null && readingSeq !== null) {
    const next = seeJobWords(seen, reading, readingSeq);
    if (next !== seen) setSeen(next);
  }
  useEffect(() => {
    if (seen !== null) writeSeenWords(basePath, seen, storage);
  }, [basePath, seen, storage]);
  const unseen = useMemo(
    () =>
      seen === null
        ? []
        : unseenJobWords(words, seen, reading).filter((word) =>
            context?.jobs.some((job) => job.goal.id === word.goalId),
          ),
    [context?.jobs, reading, seen, words],
  );
  const fresh = useMemo(() => new Set(unseen.map((word) => word.goalId)), [unseen]);

  if (context === null || chosen === null) {
    return (
      <div className="nx" data-loading="true">
        <p className="nx-empty" role="status">
          {data.error ?? "불러오는 중…"}
        </p>
      </div>
    );
  }
  const threadAgent = threadAgentId === null ? undefined : context.agentById(threadAgentId);
  const workJob =
    workGoalId === null ? undefined : context.jobs.find((job) => job.goal.id === workGoalId);
  const sideOpen = threadAgent !== undefined || workJob !== undefined;
  const closeSide = () => {
    setSide(null);
    setScreen("main");
  };
  return (
    <AgentAppContext.Provider value={context}>
      <NextScreenContext.Provider value={screenValue}>
        <div
          className="nx"
          data-thread={sideOpen ? "open" : undefined}
          data-side={workJob !== undefined ? "work" : undefined}
          data-screen={narrow ? (screen === "thread" && !sideOpen ? "main" : screen) : undefined}
        >
          <Sidebar
            view={chosen}
            fresh={fresh}
            onView={(next) => {
              setView(next);
              setSide(null);
              setScreen("main");
            }}
            onLeave={props.onLeave}
          />
          <main className="nx-main">
            {notice !== null && (
              <p className="nx-notice" role="alert" style={{ margin: "12px 20px 0" }}>
                {notice}{" "}
                <button className="nx-link" type="button" onClick={() => setNotice(null)}>
                  닫기
                </button>
              </p>
            )}
            {unseen[0] !== undefined && seen !== null && (
              <NewWords
                word={unseen[0]}
                more={unseen.length - 1}
                onOpen={openJob}
                onDismiss={(word) => setSeen(seeJobWords(seen, word.goalId, word.seq))}
              />
            )}
            {chosen.kind === "waiting" ? (
              <Waiting onBack={() => setScreen("list")} />
            ) : chosen.kind === "job" ? (
              <NextJob
                key={chosen.goalId}
                goalId={chosen.goalId}
                onBack={() => setScreen("list")}
              />
            ) : (
              <NewJob onBack={() => setScreen("list")} />
            )}
          </main>
          {threadAgent !== undefined && <Thread key={threadAgent.id} onClose={closeSide} />}
          {workJob !== undefined && side?.kind === "work" && (
            <WorkPlace
              key={`${workJob.goal.id}:${side.focus ?? ""}`}
              job={workJob}
              focus={side.focus}
              onClose={closeSide}
            />
          )}
          {toast !== null && (
            <p className="nx-toast" role="status">
              {toast}
            </p>
          )}
        </div>
      </NextScreenContext.Provider>
    </AgentAppContext.Provider>
  );
}

/**
 * One line over what the person reads when an agent said something in another job (AP-D085):
 * which job, who, and the first line of it, with a way there. Naru does not judge the words.
 */
function NewWords({
  word,
  more,
  onOpen,
  onDismiss,
}: {
  readonly word: JobWord;
  /** Other jobs with new words besides this one. */
  readonly more: number;
  readonly onOpen: (goalId: string) => void;
  readonly onDismiss: (word: JobWord) => void;
}): React.JSX.Element | null {
  const app = useAgentApp();
  const speaker = useSpeaker();
  const job = app.jobs.find((each) => each.goal.id === word.goalId);
  const { goalId, kind, messageId, seq } = word;
  const key = `${goalId}:${seq}`;
  // The words themselves come with the job's conversation, read once per new word.
  const [line, setLine] = useState<{ readonly key: string; readonly text: string } | null>(null);
  useEffect(() => {
    let live = true;
    void app.api.jobConversation(goalId).then(
      (conversation) => {
        const text =
          kind === "message"
            ? conversation.messages.find((message) => message.id === messageId)?.text
            : conversation.reports?.at(-1)?.summary;
        if (live && text !== undefined) setLine({ key, text: oneLine(text) });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [app.api, goalId, key, kind, messageId]);
  if (job === undefined) return null;
  const who = speaker(app.agentById(word.agentSessionId)).name;
  const said = line?.key === key ? line.text : null;
  return (
    <div className="nx-fresh" role="status">
      <p className="nx-fresh-text">
        <b>다른 일에 새 말{more > 0 ? ` 외 ${more}건` : ""}</b>
        <span>
          {jobTitle(job)} · {who}
          {kind === "report" ? " · 결과 보고" : ""}
          {said === null ? "" : ` · ${said}`}
        </span>
      </p>
      <button className="nx-chip" type="button" onClick={() => onOpen(goalId)}>
        열기
      </button>
      <button
        className="nx-icon"
        type="button"
        aria-label="새 말 알림 닫기"
        onClick={() => onDismiss(word)}
      >
        <Close />
      </button>
    </div>
  );
}

function Sidebar({
  view,
  fresh,
  onView,
  onLeave,
}: {
  readonly view: View;
  /** Jobs with words this device has not seen (AP-D085). */
  readonly fresh: ReadonlySet<string>;
  readonly onView: (view: View) => void;
  readonly onLeave: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const map = useConversationMapData(app.api);
  const entries = useMemo(
    () =>
      listEntries({
        jobs: app.jobs,
        inbox: app.inbox,
        working: app.working,
        panes: map.panes,
        fresh,
        agentById: (id) => app.agentById(id),
      }),
    [app, fresh, map.panes],
  );
  const groups = useMemo(() => {
    const byProject = new Map<string | null, ListEntry[]>();
    for (const entry of entries) {
      const list = byProject.get(entry.projectId) ?? [];
      // Finished jobs stay reachable without crowding: the three newest per project.
      if (entry.state === "done" && list.filter((each) => each.state === "done").length >= 3) {
        continue;
      }
      list.push(entry);
      byProject.set(entry.projectId, list);
    }
    return [...byProject.entries()];
  }, [entries]);
  return (
    <nav className="nx-side" aria-label="대화 목록">
      <div className="nx-brand">
        <span className="nx-brand-mark" aria-hidden="true" />
        Naru
      </div>
      <button
        className="nx-row"
        type="button"
        aria-current={view.kind === "waiting" ? "page" : undefined}
        onClick={() => onView({ kind: "waiting" })}
      >
        <Clock />
        <span className="nx-row-text">
          <span>나를 기다림</span>
        </span>
        {app.inbox.length > 0 && <span className="nx-count">{app.inbox.length}</span>}
      </button>
      <button
        className="nx-button"
        type="button"
        style={{ margin: "8px 0 4px" }}
        aria-current={view.kind === "new" ? "page" : undefined}
        onClick={() => onView({ kind: "new" })}
      >
        <Plus /> 새 일 맡기기
      </button>
      {groups.map(([projectId, list]) => (
        <div key={projectId ?? "global"} role="group" aria-label={app.projectName(projectId)}>
          <div className="nx-group">{app.projectName(projectId)}</div>
          {list.map((entry) => (
            <button
              key={`${entry.kind}:${entry.id}`}
              className="nx-row"
              type="button"
              data-state={entry.state}
              aria-current={view.kind === "job" && view.goalId === entry.id ? "page" : undefined}
              title={entry.kind === "pane" ? "작업공간에서 열려요" : undefined}
              onClick={() => {
                if (entry.kind === "job") onView({ kind: "job", goalId: entry.id });
                else app.openPane(entry.id, entry.projectId);
              }}
            >
              {entry.kind === "job" ? <Branch /> : <Terminal />}
              <span className="nx-row-text">
                <span>{entry.title}</span>
                {entry.sub !== null && <small>{entry.sub}</small>}
              </span>
              {entry.fresh && <span className="nx-new">새 말</span>}
              <span
                className="nx-dot"
                data-state={entry.state}
                aria-label={stateWord(entry.state)}
              />
            </button>
          ))}
        </div>
      ))}
      <div className="nx-side-foot">
        <button className="nx-row" type="button" onClick={onLeave}>
          <Back />
          <span className="nx-row-text">
            <span>옛 화면으로</span>
            <small>관제실 · 작업공간 · 설정</small>
          </span>
        </button>
      </div>
    </nav>
  );
}

function stateWord(state: ListEntry["state"]): string {
  switch (state) {
    case "waiting":
      return "나를 기다림";
    case "working":
      return "일하는 중";
    case "idle":
      return "쉬는 중";
    case "done":
      return "끝남";
    case "stopped":
      return "멈춤";
  }
}

function Waiting({ onBack }: { readonly onBack: () => void }): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const speaker = useSpeaker();
  const groups = useMemo(() => {
    const byJob = new Map<string, InboxItem[]>();
    for (const item of app.inbox) {
      const key = itemJob(item, app.jobs) ?? `project:${item.projectId ?? "global"}`;
      byJob.set(key, [...(byJob.get(key) ?? []), item]);
    }
    return [...byJob.entries()];
  }, [app.inbox, app.jobs]);
  return (
    <>
      <header className="nx-head">
        <button className="nx-icon nx-back" type="button" aria-label="목록으로" onClick={onBack}>
          <Chevron />
        </button>
        <div className="nx-head-text">
          <h1>나를 기다림</h1>
          <p>{app.inbox.length === 0 ? "지금은 없어요" : `${app.inbox.length}건 · 오래된 순`}</p>
        </div>
      </header>
      <div className="nx-scroll">
        <div className="nx-column">
          {groups.length === 0 && <p className="nx-empty">지금은 기다리는 게 없어요.</p>}
          {groups.map(([key, items]) => {
            const job = app.jobs.find((each) => each.goal.id === key);
            return (
              <section key={key} aria-label={job === undefined ? "기타" : jobTitle(job)}>
                <p className="nx-section-title">
                  {job === undefined ? app.projectName(items[0]!.projectId) : jobTitle(job)}
                  {job !== undefined && ` · ${app.projectName(items[0]!.projectId)}`}
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
                  {items.map((item) => {
                    const who =
                      item.kind === "approval"
                        ? item.agent
                        : item.kind === "handoff"
                          ? item.requester
                          : item.kind === "contract" || item.kind === "stall"
                            ? item.orchestrator
                            : undefined;
                    return (
                      <div className="nx-item" key={item.key}>
                        {who !== undefined && (
                          <p className="nx-name">
                            <Face agent={who} size="small" />
                            <b>{speaker(who).name}</b>
                          </p>
                        )}
                        <AskItem item={item} />
                        {job !== undefined && (
                          <div className="nx-item-foot">
                            <button
                              className="nx-link"
                              type="button"
                              onClick={() => next.openJob(job.goal.id)}
                            >
                              대화에서 보기 ›
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}

function NewJob({ onBack }: { readonly onBack: () => void }): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const [projectId, setProjectId] = useState(app.currentProjectId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement | null>(null);
  const project = app.board.projects.find((each) => each.projectId === projectId);
  const lead = project === undefined ? undefined : projectOrchestrator(project);
  return (
    <>
      <header className="nx-head">
        <button className="nx-icon nx-back" type="button" aria-label="목록으로" onClick={onBack}>
          <Chevron />
        </button>
        <div className="nx-head-text">
          <h1>새 일 맡기기</h1>
          <p>받은 총괄이 이해한 것과 계획을 이 대화에 먼저 보여 줘요</p>
        </div>
      </header>
      <div className="nx-scroll">
        <div className="nx-column" style={{ maxWidth: 640, paddingTop: 40 }}>
          <form
            className="nx-item"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              const goal = text.trim();
              if (goal === "" || busy) return;
              next.guard(() => {
                setBusy(true);
                let given: string | null = null;
                void app
                  .act(`${app.projectName(projectId)}에 맡겼어요.`, async () => {
                    if (lead === undefined) {
                      await app.api.createManagedAgent({
                        projectId,
                        role: "project-orchestrator",
                        runtime: "claude",
                      });
                    } else if (!isLive(lead)) {
                      await app.api.launchAgent(lead.id);
                    }
                    given = (await app.api.createInstruction({ kind: "project", projectId }, goal))
                      .id;
                  })
                  .then((done) => {
                    setBusy(false);
                    if (!done || given === null) return;
                    setText("");
                    next.openJob(given);
                  })
                  .catch((failure: unknown) => {
                    setBusy(false);
                    window.console.warn(messageOf(failure));
                  });
              });
            }}
          >
            <label className="nx-name" htmlFor="nx-new-project">
              프로젝트
            </label>
            <select
              id="nx-new-project"
              className="nx-field"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {app.projects.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
            <label className="nx-name" htmlFor="nx-new-goal">
              맡길 일
            </label>
            <textarea
              id="nx-new-goal"
              ref={input}
              className="nx-field"
              rows={3}
              value={text}
              placeholder="예: 로그인을 passkey로 바꿔 줘. 계획을 먼저 보여 줘."
              onChange={(event) => {
                setText(event.target.value);
                autosize(event.target);
              }}
              onKeyDown={submitOnEnter}
            />
            <div className="nx-item-foot">
              <span>
                {lead === undefined ? "이 프로젝트의 총괄을 새로 켜요" : `받는 사람: 총괄`}
              </span>
              <button
                className="nx-button"
                data-variant="primary"
                type="submit"
                style={{ marginLeft: "auto" }}
                aria-busy={busy}
                disabled={text.trim() === "" || busy}
              >
                {busy ? "맡기는 중…" : "맡기기"} <Arrow />
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}

/** A worker's own conversation beside the job, live (시안 C1's right side). */
function Thread({ onClose }: { readonly onClose: () => void }): React.JSX.Element | null {
  const app = useAgentApp();
  const next = useNextScreen();
  const speaker = useSpeaker();
  const agent = app.agentById(next.threadAgentId);
  if (agent === undefined) return null;
  const task = app.board.projects
    .flatMap((project) => project.tasks)
    .find((each) => each.id === agent.taskId);
  return (
    <aside className="nx-thread" aria-label={`${speaker(agent).name} 스레드`}>
      <header className="nx-head">
        <button className="nx-icon nx-back" type="button" aria-label="대화로" onClick={onClose}>
          <Chevron />
        </button>
        <Face agent={agent} size="small" />
        <div className="nx-head-text">
          <h1>
            {speaker(agent).name}
            {task === undefined ? "" : ` · ${task.title}`}
          </h1>
        </div>
        <button className="nx-icon" type="button" aria-label="스레드 닫기" onClick={onClose}>
          <Close />
        </button>
      </header>
      <div className="nx-thread-body">
        <div className="ag-app ag-pane-host">
          <PaneConversation agent={agent} />
        </div>
      </div>
    </aside>
  );
}

function Icon({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
      style={{ flex: "none" }}
    >
      {children}
    </svg>
  );
}
const Clock = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Icon>
);
const Plus = () => (
  <Icon>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);
const Branch = () => (
  <Icon>
    <path d="M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9" />
  </Icon>
);
const Terminal = () => (
  <Icon>
    <path d="M4 17l6-5-6-5M12 19h8" />
  </Icon>
);
const Back = () => (
  <Icon>
    <path d="M9 14L4 9l5-5" />
    <path d="M4 9h10a6 6 0 0 1 6 6v5" />
  </Icon>
);
const Close = () => (
  <Icon>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);
