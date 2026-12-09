import type { WorkDraft } from "@naru/contracts/naru-agent/v1";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAgentApp } from "./agent-context";
import { clock } from "./agent-model";
import { pickDraft } from "./work-previews";

const DRAFT_POLL_MS = 5_000;

/**
 * 시안 판 (AP-D063, AP-D076, AP-D078): a work place's drafts as pictures, oldest to newest, under
 * its preview. The person picks one to see it large or two to compare, and stars drafts. Going
 * back to a draft is the agent's: the person says so in the conversation.
 */
export function DraftStrip({
  workProjectId,
  name,
}: {
  readonly workProjectId: string;
  readonly name: string;
}): React.JSX.Element | null {
  const app = useAgentApp();
  const [drafts, setDrafts] = useState<readonly WorkDraft[]>([]);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const strip = useRef<HTMLOListElement | null>(null);
  const atEnd = useRef(true);

  useEffect(() => {
    let live = true;
    const read = () =>
      void app.api.drafts(workProjectId).then(
        (result) => live && setDrafts(result.drafts),
        () => undefined,
      );
    read();
    const timer = setInterval(read, DRAFT_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [app.api, workProjectId]);

  // The newest draft is in view unless the person scrolled back to older ones.
  useLayoutEffect(() => {
    const element = strip.current;
    if (element !== null && atEnd.current) element.scrollLeft = element.scrollWidth;
  }, [drafts.length]);

  if (drafts.length === 0) return null;
  const latest = drafts.at(-1)!;
  const shown = picked.flatMap((id) => drafts.find((draft) => draft.id === id) ?? []);
  const star = (draft: WorkDraft) =>
    void app
      .act(
        draft.starredAt === null ? `${draft.seq}번 판에 별표를 달았습니다.` : "별표를 뗐습니다.",
        () => app.api.starDraft(draft.id, draft.starredAt === null),
      )
      .then(() =>
        app.api.drafts(workProjectId).then(
          (result) => setDrafts(result.drafts),
          () => undefined,
        ),
      );

  return (
    <div className="ag-drafts" role="group" aria-label={`${name} 시안 판`}>
      <div className="ag-drafts-head">
        <span className="ag-drafts-title">시안 판 {drafts.length}</span>
        <span className="ag-muted">하나를 고르면 크게, 둘을 고르면 나란히 봅니다</span>
      </div>
      <ol
        ref={strip}
        className="ag-drafts-strip"
        onScroll={(event) => {
          const element = event.currentTarget;
          atEnd.current = element.scrollLeft + element.clientWidth >= element.scrollWidth - 8;
        }}
      >
        {drafts.map((draft) => (
          <li key={draft.id}>
            <button
              className="ag-draft"
              type="button"
              aria-pressed={picked.includes(draft.id)}
              onClick={() => setPicked((current) => pickDraft(current, draft.id))}
            >
              <DraftPicture draft={draft} />
              <span className="ag-draft-label">
                {draft.starredAt !== null && (
                  <span className="ag-draft-star" aria-label="별표">
                    ★
                  </span>
                )}
                {draft.seq}번{draft.id === latest.id ? " · 지금" : ""}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {shown.length > 0 && (
        <div className="ag-drafts-view" data-count={shown.length}>
          {shown.map((draft) => (
            <figure key={draft.id} className="ag-drafts-figure">
              <DraftPicture draft={draft} large />
              <figcaption>
                <span>
                  {draft.seq}번 판 · {clock(draft.createdAt)}
                </span>
                <button
                  className="ag-button"
                  type="button"
                  aria-pressed={draft.starredAt !== null}
                  disabled={!app.mutationAllowed}
                  onClick={() => star(draft)}
                >
                  {draft.starredAt === null ? "별표" : "별표 떼기"}
                </button>
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      <p className="ag-drafts-note">
        앞 판으로 돌아가거나 다시 띄우려면 대화에서 “{Math.max(1, latest.seq - 1)}번 판으로
        돌아가”처럼 말하세요. 에이전트가 되돌리고, 그 결과가 다음 판으로 쌓입니다.
      </p>
    </div>
  );
}

function DraftPicture({
  draft,
  large = false,
}: {
  readonly draft: WorkDraft;
  readonly large?: boolean;
}): React.JSX.Element {
  const app = useAgentApp();
  const [failed, setFailed] = useState(false);
  if (draft.picture !== "taken" || failed) {
    return (
      <span className="ag-draft-none" data-large={large}>
        사진 없음
      </span>
    );
  }
  return (
    <img
      className="ag-draft-picture"
      data-large={large}
      src={app.api.draftPictureUrl(draft.id)}
      alt={`${draft.seq}번 판 미리보기 사진`}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}
