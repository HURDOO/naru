import { useState } from "react";
import type { PaneMessage } from "@naru/contracts/naru-agent/v1";
import type { NaruApi, PaneHandoverView } from "./api";
import { messageOf } from "./agent-data";
import { paneMessageInput } from "./conversation-map";
import type { PaneInput } from "./TerminalPane";

/**
 * 보낸 말 (AP-D080): what another conversation said to this one by name. [입력칸에 넣기] pastes
 * `[name] text` into this Pane's input without Enter, so the person sends it, adds to it or
 * clears it there; Naru never types into their Pane on its own.
 */
export function PaneMessageBar({
  messages,
  input,
  api,
  mutationAllowed,
  onChanged,
}: {
  readonly messages: readonly PaneMessage[];
  readonly input: PaneInput;
  readonly api: NaruApi;
  readonly mutationAllowed: boolean;
  readonly onChanged: () => void;
}): React.JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const message = messages[0];
  if (message === undefined) return null;
  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(null);
    void action().then(
      () => {
        setBusy(false);
        onChanged();
      },
      (error: unknown) => {
        setBusy(false);
        setFailure(messageOf(error));
      },
    );
  };
  const titleId = `pane-message-${message.id}`;
  return (
    <section className="handover-bar" data-kind="message" aria-labelledby={titleId}>
      <div className="handover-head">
        <strong id={titleId}>보낸 말</strong>
        <span>{message.fromName}에게서</span>
        {messages.length > 1 && <span className="handover-more">외 {messages.length - 1}개</span>}
      </div>
      <p className="handover-text">{message.text}</p>
      <div className="handover-actions">
        <button
          className="primary-button compact"
          type="button"
          disabled={!mutationAllowed || busy}
          onClick={() => {
            const refused = input.put(paneMessageInput(message));
            if (refused !== null) {
              setFailure(refused);
              return;
            }
            run(() => api.putPaneMessage(message.id));
          }}
        >
          입력칸에 넣기
        </button>
        <button
          className="secondary-button compact"
          type="button"
          disabled={!mutationAllowed || busy}
          onClick={() => run(() => api.dropPaneMessage(message.id))}
        >
          버리기
        </button>
      </div>
      <p className="handover-note">넣은 뒤 Enter를 눌러야 이 대화에 전해집니다.</p>
      {failure !== null && (
        <p className="handover-failure" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}

/**
 * 넘길 글 (AP-D075): what the agent in this Pane proposed to hand over to Naru, over the Pane.
 * Nothing is the person's words until they send it, as written or edited; dropping it leaves
 * nothing behind. The oldest one shows first.
 */
export function HandoverBar({
  handovers,
  api,
  mutationAllowed,
  onChanged,
}: {
  readonly handovers: readonly PaneHandoverView[];
  readonly api: NaruApi;
  readonly mutationAllowed: boolean;
  readonly onChanged: () => void;
}): React.JSX.Element | null {
  const handover = handovers[0];
  if (handover === undefined) return null;
  // Each handover starts from its own text.
  return (
    <HandoverCard
      key={handover.id}
      handover={handover}
      more={handovers.length - 1}
      api={api}
      mutationAllowed={mutationAllowed}
      onChanged={onChanged}
    />
  );
}

function HandoverCard({
  handover,
  more,
  api,
  mutationAllowed,
  onChanged,
}: {
  readonly handover: PaneHandoverView;
  readonly more: number;
  readonly api: NaruApi;
  readonly mutationAllowed: boolean;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(handover.text);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(null);
    void action().then(
      () => {
        setBusy(false);
        onChanged();
      },
      (error: unknown) => {
        setBusy(false);
        setFailure(messageOf(error));
      },
    );
  };
  const target =
    handover.kind === "ask" ? `${handover.to} 프로젝트에 맡기기` : `${handover.to}에게 말하기`;
  const titleId = `handover-${handover.id}`;
  return (
    <section className="handover-bar" aria-labelledby={titleId}>
      <div className="handover-head">
        <strong id={titleId}>넘길 글</strong>
        <span>{target}</span>
        {more > 0 && <span className="handover-more">외 {more}개</span>}
      </div>
      {editing ? (
        <textarea
          className="handover-text"
          value={text}
          rows={4}
          aria-label="넘길 글 고치기"
          onChange={(event) => setText(event.target.value)}
        />
      ) : (
        <p className="handover-text">{text}</p>
      )}
      <div className="handover-actions">
        <button
          className="primary-button compact"
          type="button"
          disabled={!mutationAllowed || busy || text.trim() === ""}
          onClick={() => run(() => api.sendHandover(handover.id, text.trim()))}
        >
          {handover.kind === "ask" ? "맡기기" : "보내기"}
        </button>
        <button
          className="secondary-button compact"
          type="button"
          aria-pressed={editing}
          disabled={!mutationAllowed || busy}
          onClick={() => setEditing((open) => !open)}
        >
          {editing ? "고치기 끝" : "고치기"}
        </button>
        <button
          className="secondary-button compact"
          type="button"
          disabled={!mutationAllowed || busy}
          onClick={() => run(() => api.dropHandover(handover.id))}
        >
          버리기
        </button>
      </div>
      <p className="handover-note">보내기 전에는 내 말로 남지 않습니다.</p>
      {failure !== null && (
        <p className="handover-failure" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
