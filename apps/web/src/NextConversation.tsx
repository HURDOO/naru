import type { AgentSession, JobMessage } from "@naru/contracts/naru-agent/v1";
import {
  type FormEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAgentApp } from "./agent-context";
import { autosize, submitOnEnter } from "./agent-dom";
import { clock, isLive, orchestratorDeciding, projectOrchestrator } from "./agent-model";
import type { AgentPendingApproval, JobConversation } from "./api";
import { messageOf } from "./agent-data";
import { SafeMarkdown } from "./document-markdown";
import { awaiting, conversationItems, type ConversationItem } from "./job-conversation";
import { jobCompleted } from "./jobs-model";
import { ApprovalAsk, Face, HandoffAsk } from "./NextAsks";
import { useNextScreen } from "./next-context";
import { EndJob } from "./NextEnd";
import { SpeakerHomeContext, useSpeaker } from "./next-speaker";
import {
  addressedRecipient,
  foldText,
  goalProjectId,
  headStateLabel,
  isOrchestrator,
  jobEndable,
  jobPreviews,
  jobTitle,
  leadName,
  liveActivity,
  mainLine,
  oneLine,
  type Recipient,
  threadHeads,
  type ThreadHead,
} from "./next-model";

const CONVERSATION_POLL_MS = 3_000;

