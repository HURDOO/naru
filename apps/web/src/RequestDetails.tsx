import type { RoomView } from "@naru/contracts/naru-agent/v1/room";
import { blockedSteps } from "./return-model";
import { attachedDocument } from "./reading-model";
import { useStream } from "./stream-context";
import type { Handoff } from "@naru/contracts/naru-agent/v1";
import { useAgentApp } from "./agent-context";
import { ChatMarkdown } from "./agent-ui";
import type { HandoffDrafts } from "./api";
import { versionMoved } from "./handoff-drafts";
import { openAddressInTab, opensThroughEntrance } from "./preview-open";
import { requestDetails } from "./stream-model";

/**
 * A request's evidence under its card or bubble (F3), opened with "자세히": what the agent wrote
 * past the first paragraph, the draft to check, options, what to check and open, and what it
 * prepared, risks and keeps doing meanwhile.
 */
export function RequestDetails({
  id,
  handoff,
  drafts,
  view,
  onTerminal,
}: {
  readonly id: string;
  readonly handoff: Handoff;
  readonly drafts: HandoffDrafts | null;
  readonly view: RoomView;
  /** Opens the room's terminal for a process the request attaches. */
  readonly onTerminal?: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const stream = useStream();
  const details = requestDetails(handoff);
  const full = details.full;
  const blocked = blockedSteps(view, handoff);
  const original = view.goal.verbatim;
  const observations = handoff.payload.observations ?? [];
  const version = drafts?.current ?? drafts?.asked ?? null;
  return (
    <div className="d-req-more" id={id}>
      {(version !== null || details.round > 1) && (
        <p className="d-req-version">
          {version !== null && (
            <>
              확인할 판 <b>{version.seq}번</b>
              {version.label !== null && version.label !== undefined && ` · ${version.label}`}
              {version.picture === "taken" && (
                <>
                  {" "}
                  <a
                    className="d-faint-link"
                    href={app.api.draftPictureUrl(version.id)}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    사진 ↗
                  </a>
                </>
              )}
            </>
          )}
          {details.round > 1 && (
            <span className="d-faint">
              {version !== null ? " · " : ""}
              {details.round}차
            </span>
          )}
        </p>
      )}
      {full !== null && (
        <div className="d-req-full">
          <ChatMarkdown text={full} />
        </div>
      )}
      {original && original !== handoff.payload.reason && (
        <Part title="처음 부탁">
          <p className="d-original">{original}</p>
        </Part>
      )}
      {observations.length > 0 && (
        <Part title="작업자가 보고한 확인 결과">
          <ul>
            {observations.map((item, i) => (
              <li key={i} className={item.outcome === "problem" ? "d-warning" : undefined}>
                {item.check} · {item.result}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {details.options.length > 0 && (
        <Part title="선택지">
          <ul>
            {details.options.map((option) => (
              <li key={option.label}>
                <b>{option.label}</b>
                {option.recommended && <span className="d-warm"> · 추천</span>}
                {option.description !== "" && <span> · {option.description}</span>}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {details.recommendation !== null && (
        <Part title="추천">
          <p>{details.recommendation}</p>
        </Part>
      )}
      {details.checklist.length > 0 && (
        <Part title="확인할 것">
          <ul>
            {details.checklist.map((entry, index) => (
              <li key={`${index}-${entry}`}>{entry}</li>
            ))}
          </ul>
        </Part>
      )}
      {details.attachments.length > 0 && (
        <Part title="열어 볼 것">
          <ul>
            {details.attachments.map((attachment, index) => {
              const key = `${index}-${attachment.kind}`;
              if (attachment.kind === "url") {
                return (
                  <li key={key}>
                    <a
                      href={attachment.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      onClick={(event) => {
                        if (!opensThroughEntrance(app.api, attachment.url)) return;
                        event.preventDefault();
                        void openAddressInTab(app.api, attachment.url);
                      }}
                    >
                      {attachment.label ?? attachment.url} ↗
                    </a>
                  </li>
                );
              }
              if (attachment.kind === "process") {
                return (
                  <li key={key}>
                    {attachment.label ?? "터미널"}
                    {onTerminal !== undefined && (
                      <>
                        {" "}
                        <button className="d-link" type="button" onClick={onTerminal}>
                          방 터미널에서 열기
                        </button>
                      </>
                    )}
                  </li>
                );
              }
              const document = attachedDocument(view, handoff, attachment.path);
              return (
                <li key={key}>
                  {document ? (
                    <button
                      className="d-link"
                      type="button"
                      onClick={() => stream.openRoom(view.room.id, "doc", document.id)}
                    >
                      {attachment.label ?? document.title} 열기
                    </button>
                  ) : (
                    (attachment.label ?? attachment.path)
                  )}
                  {attachment.label !== undefined && (
                    <span className="d-mono d-faint"> {attachment.path}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </Part>
      )}
      {details.prepared.length > 0 && (
        <Part title="준비해 둔 것">
          <List entries={details.prepared} />
        </Part>
      )}
      {details.risks.length > 0 && (
        <Part title="위험">
          <List entries={details.risks} />
        </Part>
      )}
      {blocked.length > 0 && (
        <Part title="답을 기다리는 일">
          <List entries={blocked} />
        </Part>
      )}
      {handoff.payload.resumeCondition && (
        <Part title="다시 시작할 조건">
          <p>{handoff.payload.resumeCondition}</p>
        </Part>
      )}
      {details.continuing.length > 0 && (
        <Part title="그동안 계속하는 일">
          <List entries={details.continuing} />
        </Part>
      )}
    </div>
  );
}

/** Said on the card itself, not behind "자세히": the work place moved on since the request. */
export function MovedNotice({
  drafts,
}: {
  readonly drafts: HandoffDrafts | null;
}): React.JSX.Element | null {
  const app = useAgentApp();
  if (!versionMoved(drafts)) return null;
  const asked = drafts!.asked!;
  const current = drafts!.current!;
  return (
    <p className="d-moved" role="status">
      요청한 뒤 판이 {asked.seq}번에서 {current.seq}번으로 바뀌었어요. 지금 판을 보고 답해 주세요.
      {current.picture === "taken" && (
        <>
          {" "}
          <a
            className="d-faint-link"
            href={app.api.draftPictureUrl(current.id)}
            target="_blank"
            rel="noreferrer noopener"
          >
            {current.seq}번 판 사진 ↗
          </a>
        </>
      )}
    </p>
  );
}

function Part({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="d-req-part">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

function List({ entries }: { readonly entries: readonly string[] }): React.JSX.Element {
  return (
    <ul>
      {entries.map((entry, index) => (
        <li key={`${index}-${entry}`}>{entry}</li>
      ))}
    </ul>
  );
}
