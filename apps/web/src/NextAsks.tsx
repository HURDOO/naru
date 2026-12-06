import type { AgentSession, Handoff, IntentContract } from "@naru/contracts/naru-agent/v1";
import { useState } from "react";
import { useAgentApp } from "./agent-context";
import { approvalKindLabel, handoffKindLabel } from "./agent-labels";
import type { InboxItem } from "./agent-model";
import type { AgentPendingApproval } from "./api";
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
  const app = useAgentApp();
  const change = useChange();
  const options = handoff.payload.options;
  const [writing, setWriting] = useState(options.length === 0);
  const [text, setText] = useState("");
  const recommended = (label: string) => handoff.payload.recommendation.includes(label);
  const answer = (decision: string, option: string | null) =>
    change.run(option ?? "text", "답을 보냈어요.", () =>
      app.api.resolveHandoff(handoff.id, decision, option, handoff.draftId ?? null),
    );
  return (
    <div className="nx-ask">
      <div className="nx-bubble">
        {handoff.payload.reason}
        {options.length === 0 && handoff.payload.recommendation !== "" && (
          <div className="nx-meta" style={{ marginTop: 6 }}>
            추천 · {handoff.payload.recommendation}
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
              onClick={() => answer(option.label, option.label)}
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
      {writing ? (
        <form
          className="nx-answer"
          onSubmit={(event) => {
            event.preventDefault();
            const decision = text.trim();
            if (decision === "") return;
            answer(decision, null);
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
      ) : (
        <button className="nx-link" type="button" onClick={() => setWriting(true)}>
          다르게 답하기
        </button>
      )}
      <span className="nx-meta">{handoffKindLabel(handoff.kind)}</span>
    </div>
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