/** A job as one conversation (시안 C1): the person and 총괄 above, each worker's place below. */
export function NextJob(props: {
  readonly goalId: string;
  readonly onBack: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const job = app.jobs.find((each) => each.goal.id === props.goalId);
  return (
    // 총괄 is this job's own; the project the old screen chose last does not decide it.
    <SpeakerHomeContext.Provider value={job === undefined ? undefined : goalProjectId(job)}>
      <JobView {...props} />
    </SpeakerHomeContext.Provider>
  );
}

function JobView({
  goalId,
  onBack,
}: {
  readonly goalId: string;
  readonly onBack: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const speaker = useSpeaker();
  const [conversation, setConversation] = useState<JobConversation | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const scroller = useRef<HTMLDivElement | null>(null);
  const nearBottom = useRef(true);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const next = await app.api.jobConversation(goalId);
        if (!live) return;
        setConversation(next);
        setIssue(null);
      } catch (failure) {
        // What was read stays on screen; the reason shows above it until a read succeeds.
        if (live) setIssue(`대화를 다시 읽지 못했어요: ${messageOf(failure)}`);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), CONVERSATION_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [app.api, goalId, tick]);

  const job = conversation?.job ?? app.jobs.find((each) => each.goal.id === goalId);
  const items = useMemo(
    () => (conversation === null ? [] : conversationItems(conversation)),
    [conversation],
  );
  const agentById = useCallback(
    (agentSessionId: string | null) => app.agentById(agentSessionId),
    [app],
  );
  const main = useMemo(() => mainLine(items, agentById), [items, agentById]);
  const approvals = useMemo<AgentPendingApproval[]>(
    () => [
      ...app.board.projects.flatMap((project) => project.pendingApprovals),
      ...app.board.globalPendingApprovals,
    ],
    [app.board],
  );
  const heads = useMemo(
    () =>
      job === undefined
        ? []
        : threadHeads({
            job,
            messages: conversation?.messages ?? [],
            handoffs: conversation?.handoffs ?? [],
            agentById,
            approvals,
            working: app.working,
            // Reviewers too: they rarely speak in the job, but what they do shows (AP-D085).
            members: conversation?.memberAgentSessionIds ?? [],
          }),
    [agentById, app.working, approvals, conversation, job],
  );
  const projectId = job === undefined ? null : goalProjectId(job);
  const project = app.board.projects.find((each) => each.projectId === projectId);
  const lead = project === undefined ? undefined : projectOrchestrator(project);
  // Other projects' 총괄 the job asked (AP-D077); the person writes to them directly (AP-D085).
  const joined = useMemo(
    () =>
      (conversation?.joinedAgentSessionIds ?? [])
        .map((id) => app.agentById(id) ?? conversation?.agents.find((agent) => agent.id === id))
        .filter((agent): agent is AgentSession => agent !== undefined && !agent.retiredAt),
    [app, conversation],
  );
  const leadApprovals = approvals.filter(
    (approval) =>
      isOrchestrator(app.agentById(approval.agentSessionId)) &&
      job?.projectIds.includes(app.agentById(approval.agentSessionId)?.projectId ?? ""),
  );
  const waitingWord = awaiting(items);
  // Words the person sent to another project's 총괄 wait on that one.
  const waitingScope = waitingWord?.word.scope;
  const waitingElsewhere =
    waitingScope?.kind === "project" && waitingScope.projectId !== projectId
      ? waitingScope.projectId
      : null;
  const waitingLabel =
    waitingWord === null
      ? null
      : waitingElsewhere === null
        ? wordProgress(waitingWord.receipt, lead, "총괄")
        : wordProgress(
            waitingWord.receipt,
            joined.find((agent) => agent.projectId === waitingElsewhere),
            leadName(waitingElsewhere, undefined, (id) => app.projectName(id)),
          );
  // What 총괄 does right now, like a worker's live line; a turn stopped on an approval is not.
  const leadLive =
    lead === undefined || leadApprovals.length > 0 ? null : liveActivity(app.working.get(lead.id));
  const total = job?.tasks.length ?? 0;
  const finished = job?.tasks.filter((entry) => entry.task.status === "done").length ?? 0;
  const completed = job !== undefined && jobCompleted(job);
  const previews = useMemo(
    () => (job === undefined ? [] : jobPreviews(next.previews, job)),
    [job, next.previews],
  );
  // The person ends a job once something came back and nothing is open (AP-D036).
  const endable =
    job !== undefined &&
    jobEndable(job, {
      deciding: orchestratorDeciding(app.board, job),
      lastAnswerAt:
        items.filter((item) => item.kind === "agent" || item.kind === "report").at(-1)?.at ?? null,
      asking: (conversation?.handoffs ?? []).some((handoff) => handoff.status === "open"),
    });
  const [ending, setEnding] = useState(false);

  // Follow new words while the person reads the end; never move what they scrolled back to.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null && nearBottom.current) element.scrollTop = element.scrollHeight;
  }, [main.length, heads, conversation, leadLive]);

  return (
    <>
      <header className="nx-head">
        <button className="nx-icon nx-back" type="button" aria-label="목록으로" onClick={onBack}>
          <Chevron />
        </button>
        <div className="nx-head-text">
          <h1>{job === undefined ? "맡긴 일" : jobTitle(job)}</h1>
          <p>
            {app.projectName(projectId)}
            {total > 0 ? ` · 작업 ${total}개 중 ${finished}개 끝남` : ""}
            {completed ? " · 끝난 일" : ""}
          </p>
        </div>
        {/* The job's work place beside the conversation: its previews and drafts (AP-T35 step 2). */}
        {previews.length > 0 && (
          <button
            className="nx-chip nx-head-action"
            type="button"
            aria-pressed={next.workGoalId === goalId}
            onClick={() => next.openWork(goalId)}
          >
            미리보기
          </button>
        )}
        {/* 총괄's own conversation, every step of it, like a worker's thread. */}
        {lead !== undefined && (
          <button
            className="nx-chip nx-head-action"
            type="button"
            aria-pressed={next.threadAgentId === lead.id}
            aria-label={`${speaker(lead).name} 스레드`}
            onClick={() => next.openThread(lead.id)}
          >
            {/* A phone keeps the job's title readable beside two actions. */}
            <span>
              {speaker(lead).name}
              <span className="nx-wide-only"> 스레드</span>
            </span>
          </button>
        )}
      </header>
      <div
        className="nx-scroll"
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
      >
        <div className="nx-column" aria-live="off">
          {issue !== null && (
            <p className="nx-notice" role="status">
              {issue}{" "}
              <button className="nx-link" type="button" onClick={() => setTick((n) => n + 1)}>
                다시 읽기
              </button>
            </p>
          )}
          {conversation === null && issue === null && <p className="nx-empty">대화를 읽는 중…</p>}
          {main.map((item) => (
            <MainItem
              key={item.key}
              goalId={goalId}
              item={item}
              waitingWordId={waitingWord?.word.id ?? null}
              waitingLabel={waitingLabel}
            />
          ))}
          {lead !== undefined && leadLive !== null && (
            <div className="nx-them">
              <Face agent={lead} />
              <div className="nx-stack">
                <p className="nx-name">
                  <b>{speaker(lead).name}</b>
                </p>
                <div className="nx-live" role="status">
                  <span className="nx-spin" aria-hidden="true" />
                  {leadLive}
                </div>
                <button className="nx-link" type="button" onClick={() => next.openThread(lead.id)}>
                  {next.threadAgentId === lead.id ? "옆에 열려 있어요" : "스레드에서 보기 ›"}
                </button>
              </div>
            </div>
          )}
          {leadApprovals.map((approval) => {
            const agent = app.agentById(approval.agentSessionId)!;
            return (
              <div className="nx-them" key={`${approval.agentSessionId}:${approval.requestId}`}>
                <Face agent={agent} />
                <div className="nx-stack">
                  <p className="nx-name">
                    <b>{speaker(agent).name}</b>
                    <span className="nx-state" data-state="approval">
                      허용 기다림
                    </span>
                  </p>
                  <ApprovalAsk agent={agent} approval={approval} />
                </div>
              </div>
            );
          })}
          {heads.length > 0 && (
            // One place per agent the work went to, workers and reviewers alike (AP-D085).
            <section className="nx-heads" aria-label={`지금 하는 일 · ${heads.length}명`}>
              <p className="nx-section-title">지금 하는 일 · {heads.length}명</p>
              {heads.map((head) => (
                <Head key={head.key} head={head} />
              ))}
            </section>
          )}
          {endable && (
            <div className="nx-end">
              <p>
                {(job.report ?? null) !== null
                  ? "결과를 확인했으면 이 일을 끝내요."
                  : "더 할 게 없으면 이 일을 끝내요."}{" "}
                이 일에만 쓴 작업자와 리뷰어를 정리하고, 대화는 남아요.
              </p>
              <button
                className="nx-button"
                data-variant="primary"
                type="button"
                onClick={() => next.guard(() => setEnding(true))}
              >
                끝내기
              </button>
            </div>
          )}
          {completed && <p className="nx-pill">끝낸 일이에요 · 이어서 쓰면 다시 열려요</p>}
        </div>
      </div>
      {job !== undefined && (
        <Composer
          goalId={goalId}
          projectId={projectId}
          lead={lead}
          joined={joined}
          completed={completed}
          onSent={() => setTick((n) => n + 1)}
        />
      )}
      {ending && job !== undefined && (
        <EndJob
          job={job}
          unanswered={
            (conversation?.handoffs ?? []).filter((handoff) => handoff.status === "open").length
          }
          onClose={() => {
            setEnding(false);
            setTick((n) => n + 1);
          }}
        />
      )}
    </>
  );
}

