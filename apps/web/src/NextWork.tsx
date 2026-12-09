import { useMemo, useState } from "react";
import { useAgentApp } from "./agent-context";
import type { AgentJob, WorkPreviewView } from "./api";
import { DraftStrip } from "./DraftStrip";
import { useNextScreen } from "./next-context";
import { jobPreviews } from "./next-model";
import { Chevron } from "./NextConversation";
import { PreviewFrame } from "./PreviewFrame";
import { PREVIEW_STATE_LABELS, previewBehind, shortCommit } from "./work-previews";

/**
 * A job's work place beside its conversation (AP-T35 step 2): the preview of each of its work
 * places, shown here through the Gateway's preview entrance (AP-D054), with its drafts under it.
 * The person keeps talking on the left while they look on the right; on a phone it takes the
 * screen, with a way back.
 */
export function WorkPlace({
  job,
  focus,
  onClose,
}: {
  readonly job: AgentJob;
  /** The work place to show first, when the person opened it from one. */
  readonly focus: string | null;
  readonly onClose: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const next = useNextScreen();
  const shown = useMemo(() => jobPreviews(next.previews, job), [next.previews, job]);
  const [chosen, setChosen] = useState<string | null>(focus);
  const [reload, setReload] = useState(0);
  const preview = shown.find((each) => each.workProjectId === chosen) ?? shown[0];
  const url = preview === undefined ? null : (preview.url ?? preview.tailnetUrl);
  const act = (label: string, action: () => Promise<unknown>) =>
    next.guard(() => {
      void app.act(label, action).then((done) => {
        if (!done) return;
        setReload((count) => count + 1);
        next.refreshPreviews();
      });
    });

  return (
    <aside className="nx-thread nx-work" aria-label="미리보기">
      <header className="nx-head">
        <button className="nx-icon nx-back" type="button" aria-label="대화로" onClick={onClose}>
          <Chevron />
        </button>
        <div className="nx-head-text">
          <h1>미리보기{preview === undefined ? "" : ` · ${preview.name}`}</h1>
          {preview !== undefined && (
            <p>
              {PREVIEW_STATE_LABELS[preview.state]} · {shortCommit(preview.commit)}
              {previewBehind(preview) ? " · 작업이 더 나아갔어요" : ""}
            </p>
          )}
        </div>
        <button className="nx-icon" type="button" aria-label="미리보기 닫기" onClick={onClose}>
          <Close />
        </button>
      </header>
      {shown.length > 1 && (
        <div className="nx-chips nx-work-places" role="group" aria-label="작업 자리">
          {shown.map((each) => (
            <button
              key={each.workProjectId}
              className="nx-chip"
              type="button"
              aria-pressed={each === preview}
              onClick={() => setChosen(each.workProjectId)}
            >
              {each.name}
            </button>
          ))}
        </div>
      )}
      {preview === undefined ? (
        <p className="nx-empty nx-work-empty">
          이 일에는 아직 미리보기가 없어요. 총괄에게 미리보기를 띄워 달라고 하면 여기 보여요.
        </p>
      ) : (
        <>
          <div className="nx-work-bar">
            {note(preview) !== null && <p className="nx-work-note">{note(preview)}</p>}
            <div className="nx-chips">
              {url !== null && preview.state !== "off" && (
                <button
                  className="nx-chip"
                  type="button"
                  onClick={() => setReload((count) => count + 1)}
                >
                  새로고침
                </button>
              )}
              <button
                className="nx-chip"
                type="button"
                onClick={() =>
                  act(`${preview.name} 미리보기를 다시 띄웠어요.`, () =>
                    app.api.restartPreview(preview.workProjectId),
                  )
                }
              >
                {preview.state === "off" ? "켜기" : "다시 띄우기"}
              </button>
              {preview.paneId !== null && (
                <button
                  className="nx-chip"
                  type="button"
                  title="옛 화면의 작업공간에서 열려요"
                  onClick={() => app.openPane(preview.paneId!, preview.projectId)}
                >
                  서버 로그
                </button>
              )}
              {preview.state !== "off" && (
                <button
                  className="nx-chip"
                  data-variant="quiet"
                  type="button"
                  onClick={() =>
                    act(`${preview.name} 미리보기를 껐어요.`, () =>
                      app.api.stopPreview(preview.workProjectId),
                    )
                  }
                >
                  끄기
                </button>
              )}
            </div>
          </div>
          <div className="nx-work-frame">
            {url === null ? (
              <p className="nx-empty">이 컴퓨터의 내부망 주소를 찾지 못해 열 수 없어요.</p>
            ) : preview.state === "off" ? (
              <p className="nx-empty">꺼 두었어요. 켜면 같은 주소로 다시 떠요.</p>
            ) : (
              <PreviewFrame
                key={preview.workProjectId}
                api={app.api}
                url={url}
                reload={reload}
                title={`${preview.name} 미리보기`}
              />
            )}
          </div>
          <div className="nx-work-drafts">
            <DraftStrip workProjectId={preview.workProjectId} name={preview.name} />
          </div>
        </>
      )}
    </aside>
  );
}

/** What the person should know beyond the state, in the new screen's words; null otherwise. */
function note(preview: WorkPreviewView): string | null {
  switch (preview.state) {
    case "not-answering":
      return "서버는 떠 있는데 주소가 응답하지 않아요. 서버 로그를 보거나 다시 띄워 보세요.";
    case "failing":
      return "띄우자마자 끝나기를 되풀이해서 다시 띄우지 않고 기다려요. 서버 로그에 마지막 출력이 있어요.";
    case "running":
    case "starting":
    case "ended":
    case "off":
      return null;
  }
}

function Close(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}
