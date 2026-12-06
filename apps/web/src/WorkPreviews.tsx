import { useCallback, useEffect, useState } from "react";
import { useAgentApp } from "./agent-context";
import type { WorkPreviewView } from "./api";
import { DraftStrip } from "./DraftStrip";
import { PreviewFrame } from "./PreviewFrame";
import { PREVIEW_STATE_LABELS, previewBehind, previewNote, shortCommit } from "./work-previews";

const PREVIEW_POLL_MS = 5_000;

/**
 * 미리보기 (AP-D062, AP-D073): each work place of these projects has one address that stays
 * through new versions and restarts. It shows whether it answers, the commit it serves and
 * whether the work place moved on since, and opens here, in a new tab or as its server log.
 */
export function WorkPreviewList({
  projectIds,
}: {
  readonly projectIds: readonly string[];
}): React.JSX.Element | null {
  const { previews, refresh } = useWorkPreviews();
  const shown = previews.filter((preview) => projectIds.includes(preview.projectId));
  if (shown.length === 0) return null;
  return (
    <section className="ag-previews" aria-label="미리보기">
      {shown.map((preview) => (
        <PreviewRow key={preview.workProjectId} preview={preview} onChanged={refresh} />
      ))}
    </section>
  );
}

/** Every work place's preview, re-read while shown. */
function useWorkPreviews(): {
  readonly previews: readonly WorkPreviewView[];
  readonly refresh: () => void;
} {
  const { api } = useAgentApp();
  const [previews, setPreviews] = useState<readonly WorkPreviewView[]>([]);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((count) => count + 1), []);
  useEffect(() => {
    let live = true;
    const read = () =>
      void api.previews().then(
        (result) => live && setPreviews(result.previews),
        () => undefined,
      );
    read();
    const timer = setInterval(read, PREVIEW_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, tick]);
  return { previews, refresh };
}

function PreviewRow({
  preview,
  onChanged,
}: {
  readonly preview: WorkPreviewView;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const app = useAgentApp();
  const [open, setOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const url = preview.url ?? preview.tailnetUrl;
  const behind = previewBehind(preview);
  const note = previewNote(preview);
  const act = (label: string, action: () => Promise<unknown>) =>
    void app.act(label, action).then((done) => {
      if (!done) return;
      setReload((count) => count + 1);
      onChanged();
    });
  return (
    <div className="ag-preview" data-state={preview.state}>
      <div className="ag-preview-head">
        <span className="ag-preview-name">미리보기 · {preview.name}</span>
        <span className="ag-preview-state" data-state={preview.state}>
          {PREVIEW_STATE_LABELS[preview.state]}
        </span>
        <span className="ag-preview-commit" title={preview.commit ?? undefined}>
          {shortCommit(preview.commit)}
        </span>
        {behind && <span className="ag-preview-behind">낡음</span>}
      </div>
      {url === null ? (
        <p className="ag-muted">이 컴퓨터의 내부망 주소를 찾지 못했습니다.</p>
      ) : (
        <a className="ag-preview-url" href={url} target="_blank" rel="noopener noreferrer">
          {url.replace(/^http:\/\//u, "")}
          <span className="sr-only"> (새 탭)</span>
        </a>
      )}
      {note !== null && <p className="ag-preview-note">{note}</p>}
      <div className="ag-preview-actions">
        {url !== null && (
          <button
            className="ag-button"
            type="button"
            aria-pressed={open}
            onClick={() => setOpen((shown) => !shown)}
          >
            {open ? "미리보기 닫기" : "여기서 보기"}
          </button>
        )}
        <button
          className="ag-button"
          type="button"
          disabled={!app.mutationAllowed}
          onClick={() =>
            act(`${preview.name} 미리보기를 다시 띄웠습니다.`, () =>
              app.api.restartPreview(preview.workProjectId),
            )
          }
        >
          {preview.state === "off" ? "켜기" : "다시 띄우기"}
        </button>
        {preview.paneId !== null && (
          <button
            className="ag-button"
            type="button"
            onClick={() => app.openPane(preview.paneId!, preview.projectId)}
          >
            서버 로그
          </button>
        )}
        {preview.state !== "off" && (
          <button
            className="ag-button"
            type="button"
            disabled={!app.mutationAllowed}
            onClick={() =>
              act(`${preview.name} 미리보기를 껐습니다.`, () =>
                app.api.stopPreview(preview.workProjectId),
              )
            }
          >
            끄기
          </button>
        )}
      </div>
      <DraftStrip workProjectId={preview.workProjectId} name={preview.name} />
      {open && url !== null && (
        <div className="ag-result-preview">
          <PreviewFrame
            api={app.api}
            url={url}
            reload={reload}
            title={`${preview.name} 미리보기: ${url}`}
          />
        </div>
      )}
    </div>
  );
}