function wordProgress(
  receipt: { readonly deliveredAt: string | null; readonly readAt: string | null },
  lead: AgentSession | undefined,
  /** Who it went to: 총괄, or another project's "<project> 총괄". */
  name: string,
): string {
  // What the lead does after reading shows on its own line at the end of the conversation.
  if (receipt.readAt !== null) return `${name}이 읽었어요`;
  if (receipt.deliveredAt !== null) return `${name}에게 전해졌어요`;
  if (lead !== undefined && !isLive(lead)) return `${name}이 꺼져 있어요. 보내면 다시 켜요`;
  return "전하는 중";
}

function MainItem({
  goalId,
  item,
  waitingWordId,
  waitingLabel,
}: {
  readonly goalId: string;
  readonly item: ConversationItem;
  readonly waitingWordId: string | null;
  readonly waitingLabel: string | null;
}): React.JSX.Element | null {
  const app = useAgentApp();
  const next = useNextScreen();
  const speaker = useSpeaker();
  const home = useContext(SpeakerHomeContext);
  switch (item.kind) {
    case "person": {
      // Words the person sent to another project's 총괄 say so where they were said.
      const scope = item.instruction.scope;
      const elsewhere =
        home !== undefined && scope.kind === "project" && scope.projectId !== home
          ? ` · ${leadName(scope.projectId, undefined, (id) => app.projectName(id))}에게`
          : "";
      return (
        <div className="nx-mine">
          <div className="nx-bubble">{item.instruction.verbatim ?? "(지운 말)"}</div>
          <span className="nx-meta">
            {clock(item.at)}
            {elsewhere}
            {item.instruction.id === waitingWordId && waitingLabel !== null
              ? ` · ${waitingLabel}`
              : ""}
          </span>
        </div>
      );
    }
    case "agent": {
      const agent = app.agentById(item.message.authorAgentSessionId);
      // A worker's words stay in the job's record as one line; 총괄 talks in bubbles.
      if (!isOrchestrator(agent)) return <LogLine message={item.message} />;
      return (
        <div className="nx-them">
          <Face agent={agent} />
          <div className="nx-stack">
            <p className="nx-name">
              <b>{speaker(agent).name}</b>
              <span>{clock(item.at)}</span>
            </p>
            <Said message={item.message} />
          </div>
        </div>
      );
    }
    case "handoff": {
      const requester =
        item.handoff.requestedBy.kind === "agent"
          ? app.agentById(item.handoff.requestedBy.agentSessionId)
          : undefined;
      if (item.handoff.status !== "open") {
        const who = requester === undefined ? "" : `${speaker(requester).name}의 `;
        return (
          <p className="nx-pill">
            {item.handoff.resolution === null
              ? `${who}질문이 거둬졌어요`
              : `${who}질문에 답함 · ${item.handoff.resolution.chosenOption ?? item.handoff.resolution.decision}`}
          </p>
        );
      }
      return (
        <div className="nx-them">
          <Face agent={requester} />
          <div className="nx-stack">
            <p className="nx-name">
              <b>{speaker(requester).name}</b>
              <span className="nx-state" data-state="question">
                답 기다림
              </span>
            </p>
            <HandoffAsk handoff={item.handoff} />
          </div>
        </div>
      );
    }
    case "report": {
      const reporter = app.agentById(item.report.reportedBy);
      const check = item.report.check;
      // A server on this computer opens beside the conversation through the Gateway (AP-D054);
      // its raw address does not reach a phone.
      const place =
        check.kind === "process"
          ? next.previews.find((preview) => preview.processId === check.processId)
          : undefined;
      return (
        <div className="nx-them">
          <Face agent={reporter} />
          <div className="nx-stack">
            <p className="nx-name">
              <b>{speaker(reporter).name}</b>
              <span>{clock(item.at)} · 결과</span>
            </p>
            <Folded text={item.report.summary} />
            <div className="nx-chips">
              {place !== undefined && (
                <button
                  className="nx-chip"
                  data-variant="primary"
                  type="button"
                  onClick={() => next.openWork(goalId, place.workProjectId)}
                >
                  미리보기에서 보기
                </button>
              )}
              {place === undefined && (check.kind === "url" || check.kind === "process") && (
                <a
                  className="nx-chip"
                  data-variant="primary"
                  href={check.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  열기
                </a>
              )}
            </div>
            {check.kind === "command" && <div className="nx-cmd">{check.command}</div>}
            {check.kind === "file" && <div className="nx-cmd">{check.path}</div>}
            {item.report.testFlow.length > 0 && (
              <details className="nx-meta">
                <summary>확인 순서 {item.report.testFlow.length}단계</summary>
                <ol>
                  {item.report.testFlow.map((step) => (
                    <li key={step.action}>{step.action}</li>
                  ))}
                </ol>
              </details>
            )}
            {item.decisions
              .filter((handoff) => handoff.status === "open")
              .map((handoff) => (
                <HandoffAsk key={handoff.id} handoff={handoff} />
              ))}
          </div>
        </div>
      );
    }
    case "request":
      return <p className="nx-pill">{app.projectName(item.projectId)}에 부탁했어요</p>;
    case "outside":
      return <p className="nx-pill">이 일 밖에서 프로젝트가 바뀌었어요 · 커밋 {item.commits}개</p>;
  }
}

function Said({ message }: { readonly message: JobMessage }): React.JSX.Element {
  return <Folded text={message.text} />;
}

/**
 * A worker's words in the job's record: one line where they were said, never replaced by later
 * words; the whole message and the worker's thread one tap away.
 */
function LogLine({ message }: { readonly message: JobMessage }): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const speaker = useSpeaker();
  const [open, setOpen] = useState(false);
  const agent = app.agentById(message.authorAgentSessionId);
  return (
    <div className="nx-log" data-open={open}>
      <button
        className="nx-log-row"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Face agent={agent} size="small" />
        <b>{speaker(agent).name}</b>
        <span className="nx-log-text">{oneLine(message.text)}</span>
        <span className="nx-log-time">{clock(message.createdAt)}</span>
      </button>
      {open && (
        <div className="nx-log-body">
          <div className="nx-bubble">
            <SafeMarkdown markdown={message.text} />
          </div>
          {agent !== undefined && (
            <button className="nx-link" type="button" onClick={() => next.openThread(agent.id)}>
              스레드 열기 ›
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The first paragraph first; the agent's whole words, as written, one tap away. */
function Folded({ text }: { readonly text: string }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const folded = foldText(text);
  const whole = open || !folded.folded;
  return (
    <>
      <div className="nx-bubble" data-long={!whole && folded.long ? "true" : undefined}>
        <SafeMarkdown markdown={whole ? text : folded.lead} />
      </div>
      {folded.folded && (
        <button
          className="nx-link"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "접기" : "자세히"}
        </button>
      )}
    </>
  );
}

/**
 * One worker's place: what it does now, what it asks and its other tasks. Its words are in the
 * job's record above, in order.
 */
function Head({ head }: { readonly head: ThreadHead }): React.JSX.Element {
  const next = useNextScreen();
  const speaker = useSpeaker()(head.agent);
  const selected = head.agent !== undefined && next.threadAgentId === head.agent.id;
  const title = head.title;
  const open = () => {
    if (head.agent !== undefined) next.openThread(head.agent.id);
  };
  const quiet =
    (head.state === "done" || head.state === "waiting" || head.state === "idle") &&
    head.live === null;
  if (quiet) {
    return (
      <button className="nx-head-line" type="button" aria-pressed={selected} onClick={open}>
        <Face agent={head.agent} size="small" />
        <b>{speaker.name}</b>
        <span>{title}</span>
        <span className="nx-state" data-state={head.state}>
          {headStateLabel(head.state)}
        </span>
        <span style={{ marginLeft: "auto" }}>{head.said > 0 ? `말 ${head.said}번 ›` : "›"}</span>
      </button>
    );
  }
  return (
    <div className="nx-them" data-selected={selected}>
      <Face agent={head.agent} />
      <div className="nx-stack">
        <p className="nx-name">
          <b>{speaker.name}</b> · {title}
          <span className="nx-state" data-state={head.state}>
            {headStateLabel(head.state)}
          </span>
        </p>
        {/* A turn stopped on an approval is not working; its live line would say otherwise. */}
        {head.live !== null && head.state !== "approval" && (
          <div className="nx-live" role="status">
            <span className="nx-spin" aria-hidden="true" />
            {head.live}
          </div>
        )}
        {head.agent !== undefined &&
          head.approvals.map((approval) => (
            <ApprovalAsk key={approval.requestId} agent={head.agent!} approval={approval} />
          ))}
        {head.questions.map((handoff) => (
          <HandoffAsk key={handoff.id} handoff={handoff} />
        ))}
        {head.otherTasks.length > 0 && (
          <ul className="nx-others">
            {head.otherTasks.map((task) => (
              <li key={task.id}>
                {task.status === "done" ? "✓ " : "· "}
                {task.title}
              </li>
            ))}
          </ul>
        )}
        <button className="nx-link" type="button" aria-pressed={selected} onClick={open}>
          {selected
            ? "옆에 열려 있어요"
            : `스레드 열기${head.said > 0 ? ` · 말 ${head.said}번` : ""} ›`}
        </button>
      </div>
    </div>
  );
}

function Composer({
  goalId,
  projectId,
  lead,
  joined,
  completed,
  onSent,
}: {
  readonly goalId: string;
  /** The job's own project; null for a job given everywhere. */
  readonly projectId: string | null;
  readonly lead: AgentSession | undefined;
  /** Other projects' 총괄 the job asked (AP-D077). */
  readonly joined: readonly AgentSession[];
  /** An ended job: the words reopen it for the next round (AP-D036). */
  readonly completed: boolean;
  readonly onSent: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const speaker = useSpeaker();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // The 총괄 the person chose on the chips; it stays until they choose another.
  const [picked, setPicked] = useState<string | null>(null);
  // A note that something did not come back stays until the next send.
  const [sent, setSent] = useState<{ readonly text: string; readonly stays: boolean } | null>(null);
  const input = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (sent === null || sent.stays) return;
    const timer = window.setTimeout(() => setSent(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [sent]);

  // Whom the words go to (AP-D085): the job's own 총괄, or another project's it asked. The person
  // sees it on the chips before sending; naming another project while writing moves the choice
  // there until the person picks one themselves.
  const own: Recipient = {
    key: lead?.id ?? "own",
    projectId,
    names: [projectId === null ? "" : app.projectName(projectId), lead?.nameWord ?? ""],
  };
  const others: Recipient[] = joined.map((agent) => ({
    key: agent.id,
    projectId: agent.projectId,
    names: [app.projectName(agent.projectId), agent.nameWord ?? ""],
  }));
  // Writing in an ended job reopens it with its own 총괄 (AP-D036).
  const choosing = !completed && others.length > 0;
  const guessed = choosing && picked === null ? addressedRecipient(text, own, others) : null;
  const chosen = choosing
    ? ([own, ...others].find((each) => each.key === (picked ?? guessed)) ?? own)
    : own;
  const chosenLead = chosen === own ? lead : joined.find((agent) => agent.id === chosen.key);
  const named = (projectId: string | null) =>
    leadName(projectId, undefined, (id) => app.projectName(id));
  const to = named(chosen.projectId);
  const prompt = completed ? `${to}에게 말하면 이 일이 다시 열려요` : `${to}에게 말하기`;
  return (
    <div className="nx-composer">
      {choosing && (
        <div className="nx-to" role="group" aria-label="받는 쪽">
          {[own, ...others].map((each) => (
            <button
              key={each.key}
              className="nx-chip"
              type="button"
              aria-pressed={each === chosen}
              onClick={() => setPicked(each.key)}
            >
              {named(each.projectId)}
            </button>
          ))}
          {guessed !== null && chosen.key === guessed && (
            <span className="nx-meta" role="status">
              쓴 말에 이름이 있어 골랐어요
            </span>
          )}
        </div>
      )}
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          const verbatim = text.trim();
          if (verbatim === "" || busy) return;
          const target = choosing && chosen.projectId !== null ? chosen.projectId : undefined;
          next.guard(() => {
            setBusy(true);
            setSent(null);
            let missed: readonly AgentSession[] = [];
            void app
              .act(completed ? "이 일을 다시 열었어요." : "이 일에 말을 남겼어요.", async () => {
                if (chosenLead !== undefined && !isLive(chosenLead) && !chosenLead.retiredAt) {
                  await app.api.launchAgent(chosenLead.id);
                }
                // The server refuses words in an ended job; reopening carries them instead and
                // brings back the agents its ending put away.
                if (completed) missed = (await app.api.reopenJob(goalId, verbatim)).failed;
                else await app.api.replyInJob(goalId, verbatim, target);
              })
              .then((done) => {
                setBusy(false);
                if (!done) return;
                setText("");
                autosize(input.current);
                setSent(
                  missed.length > 0
                    ? {
                        text: `다시 열고 ${to}에게 보냈어요. ${missed.map((agent) => speaker(agent).name).join(", ")}은(는) 다시 켜지 못했어요. 스레드에서 다시 켤 수 있어요.`,
                        stays: true,
                      }
                    : {
                        text: completed
                          ? `다시 열고 ${to}에게 보냈어요.`
                          : `${to}에게 보냈어요. 읽으면 여기 표시돼요.`,
                        stays: false,
                      },
                );
                onSent();
              });
          });
        }}
      >
        <label className="sr-only" htmlFor={`nx-reply-${goalId}`}>
          {prompt}
        </label>
        <textarea
          id={`nx-reply-${goalId}`}
          ref={input}
          rows={1}
          value={text}
          placeholder={prompt}
          onChange={(event) => {
            setText(event.target.value);
            autosize(event.target);
          }}
          onKeyDown={submitOnEnter}
        />
        <button
          className="nx-send"
          type="submit"
          aria-label={busy ? "보내는 중" : "보내기"}
          aria-busy={busy}
          disabled={text.trim() === "" || busy}
        >
          <Arrow />
        </button>
      </form>
      {(sent !== null || next.takingControl) && (
        <p className="nx-composer-status" role="status">
          {next.takingControl ? "이 기기로 제어를 가져오는 중…" : sent?.text}
        </p>
      )}
    </div>
  );
}

export function Chevron(): React.JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

export function Arrow(): React.JSX.Element {
  return (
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
  );
}
