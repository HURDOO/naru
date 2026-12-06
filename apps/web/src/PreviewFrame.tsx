import type { OpenPreviewResponse } from "@naru/contracts";
import { useEffect, useRef, useState } from "react";
import { ApiFailure } from "./api";
import type { NaruApi } from "./api";
import { isolatedFramesSupported, previewHref } from "./preview-address";

/** The part of the API a preview needs; a test supplies its own. */
export type PreviewApi = Pick<
  NaruApi,
  "browserPreviewAvailable" | "openPreview" | "previewEntryUrl"
>;

/** How often a shown preview renews its slot; the lease is three times longer (AP-D054). */
const RENEW_INTERVAL_MS = 40_000;
/** Scripts and forms of the previewed server run; popups, downloads and top navigation do not. */
const FRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms";

type PreviewState =
  | { readonly kind: "opening" }
  | { readonly kind: "shown"; readonly entry: string }
  /** This address cannot be shown here; a new tab can still open it. */
  | { readonly kind: "refused"; readonly message: string }
  /** Something that may pass: every slot busy, the network, an expired login. */
  | { readonly kind: "failed"; readonly message: string };

export interface PreviewFrameProps {
  readonly api: PreviewApi;
  /** The address to show, as typed or attached. */
  readonly url: string;
  /** The accessible name of the frame. */
  readonly title: string;
  /** Changing it loads the preview again from its address. */
  readonly reload?: number;
  /** The person clicked or tabbed into the previewed page. */
  readonly onEnterFrame?: () => void;
}

/**
 * A server on this computer, shown inside the page through the Gateway's preview entrance
 * (AP-D054, PI-D021). The frame is credentialless and sandboxed: the previewed page never gets
 * Naru's login cookie and cannot reach the page around it.
 */
export function PreviewFrame(props: PreviewFrameProps): React.JSX.Element {
  const [attempt, setAttempt] = useState(0);
  const unsupported = !isolatedFramesSupported()
    ? "이 브라우저는 미리보기를 Naru와 분리해 여는 기능이 없어 화면 안에 넣지 않습니다. Chrome 계열 브라우저에서는 여기서 열립니다."
    : !props.api.browserPreviewAvailable()
      ? "이 설치에는 미리보기 출입구가 없어 화면 안에 넣을 수 없습니다."
      : null;
  if (unsupported !== null) {
    return <PreviewNotice kind="refused" message={unsupported} url={props.url} />;
  }
  // A new address, a reload or a retry starts over from "opening".
  return (
    <PreviewSession
      key={`${props.url}\n${props.reload ?? 0}\n${attempt}`}
      {...props}
      onRetry={() => setAttempt((count) => count + 1)}
    />
  );
}

function PreviewSession(
  props: PreviewFrameProps & { readonly onRetry: () => void },
): React.JSX.Element {
  const { api, url, title, onEnterFrame } = props;
  const [state, setState] = useState<PreviewState>({ kind: "opening" });
  const [loaded, setLoaded] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const enterFrame = useRef(onEnterFrame);
  useEffect(() => {
    enterFrame.current = onEnterFrame;
  }, [onEnterFrame]);

  useEffect(() => {
    let stopped = false;
    let current: OpenPreviewResponse | null = null;
    const refuse = (failure: unknown): void => {
      if (stopped) return;
      const message = failure instanceof Error ? failure.message : "미리보기를 열지 못했습니다.";
      const permanent =
        failure instanceof ApiFailure &&
        (failure.code === "PREVIEW_TARGET_INVALID" || failure.code === "PREVIEW_UNAVAILABLE");
      setState({ kind: permanent ? "refused" : "failed", message });
    };
    const enter = async (preview: OpenPreviewResponse): Promise<void> => {
      const entry = await api.previewEntryUrl(preview);
      if (stopped) return;
      current = preview;
      setLoaded(false);
      setState({ kind: "shown", entry });
    };
    void api.openPreview(url).then(enter).catch(refuse);

    // The slot is kept while the page shows it. If it went to another address meanwhile, or
    // Naru restarted, the answer names a new slot or binding and the frame enters again.
    const renew = (): void => {
      if (stopped || current === null || document.visibilityState !== "visible") return;
      const held = current;
      api
        .openPreview(url)
        .then((next) => {
          if (stopped || (next.origin === held.origin && next.binding === held.binding)) return;
          return enter(next);
        })
        .catch((failure: unknown) => {
          if (failure instanceof ApiFailure && failure.code === "PREVIEW_BUSY") refuse(failure);
        });
    };
    const timer = window.setInterval(renew, RENEW_INTERVAL_MS);
    document.addEventListener("visibilitychange", renew);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [api, url]);

  const entry = state.kind === "shown" ? state.entry : null;
  const frameTitle = useRef(title);
  useEffect(() => {
    frameTitle.current = title;
  }, [title]);
  useEffect(() => {
    const container = holder.current;
    if (entry === null || container === null) return;
    // Built by hand so that isolation is set before the frame starts loading.
    const frame = document.createElement("iframe");
    (frame as HTMLIFrameElement & { credentialless: boolean }).credentialless = true;
    frame.setAttribute("sandbox", FRAME_SANDBOX);
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.title = frameTitle.current;
    frame.className = "preview-frame";
    frame.addEventListener("load", () => setLoaded(true));
    frame.src = entry;
    container.replaceChildren(frame);
    // A click inside another origin's frame never reaches this page; focus moving there does.
    const entered = (): void => {
      if (document.activeElement === frame) enterFrame.current?.();
    };
    window.addEventListener("blur", entered);
    return () => {
      window.removeEventListener("blur", entered);
      frame.remove();
    };
  }, [entry]);

  if (state.kind === "refused" || state.kind === "failed") {
    return (
      <PreviewNotice
        kind={state.kind}
        message={state.message}
        url={url}
        {...(state.kind === "failed" ? { onRetry: props.onRetry } : {})}
      />
    );
  }
  return (
    <div className="preview-frame-holder" data-loaded={loaded}>
      {!loaded && (
        <p className="preview-loading" role="status">
          미리보기를 여는 중…
        </p>
      )}
      <div className="preview-frame-slot" ref={holder} />
    </div>
  );
}

function PreviewNotice({
  kind,
  message,
  url,
  onRetry,
}: {
  readonly kind: "refused" | "failed";
  readonly message: string;
  readonly url: string;
  readonly onRetry?: () => void;
}): React.JSX.Element {
  const href = previewHref(url);
  return (
    <div className="preview-notice" role={kind === "failed" ? "alert" : "note"}>
      <p>{message}</p>
      <div className="preview-notice-actions">
        {onRetry !== undefined && (
          <button type="button" onClick={onRetry}>
            다시 시도
          </button>
        )}
        {href !== null && (
          <a className="preview-new-tab" href={href} target="_blank" rel="noopener noreferrer">
            새 탭으로 열기
          </a>
        )}
      </div>
    </div>
  );
}
