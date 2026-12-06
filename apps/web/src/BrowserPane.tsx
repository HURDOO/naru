import type { Pane } from "@naru/contracts";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { NaruApi } from "./api";
import { previewHref } from "./preview-address";
import { PreviewFrame } from "./PreviewFrame";

interface BrowserPaneProps {
  pane: Pane;
  active: boolean;
  panelId: string;
  tabPanel: boolean;
  api: NaruApi;
  mutationAllowed: boolean;
  toolbarExtras?: ReactNode;
  onActivate: () => void;
  onFocus?: () => void;
  onClose: () => Promise<boolean>;
  onViewStateChange: (pane: Pane) => void;
}

/**
 * A Pane that shows a server running on this computer (AP-D054). It knows the address it opened,
 * not where the previewed page went afterwards: that page is another origin.
 */
export function BrowserPane(props: BrowserPaneProps): React.JSX.Element {
  const { api, onViewStateChange, pane } = props;
  const stored = pane.viewState.browserUrl ?? "";
  const [shown, setShown] = useState(stored);
  const [typed, setTyped] = useState(stored);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const addressId = useId();
  const lastStored = useRef(stored);

  // Another device changed this Pane's address.
  useEffect(() => {
    if (stored === lastStored.current) return;
    lastStored.current = stored;
    setShown(stored);
    setTyped(stored);
  }, [stored]);

  const go = (event: FormEvent): void => {
    event.preventDefault();
    const address = typed.trim();
    if (address === "") return;
    setNotice(null);
    if (address === shown) {
      setReload((count) => count + 1);
      return;
    }
    setShown(address);
    lastStored.current = address;
    api.updatePaneViewState(pane.id, { browserUrl: address }).then(onViewStateChange, () => {
      setNotice("주소를 저장하지 못했습니다. 이 화면에서는 계속 볼 수 있습니다.");
    });
  };
  const href = previewHref(shown);

  return (
    <section
      className={`browser-pane pane-surface ${props.active ? "is-active" : ""}`}
      id={props.panelId}
      role={props.tabPanel ? "tabpanel" : "region"}
      aria-label={`${pane.title} 브라우저`}
      tabIndex={-1}
      data-pane-id={pane.id}
      data-pane-kind={pane.kind}
      data-active={props.active}
      onPointerDown={props.onActivate}
      onFocusCapture={props.onFocus ?? props.onActivate}
    >
      <header className="pane-toolbar">
        <div className="pane-identity">
          <span className="browser-glyph" aria-hidden="true">
            ◎
          </span>
          <div>
            <strong>{pane.title}</strong>
            <span>{shown === "" ? "이 컴퓨터의 서버 미리보기" : shown}</span>
          </div>
        </div>
        <div className="pane-actions">
          {props.toolbarExtras}
          <button
            className="icon-button danger-hover"
            type="button"
            aria-label={`${pane.title} 닫기`}
            disabled={!props.mutationAllowed}
            onClick={(event) => {
              const trigger = event.currentTarget;
              void props.onClose().then((closed) => {
                if (!closed && trigger.isConnected) trigger.focus();
              });
            }}
          >
            ×
          </button>
        </div>
      </header>

      <form className="browser-address" onSubmit={go}>
        <label className="sr-only" htmlFor={addressId}>
          {pane.title} 주소
        </label>
        <input
          id={addressId}
          type="text"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="localhost:5173"
          value={typed}
          maxLength={2048}
          onChange={(event) => setTyped(event.target.value)}
        />
        <button type="submit" disabled={typed.trim() === ""}>
          열기
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label={`${pane.title} 새로 고침`}
          title="새로 고침"
          disabled={shown === ""}
          onClick={() => setReload((count) => count + 1)}
        >
          ↻
        </button>
        {href !== null && (
          <a
            className="icon-button"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${pane.title} 새 탭으로 열기`}
            title="새 탭으로 열기"
          >
            ↗
          </a>
        )}
      </form>
      {notice !== null && (
        <p className="browser-notice" role="alert">
          {notice}
        </p>
      )}

      <div className="browser-pane-body">
        {shown === "" ? (
          <div className="preview-notice" role="note">
            <p>
              이 컴퓨터에서 뜬 서버의 주소를 넣으면 여기서 엽니다. 예: <code>localhost:5173</code>
            </p>
          </div>
        ) : (
          <PreviewFrame
            api={api}
            url={shown}
            title={`${pane.title} 미리보기: ${shown}`}
            reload={reload}
            onEnterFrame={props.onActivate}
          />
        )}
      </div>
    </section>
  );
}
