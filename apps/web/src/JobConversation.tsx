import type {
  AgentSession,
  Handoff,
  HandoffReceipt,
  JobReport,
} from "@naru/contracts/naru-agent/v1";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { InboxCard } from "./AgentInbox";
import { useAgentApp } from "./agent-context";
import { messageOf } from "./agent-data";
import { autosize, submitOnEnter } from "./agent-dom";
import { handoffKindLabel } from "./agent-labels";
import { clock, isLive } from "./agent-model";
import { Avatar, Icon } from "./agent-ui";
import type { JobConversation as Conversation } from "./api";
import { SafeMarkdown } from "./document-markdown";
import { WorkPreviewList } from "./WorkPreviews";
import { HumanTurnList } from "./HumanTurns";
import {
  awaiting,
  conversationItems,
  namedOrchestrator,
  type ConversationItem,
  type WordReceipt,
} from "./job-conversation";

const CONVERSATION_POLL_MS = 3_000;

/**
 * 맡긴 일의 대화 (AP-D056, AP-D069): one job as one conversation. The person's words, what the
 * job's orchestrator said back and, under each of the person's words, whether it reached the
 * orchestrator's turn and whether it read it, as Naru saw it. The person answers here.
 */
export function JobConversation({
  goalId,
  onBack,
}: {
  readonly goalId: string;
  readonly onBack: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const { conversation, failure, refresh } = useJobConversation(goalId);

  if (conversation === null) {
    return (
      <div className="ag-conversation">
        <BackLink onBack={onBack} />
        {failure === null ? (
          <div className="inline-loading">
            <span /> 대화를 여는 중…
          </div>
        ) : (
          <p className="ag-issue" role="alert">
            {failure}
          </p>
        )}
      </div>
    );
  }

  const job = conversation.job;
  const items = conversationItems(conversation);
  const waiting = awaiting(items);
  const agentOf = (id: string | null): AgentSession | undefined =>
    id === null
      ? undefined
      : (conversation.agents.find((agent) => agent.id === id) ?? app.agentById(id));
  const recipient = agentOf(conversation.recipientAgentSessionIds[0] ?? null);
  const completed = typeof job.completedAt === "string";
  const projectId = job.projectIds[0] ?? null;

  return (
    <div className="ag-conversation">
      <BackLink onBack={onBack} />
      <header className="ag-conversation-head">
        <div className="ag-result-tags">
          {completed ? (
            <span className="ag-result-state" data-state="completed">
              완료
            </span>
          ) : job.report ? (
            <span className="ag-result-state" data-state="check">
              결과 확인 기다림
            </span>
          ) : null}
          {job.projectIds.map((id) => (
            <span key={id} className="ag-conversation-project">
              {app.projectName(id)}
            </span>
          ))}
          <span className="ag-muted">
            {clock(job.goal.createdAt)} 맡김 · 작업 {job.tasks.length}개
            {(job.round ?? 1) > 1 ? ` · ${job.round}라운드` : ""}
          </span>
        </div>
        <h2 className="ag-conversation-goal">{job.goal.verbatim ?? "잊은 지시"}</h2>
        <div className="ag-conversation-actions">
          {job.report && app.openResult !== undefined && (
            <button
              className="ag-button"
              data-variant="primary"
              type="button"
              onClick={() => app.openResult?.(job.goal.id)}
            >
              결과 확인
            </button>
          )}
          {projectId !== null && app.openJobWorkspace !== undefined && job.tasks.length > 0 && (
            <button
              className="ag-button"
              type="button"
              onClick={() => app.openJobWorkspace?.(projectId, job.goal.id)}
            >
              작업공간에서 보기
            </button>
          )}
          {projectId !== null && job.tasks.length > 0 && (
            <button className="ag-button" type="button" onClick={() => app.openFlow(projectId)}>
              흐름
            </button>
          )}
        </div>
      </header>

      <WorkPreviewList projectIds={job.projectIds} />
      {!completed && <HumanTurnList jobGoalId={job.goal.id} />}

      <ol className="ag-conversation-log" role="log" aria-label="맡긴 일의 대화">
        {items.map((item) =>
          item.kind === "person" ? (
            <PersonWord key={item.key} item={item} reader={agentOf(item.receipt.readerId)} />
          ) : item.kind === "agent" ? (
            <AgentMessage
              key={item.key}
              agent={agentOf(item.message.authorAgentSessionId)}
              text={item.message.text}
              at={item.message.createdAt}
            />
          ) : item.kind === "outside" ? (
            <OutsideChange key={item.key} item={item} />
          ) : item.kind === "request" ? (
            <RequestItem
              key={item.key}
              item={item}
              agent={agentOf(
                item.request.author.kind === "agent" ? item.request.author.agentSessionId : null,
              )}
            />
          ) : item.kind === "handoff" ? (
            <HandoffItem
              key={item.key}
              handoff={item.handoff}
              receipt={conversation.handoffReceipts?.find(
                (receipt) => receipt.handoffId === item.handoff.id,
              )}
              agent={agentOf(
                item.handoff.requestedBy.kind === "agent"
                  ? item.handoff.requestedBy.agentSessionId
                  : null,
              )}
            />
          ) : (
            <ReportItem
              key={item.key}
              report={item.report}
              decisions={item.decisions}
              agent={agentOf(item.report.reportedBy)}
            />
          ),
        )}
      </ol>

      {!completed && waiting !== null && (
        <WaitingLine receipt={waiting.receipt} recipient={recipient} />
      )}

      {completed ? (
        <div className="ag-conversation-closed">
          <span>완료한 일입니다. 이어서 할 것이 있으면 다시 여세요.</span>
          <button
            className="ag-button"
            type="button"
            disabled={!app.mutationAllowed}
            onClick={() => app.openJob(job, "reopen")}
          >
            다시 열기
          </button>
        </div>
      ) : (
        <Reply
          goalId={job.goal.id}
          recipient={recipient}
          joined={(conversation.joinedAgentSessionIds ?? []).flatMap((id) => agentOf(id) ?? [])}
          onSent={refresh}
        />
      )}
    </div>
  );
}

function BackLink({ onBack }: { readonly onBack: () => void }): React.JSX.Element {
  return (
    <nav className="ag-result-back" aria-label="위치">
      <button className="ag-link" type="button" onClick={onBack}>
        <Icon name="chevronLeft" size={14} /> 관제실
      </button>
      <span className="ag-muted" aria-hidden="true">
        ›
      </span>
      <span>맡긴 일</span>
    </nav>
  );
}

function PersonWord({
  item,
  reader,
}: {
  readonly item: Extract<ConversationItem, { kind: "person" }>;
  readonly reader: AgentSession | undefined;
}): React.JSX.Element {
  const app = useAgentApp();
  const { receipt } = item;
  return (
    <li className="ag-request" data-source="person">
      <span className="ag-request-label">
        나{item.label === null ? "" : ` · ${item.label}`} · {clock(item.at)}
      </span>
      <div className="ag-bubble">
        <p>{item.instruction.verbatim ?? "잊은 지시"}</p>
      </div>
      <p className="ag-receipt" aria-label="이 말이 닿은 곳">
        <span data-done="true">기록됨</span>
        <span data-done={receipt.deliveredAt !== null}>
          {receipt.deliveredAt === null ? "전달 전" : `전달됨 ${clock(receipt.deliveredAt)}`}
        </span>
        <span data-done={receipt.readAt !== null}>
          {receipt.readAt === null
            ? "아직 읽지 않음"
            : `읽음 ${clock(receipt.readAt)}${reader === undefined ? "" : ` · ${app.identity(reader).name}`}`}
        </span>
      </p>
    </li>
  );
}

function AgentMessage({
  agent,
  text,
  at,
}: {
  readonly agent: AgentSession | undefined;
  readonly text: string;
  readonly at: string;
}): React.JSX.Element {
  return (
    <li className="ag-turn ag-conversation-message">
      <Speaker agent={agent} at={at} />
      <div className="ag-conversation-text">
        <SafeMarkdown markdown={text} />
      </div>
    </li>
  );
}

/**
 * The job's orchestrator asked another project (AP-D077): what it asked, verbatim, under its name.
 * That project's orchestrator answers in this same conversation.
 */
function RequestItem({
  item,
  agent,
}: {
  readonly item: Extract<ConversationItem, { kind: "request" }>;
  readonly agent: AgentSession | undefined;
}): React.JSX.Element {
  const app = useAgentApp();
  return (
    <li className="ag-turn ag-conversation-message" data-kind="request">
      <Speaker agent={agent} at={item.at} label={`${app.projectName(item.projectId)}에 부탁`} />
      <div className="ag-conversation-text">
        <SafeMarkdown markdown={item.request.verbatim ?? ""} />
      </div>
    </li>
  );
}

/**
 * Naru saw the project change outside the job's agents' turns (AP-D071), usually the person's own
 * work: one quiet line, with the paths behind a fold.
 */
function OutsideChange({
  item,
}: {
  readonly item: Extract<ConversationItem, { kind: "outside" }>;
}): React.JSX.Element {
  const parts = [
    item.commits > 0 ? `커밋 ${item.commits}개` : null,
    item.files > 0 ? `파일 ${item.files}개` : null,
    item.branch === null ? null : `브랜치 ${item.branch}`,
  ].filter((part): part is string => part !== null);
  return (
    <li className="ag-conversation-outside">
      <p>
        <Icon name="branch" size={13} /> {clock(item.at)} 이 일 밖에서 프로젝트가 바뀌었습니다
        {parts.length > 0 ? ` · ${parts.join(" · ")}` : ""}
      </p>
      {item.paths.length > 0 && (
        <details>
          <summary>바뀐 파일</summary>
          <ul>
            {item.paths.map((path) => (
              <li key={path}>
                <code>{path}</code>
              </li>
            ))}
            {item.files > item.paths.length && <li>외 {item.files - item.paths.length}개</li>}
          </ul>
        </details>
      )}
    </li>
  );
}

/** Who said it and when, the head of every agent's item in the conversation. */
function Speaker({
  agent,
  at,
  label,
}: {
  readonly agent: AgentSession | undefined;
  readonly at: string;
  readonly label?: string;
}): React.JSX.Element {
  const app = useAgentApp();
  const identity = agent === undefined ? null : app.identity(agent);
  return (
    <span className="ag-turn-head">
      {identity !== null && <Avatar identity={identity} size={22} />}
      {identity?.name ?? "에이전트"}
      {identity !== null && <span className="ag-muted">{identity.role}</span>}
      <span className="ag-muted">· {clock(at)}</span>
      {label !== undefined && <span className="ag-conversation-kind">{label}</span>}
      {agent !== undefined && !agent.retiredAt && (
        <button
          className="ag-link ag-conversation-open"
          type="button"
          onClick={() => app.openChat(agent.id)}
        >
          과정 보기
        </button>
      )}
    </span>
  );
}

/**
 * A question or check where it was asked (AP-D056): while open, the same card and buttons as
 * "나를 기다리는 것"; once answered, the question with the person's answer.
 */
function HandoffItem({
  handoff,
  agent,
  receipt,
}: {
  readonly handoff: Handoff;
  readonly agent: AgentSession | undefined;
  /** Whether the answer reached the agent that asked and whether it read it (AP-D074). */
  readonly receipt: HandoffReceipt | undefined;
}): React.JSX.Element {
  const app = useAgentApp();
  const open = app.inbox.find((item) => item.key === `handoff:${handoff.id}`);
  return (
    <li className="ag-turn ag-conversation-message" data-kind="handoff">
      <Speaker agent={agent} at={handoff.createdAt} label={handoffKindLabel(handoff.kind)} />
      {handoff.status === "open" && open !== undefined ? (
        <div className="ag-conversation-card">
          <InboxCard item={open} />
        </div>
      ) : (
        <div className="ag-conversation-text">
          <p className="ag-conversation-plain">{handoff.payload.reason}</p>
          {handoff.resolution !== null && (
            <>
              <p className="ag-conversation-answer">
                내 답 · {handoff.resolution.chosenOption ?? handoff.resolution.decision}
              </p>
              <p className="ag-receipt" aria-label="내 답이 닿은 곳">
                <span data-done="true">기록됨</span>
                <span data-done={receipt?.deliveredAt != null}>
                  {receipt?.deliveredAt == null
                    ? "전달 전"
                    : `전달됨 ${clock(receipt.deliveredAt)}`}
                </span>
                <span data-done={receipt?.readAt != null}>
                  {receipt?.readAt == null
                    ? "아직 읽지 않음"
                    : `읽음 ${clock(receipt.readAt)}${agent === undefined ? "" : ` · ${app.identity(agent).name}`}`}
                </span>
              </p>
            </>
          )}
          {handoff.status === "cancelled" && (
            <p className="ag-muted">에이전트가 이 질문을 거둬들였습니다.</p>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The orchestrator's result report as its message (AP-D056): the summary, where to open the result
 * and the decisions as buttons. The whole report with its test steps is one button away.
 */
function ReportItem({
  report,
  decisions,
  agent,
}: {
  readonly report: JobReport;
  readonly decisions: readonly Handoff[];
  readonly agent: AgentSession | undefined;
}): React.JSX.Element {
  const app = useAgentApp();
  const check = report.check;
  return (
    <li className="ag-turn ag-conversation-message" data-kind="report">
      <Speaker agent={agent} at={report.createdAt} label={`결과 보고 · ${report.round}라운드`} />
      <div className="ag-conversation-text">
        <SafeMarkdown markdown={report.summary} />
        <p className="ag-conversation-check">
          <span className="ag-muted">확인할 곳</span>{" "}
          {check.kind === "process" || check.kind === "url" ? (
            <a href={check.url} target="_blank" rel="noreferrer noopener">
              {check.url}
            </a>
          ) : check.kind === "command" ? (
            <code>{check.command}</code>
          ) : (
            <code>{check.path}</code>
          )}
        </p>
        {decisions.map((decision) => (
          <Decision key={decision.id} handoff={decision} />
        ))}
        <div className="ag-conversation-actions">
          {app.openResult !== undefined && (
            <button
              className="ag-button"
              data-variant="primary"
              type="button"
              onClick={() => app.openResult?.(report.goalId)}
            >
              결과 확인
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

/** One decision a report asks, answered with its options right there. */
function Decision({ handoff }: { readonly handoff: Handoff }): React.JSX.Element {
  const app = useAgentApp();
  const recommended = handoff.payload.recommendation;
  return (
    <div className="ag-conversation-decision">
      <p>{handoff.payload.reason}</p>
      {handoff.status === "open" ? (
        <div className="ag-conversation-options" role="group" aria-label={handoff.payload.reason}>
          {handoff.payload.options.map((option) => (
            <button
              key={option.label}
              className="ag-button"
              type="button"
              title={option.description}
              disabled={!app.mutationAllowed}
              onClick={() =>
                void app.act(`결정을 전했습니다: ${option.label}`, () =>
                  app.api.resolveHandoff(handoff.id, option.label, option.label, handoff.draftId),
                )
              }
            >
              {option.label}
              {option.label === recommended ? " · 추천" : ""}
            </button>
          ))}
        </div>
      ) : (
        <p className="ag-conversation-answer">
          내 답 · {handoff.resolution?.chosenOption ?? handoff.resolution?.decision ?? "거둬들임"}
        </p>
      )}
    </div>
  );
}

/** How far the person's latest word got, until the orchestrator answers it. */
function WaitingLine({
  receipt,
  recipient,
}: {
  readonly receipt: WordReceipt;
  readonly recipient: AgentSession | undefined;
}): React.JSX.Element {
  const app = useAgentApp();
  const name = recipient === undefined ? "오케스트레이터" : app.identity(recipient).name;
  const working = recipient !== undefined && app.working.has(recipient.id);
  const text =
    recipient === undefined
      ? "이 프로젝트에 오케스트레이터가 없습니다."
      : !isLive(recipient) && receipt.readAt === null
        ? `${name}이(가) 꺼져 있습니다. 다시 실행되면 읽습니다.`
        : receipt.readAt !== null
          ? working
            ? `${name}이(가) 읽고 답을 쓰는 중입니다.`
            : `${name}이(가) 읽었습니다. 답을 기다리는 중입니다.`
          : receipt.deliveredAt !== null
            ? `${name}에게 전달됐습니다. 아직 읽지 않았습니다.`
            : working
              ? `${name}이(가) 다른 일을 하는 중입니다. 끝나면 전달합니다.`
              : `${name}에게 전달하는 중입니다.`;
  return (
    <p className="ag-typing ag-conversation-waiting" role="status">
      {working && <span className="ag-pulse" aria-hidden="true" />}
      {text}
    </p>
  );
}

function Reply({
  goalId,
  recipient,
  joined,
  onSent,
}: {
  readonly goalId: string;
  readonly recipient: AgentSession | undefined;
  /** Other projects' orchestrators in this job: naming one sends the words there (AP-D077). */
  readonly joined: readonly AgentSession[];
  readonly onSent: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement | null>(null);
  const name = recipient === undefined ? "오케스트레이터" : app.identity(recipient).name;
  const named = namedOrchestrator(text, joined);
  const target = named ?? recipient;
  return (
    <form
      className="ag-composer ag-conversation-reply"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const verbatim = text.trim();
        if (verbatim === "" || busy) return;
        setBusy(true);
        void app
          .act("이 일에 말을 남겼습니다.", async () => {
            if (target !== undefined && !isLive(target) && !target.retiredAt) {
              await app.api.launchAgent(target.id);
            }
            await app.api.replyInJob(goalId, verbatim);
          })
          .then((done) => {
            setBusy(false);
            if (!done) return;
            setText("");
            autosize(input.current);
            onSent();
          });
      }}
    >
      <label className="sr-only" htmlFor="ag-conversation-input">
        이 일에 대해 {name}에게 할 말
      </label>
      <div className="ag-composer-box">
        <textarea
          id="ag-conversation-input"
          ref={input}
          value={text}
          rows={2}
          placeholder={`${name}에게 답하기`}
          disabled={!app.mutationAllowed}
          onChange={(event) => {
            setText(event.target.value);
            autosize(event.target);
          }}
          onKeyDown={submitOnEnter}
        />
        <div className="ag-composer-row">
          <span className="ag-ask-hint">
            {named !== undefined
              ? `${app.identity(named).name}에게 갑니다.`
              : joined.length > 0
                ? `${joined
                    .map(
                      (agent) =>
                        `“${agent.nameWord ?? ""}”라고 부르면 ${app.identity(agent).name}에게`,
                    )
                    .join(", ")} 갑니다.`
                : "원문 그대로 이 일의 지시로 남습니다."}
          </span>
          <button
            className="ag-send"
            type="submit"
            aria-label="보내기"
            disabled={!app.mutationAllowed || busy || text.trim() === ""}
          >
            <Icon name="up" size={18} strokeWidth={2.4} />
          </button>
        </div>
      </div>
    </form>
  );
}

function useJobConversation(goalId: string): {
  readonly conversation: Conversation | null;
  readonly failure: string | null;
  readonly refresh: () => void;
} {
  const { api } = useAgentApp();
  const [loaded, setLoaded] = useState<{
    readonly id: string;
    readonly conversation: Conversation;
  } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const conversation = await api.jobConversation(goalId);
        if (stopped) return;
        setLoaded({ id: goalId, conversation });
        setFailure(null);
      } catch (cause) {
        if (!stopped) setFailure(messageOf(cause));
      }
    };
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => void load(), CONVERSATION_POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [api, goalId, generation]);
  return {
    conversation: loaded !== null && loaded.id === goalId ? loaded.conversation : null,
    failure,
    refresh: () => setGeneration((current) => current + 1),
  };
}
