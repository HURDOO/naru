import type {
  AgentSession,
  Handoff,
  IntentContract,
  SharedProcess,
} from "@naru/contracts/naru-agent/v1";
import { useState } from "react";
import { useAgentApp } from "./agent-context";
import { approvalKindLabel, handoffKindLabel } from "./agent-labels";
import type { InboxItem } from "./agent-model";
import type { AgentPendingApproval } from "./api";
import { ShortText } from "./Reading";
import { needsFullRequest } from "./reading-model";
import { stallText } from "./jobs-model";
import { useNextScreen } from "./next-context";
import { useSpeaker } from "./next-speaker";

export function Face({
  agent,
  size,
}: {
  readonly agent: AgentSession | undefined;
  readonly size?: "small";
}): React.JSX.Element {
  const speaker = useSpeaker()(agent);
  return (
    <span
      className="nx-face"
      data-size={size}
      style={{ background: speaker.color }}
      aria-hidden="true"
    >
      {speaker.glyph}
    </span>
  );
}

/** A change pressed once: busy while it runs, and on another device it first takes control. */
function useChange(): {
  readonly busy: string | null;
  readonly run: (key: string, label: string, action: () => Promise<unknown>) => void;
} {
  const app = useAgentApp();
  const next = useNextScreen();
  const [busy, setBusy] = useState<string | null>(null);
  return {
    busy,
    run: (key, label, action) => {
      if (busy !== null) return;
      // Busy only once it really runs: a press that could not take control stays pressable.
      next.guard(() => {
        setBusy(key);
        void app.act(label, action).finally(() => setBusy(null));
      });
    },
  };
}

export function ApprovalAsk({
  agent,
  approval,
}: {
  readonly agent: AgentSession;
  readonly approval: AgentPendingApproval;
}): React.JSX.Element {
  const app = useAgentApp();
  const change = useChange();
  const command = approval.kind === "command";
  const respond = (decision: "approve" | "deny" | "approve-session", label: string) =>
    change.run(decision, label, () =>
      app.api.respondAgentApproval(agent.id, approval.requestId, decision),
    );
  return (
    <div className="nx-ask">
      <div className="nx-bubble">
        {command
          ? "이 명령을 실행해도 될까요?"
          : `${approvalKindLabel(approval.kind)}을 허용할까요?`}
        {approval.summary !== undefined && <div className="nx-cmd">{approval.summary}</div>}
      </div>
      <div className="nx-chips">
        <button
          className="nx-chip"
          data-variant="primary"
          type="button"
          aria-busy={change.busy === "approve"}
          disabled={change.busy !== null}
          onClick={() => respond("approve", "허용했어요.")}
        >
          {change.busy === "approve" ? "보내는 중…" : "허용"}
        </button>
        <button
          className="nx-chip"
          type="button"
          aria-busy={change.busy === "deny"}
          disabled={change.busy !== null}
          onClick={() => respond("deny", "거부했어요.")}
        >
          거부
        </button>
        {approval.sessionAllow === true && (
          <button
            className="nx-chip"
            data-variant="quiet"
            type="button"
            disabled={change.busy !== null}
            onClick={() => respond("approve-session", "이 대화에서는 계속 허용해요.")}
          >
            이 대화에서 계속 허용
          </button>
        )}
      </div>
    </div>
  );
}

export function HandoffAsk({ handoff }: { readonly handoff: Handoff }): React.JSX.Element {
  if (handoff.kind === "terminal-control") return <TerminalAsk handoff={handoff} />;
  return <QuestionAsk handoff={handoff} />;
}

