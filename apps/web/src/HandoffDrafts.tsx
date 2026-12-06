import type { WorkDraft } from "@naru/contracts/naru-agent/v1";
import { useState } from "react";
import { useAgentApp } from "./agent-context";
import type { HandoffDrafts } from "./api";
import { versionMoved } from "./handoff-drafts";

/**
 * What a request asks the person to look at (AP-D079): its alternatives as drafts side by side,
 * which pick an option, or the draft it is about, said again when the work place moved on.
 */
export function HandoffDraftView({
  drafts,
  chosen,
  onChoose,
}: {
  readonly drafts: HandoffDrafts | null;
  readonly chosen: string | null;
  readonly onChoose?: (label: string) => void;
}): React.JSX.Element | null {
  if (drafts === null) return null;
  const moved = versionMoved(drafts);
  // The current draft's picture, unless it already shows as one of the alternatives.
  const pictured = drafts.options.some((option) => option.draft.id === drafts.current?.id);
  return (
    <section className="ag-sheet-section ag-handoff-drafts">
      {drafts.options.length > 0 && (
        <>
          <h3>대안 {drafts.options.length}개</h3>
          <div className="ag-handoff-alternatives" data-count={drafts.options.length}>
            {drafts.options.map((option) => (
              <button
                key={option.label}
                className="ag-handoff-alternative"
                type="button"
                aria-pressed={chosen === option.label}
                disabled={onChoose === undefined}
                onClick={() => onChoose?.(option.label)}
              >
                <DraftImage draft={option.draft} />
                <span>
                  <strong>{option.draft.label ?? option.label}</strong> · {option.draft.seq}번 판
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      {drafts.current !== null && (
        <div className="ag-handoff-version" data-moved={moved}>
          <p>
            확인할 판: <strong>{drafts.current.seq}번</strong>
            {drafts.current.label ? ` · ${drafts.current.label}` : ""}
          </p>
          {moved && (
            <p className="ag-handoff-moved" role="status">
              요청한 뒤 판이 {drafts.asked!.seq}번에서 {drafts.current.seq}번으로 바뀌었습니다. 지금
              판을 보고 답해 주세요.
            </p>
          )}
          {!pictured && <DraftImage draft={drafts.current} />}
        </div>
      )}
    </section>
  );
}

function DraftImage({ draft }: { readonly draft: WorkDraft }): React.JSX.Element {
  const app = useAgentApp();
  const [failed, setFailed] = useState(false);
  if (draft.picture !== "taken" || failed) {
    return <span className="ag-draft-none">사진 없음</span>;
  }
  return (
    <img
      className="ag-draft-picture"
      src={app.api.draftPictureUrl(draft.id)}
      alt={`${draft.seq}번 판 미리보기 사진`}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}