function QuestionAsk({ handoff }: { readonly handoff: Handoff }): React.JSX.Element {
  const app = useAgentApp();
  const change = useChange();
  const options = handoff.payload.options;
  const recommended = (label: string) => handoff.payload.recommendation.includes(label);
  return (
    <div className="nx-ask">
      <div className="nx-bubble">
        {needsFullRequest(handoff) ? (
          handoff.payload.reason
        ) : (
          <ShortText
            key={handoff.id + ":" + (handoff.round ?? 1)}
            text={handoff.payload.reason}
            label="질문 전체 보기"
            linkClass="nx-link"
          />
        )}
        {handoff.payload.urgentReason && <p>긴급 · {handoff.payload.urgentReason}</p>}
        {options.length === 0 && handoff.payload.recommendation !== "" && (
          <div className="nx-meta" style={{ marginTop: 6 }}>
            추천 ·{" "}
            {needsFullRequest(handoff) ? (
              handoff.payload.recommendation
            ) : (
              <ShortText
                text={handoff.payload.recommendation}
                label="추천 전체 보기"
                linkClass="nx-link"
              />
            )}
          </div>
        )}
      </div>
      {options.length > 0 && (
        <div className="nx-options" role="group" aria-label="고를 것">
          {options.map((option) => (
            <button
              key={option.label}
              className="nx-option"
              type="button"
              data-recommended={recommended(option.label)}
              aria-busy={change.busy === option.label}
              disabled={change.busy !== null}
              onClick={() =>
                change.run(option.label, "답을 보냈어요.", () =>
                  app.api.resolveHandoff(
                    handoff,
                    option.label,
                    option.label,
                    handoff.draftId ?? null,
                  ),
                )
              }
            >
              <span>
                {option.label}
                {recommended(option.label) ? " · 추천" : ""}
              </span>
              <small>{option.description}</small>
            </button>
          ))}
        </div>
      )}
      <WrittenAnswer handoff={handoff} change={change} open={options.length === 0} />
      <span className="nx-meta">{handoffKindLabel(handoff.kind)}</span>
    </div>
  );
}

const LIVE_PROCESS: ReadonlySet<SharedProcess["status"]> = new Set(["starting", "running"]);

/**
 * A request for the person's hands on a terminal (AP-D074, AP-D085): [터미널 열기] takes the
 * terminal over and opens it, and handing it back answers the request. Nothing here is an option
 * to pick, so a press never answers in place of typing; another answer is written.
 */
function TerminalAsk({ handoff }: { readonly handoff: Handoff }): React.JSX.Element {
  const app = useAgentApp();
  const change = useChange();
  const speaker = useSpeaker();
  const attached = handoff.payload.attachments?.find((attachment) => attachment.kind === "process");
  const process =
    attached?.kind === "process"
      ? app.board.projects
          .flatMap((project) => project.processes)
          .find((candidate) => candidate.id === attached.processId)
      : undefined;
  const requester =
    handoff.requestedBy.kind === "agent"
      ? app.agentById(handoff.requestedBy.agentSessionId)
      : undefined;
  const name = speaker(requester).name;
  const live = process !== undefined && LIVE_PROCESS.has(process.status);
  const held = live && process.humanHoldSince !== null;
  return (
    <div className="nx-ask">
      <div className="nx-bubble">{handoff.payload.reason}</div>
      {attached === undefined ? (
        <p className="nx-meta">이 요청에는 터미널이 붙어 있지 않아요. 글로 답해 주세요.</p>
      ) : !live ? (
        <p className="nx-meta" role="status">
          터미널이 끝났어요 · {name} 쪽에서 다시 준비해요
        </p>
      ) : held ? (
        <p className="nx-meta" role="status">
          내가 잡고 있어요. 다 입력했으면 돌려주세요. 돌려주면 요청이 닫히고 다음은 {name} 차례예요.
        </p>
      ) : (
        <p className="nx-meta">다음 · {handoff.payload.resumeCondition}</p>
      )}
      {live && (
        <div className="nx-chips">
          {process.paneId !== null && (
            <button
              className="nx-chip"
              data-variant="primary"
              type="button"
              aria-busy={change.busy === "open"}
              disabled={change.busy !== null}
              onClick={() =>
                change.run("open", "터미널을 잡았어요. 다 입력하면 돌려주세요.", async () => {
                  if (!held) await app.api.setProcessHold(process.id, true);
                  app.openPane(process.paneId!, process.projectId);
                })
              }
            >
              {change.busy === "open" ? "여는 중…" : "터미널 열기"}
            </button>
          )}
          {held && (
            <button
              className="nx-chip"
              type="button"
              aria-busy={change.busy === "release"}
              disabled={change.busy !== null}
              onClick={() =>
                change.run("release", "터미널을 돌려줬어요.", () =>
                  app.api.setProcessHold(process.id, false),
                )
              }
            >
              {change.busy === "release" ? "돌려주는 중…" : "돌려주기"}
            </button>
          )}
        </div>
      )}
      <WrittenAnswer handoff={handoff} change={change} open={attached === undefined} />
      <span className="nx-meta">{handoffKindLabel(handoff.kind)}</span>
    </div>
  );
}

/** The person's own words as the answer, behind "다르게 답하기" unless nothing else answers. */
function WrittenAnswer({
  handoff,
  change,
  open,
}: {
  readonly handoff: Handoff;
  readonly change: ReturnType<typeof useChange>;
  readonly open: boolean;
}): React.JSX.Element {
  const app = useAgentApp();
  const [writing, setWriting] = useState(open);
  const [text, setText] = useState("");
  if (!writing) {
    return (
      <button className="nx-link" type="button" onClick={() => setWriting(true)}>
        다르게 답하기
      </button>
    );
  }
  return (
    <form
      className="nx-answer"
      onSubmit={(event) => {
        event.preventDefault();
        const decision = text.trim();
        if (decision === "") return;
        change.run("text", "답을 보냈어요.", () =>
          app.api.resolveHandoff(handoff, decision, null, handoff.draftId ?? null),
        );
      }}
    >
      <label className="sr-only" htmlFor={`answer-${handoff.id}`}>
        답
      </label>
      <textarea
        id={`answer-${handoff.id}`}
        rows={1}
        value={text}
        placeholder="답을 적어 주세요"
        onChange={(event) => setText(event.target.value)}
      />
      <button
        className="nx-button"
        data-variant="primary"
        type="submit"
        disabled={text.trim() === "" || change.busy !== null}
        aria-busy={change.busy === "text"}
      >
        {change.busy === "text" ? "보내는 중…" : "보내기"}
      </button>
    </form>
  );
}

export function ContractAsk({
  contract,
}: {
  readonly contract: IntentContract;
}): React.JSX.Element {
  const app = useAgentApp();
  const change = useChange();
  const { principles, forbidden, requireApprovalIf } = contract.body;
  return (
    <div className="nx-ask">
      <div className="nx-bubble">
        이 원칙대로 시작할까요?
        {[...principles, ...forbidden.map((line) => `하지 않음: ${line}`)].length > 0 && (
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
            {principles.map((line) => (
              <li key={`p:${line}`}>{line}</li>
            ))}
            {forbidden.map((line) => (
              <li key={`f:${line}`}>하지 않음: {line}</li>
            ))}
          </ul>
        )}
        {requireApprovalIf.length > 0 && (
          <div className="nx-meta" style={{ marginTop: 6 }}>
            다시 묻는 때 · {requireApprovalIf.join(", ")}
          </div>
        )}
      </div>
      <div className="nx-chips">
        <button
          className="nx-chip"
          data-variant="primary"
          type="button"
          aria-busy={change.busy === "start"}
          disabled={change.busy !== null}
          onClick={() =>
            change.run("start", "계획대로 시작해요.", () =>
              app.api.approveIntentContract(contract.id),
            )
          }
        >
          {change.busy === "start" ? "보내는 중…" : "이대로 시작"}
        </button>
      </div>
      <span className="nx-meta">고칠 점은 대화 입력창에 말하면 총괄이 계획을 고쳐요.</span>
    </div>
  );
}

/** One thing that waits for the person, ready to finish where it is. */
export function AskItem({ item }: { readonly item: InboxItem }): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const change = useChange();
  switch (item.kind) {
    case "approval":
      return <ApprovalAsk agent={item.agent} approval={item.approval} />;
    case "handoff":
      return <HandoffAsk handoff={item.handoff} />;
    case "contract":
      return <ContractAsk contract={item.contract} />;
    case "stall":
      return (
        <div className="nx-ask">
          <div className="nx-bubble">{stallText(item.stall.cause)}.</div>
          <div className="nx-chips">
            <button
              className="nx-chip"
              data-variant="primary"
              type="button"
              disabled={change.busy !== null}
              aria-busy={change.busy === "nudge"}
              onClick={() =>
                change.run("nudge", "총괄을 다시 깨웠어요.", () =>
                  app.api.nudgeProject(item.projectId),
                )
              }
            >
              다시 깨우기
            </button>
          </div>
        </div>
      );
    case "job":
      return (
        <div className="nx-ask">
          <div className="nx-bubble">다 됐다고 해요. 결과를 확인해 주세요.</div>
          <div className="nx-chips">
            <button
              className="nx-chip"
              data-variant="primary"
              type="button"
              onClick={() => next.openJob(item.job.goal.id)}
            >
              결과 보기
            </button>
          </div>
        </div>
      );
  }
}
