import { useContext, useEffect, useState } from "react";
import { AgentAppContext } from "./agent-context";
import { messageOf } from "./agent-data";
import { Icon } from "./agent-ui";
import { attachmentProjectId, type CheckAttachment } from "./check-arrangement";
import { SafeMarkdown } from "./document-markdown";
import { PreviewFrame } from "./PreviewFrame";

/**
 * The attachment place of the check arrangement (AP-D048 step 4): files and documents the agent
 * attached, read where the agent works (AP-D049), and preview links that open in a new tab or,
 * for a server on this computer, right here (AP-D054). It only reads; editing stays in a Files
 * Pane.
 */
export function CheckAttachments({
  attachments,
  active,
  onActivate,
}: {
  readonly attachments: readonly CheckAttachment[];
  readonly active: boolean;
  readonly onActivate: () => void;
}): React.JSX.Element {
  const app = useContext(AgentAppContext);
  const readable = attachments.filter(
    (entry): entry is CheckAttachment & { attachment: { kind: "file" | "doc"; path: string } } =>
      entry.attachment.kind === "file" || entry.attachment.kind === "doc",
  );
  const links = attachments.filter(
    (entry): entry is CheckAttachment & { attachment: { kind: "url"; url: string } } =>
      entry.attachment.kind === "url",
  );
  const [chosen, setChosen] = useState<string | null>(null);
  // A preview link the person chose to see here instead of in a new tab (AP-D054).
  const preview = links.find((entry) => keyOf(entry) === chosen);
  const selected =
    preview === undefined
      ? (readable.find((entry) => keyOf(entry) === chosen) ?? readable[0])
      : undefined;
  const [reload, setReload] = useState(0);
  const requester = (entry: CheckAttachment) =>
    entry.handoff.requestedBy.kind === "agent"
      ? app?.agentById(entry.handoff.requestedBy.agentSessionId)
      : undefined;
  const many = new Set(attachments.map((entry) => entry.handoff.id)).size > 1;
  const from = (entry: CheckAttachment): string => {
    const agent = requester(entry);
    return many && agent !== undefined && app !== null ? `${app.identity(agent).name} · ` : "";
  };

  return (
    <section
      className={`pane-surface ws-check-attachments ${active ? "is-active" : ""}`}
      aria-label="확인 요청 첨부"
      data-active={active}
      onPointerDown={onActivate}
      onFocusCapture={onActivate}
    >
      <header className="pane-toolbar">
        <div className="pane-identity">
          <span className="ws-check-attachments-glyph" aria-hidden="true">
            <Icon name="paperclip" size={14} />
          </span>
          <div>
            <strong>첨부</strong>
            <span>
              {preview !== undefined
                ? `${from(preview)}${preview.attachment.url} · 미리보기`
                : selected === undefined
                  ? "열어 볼 것"
                  : `${from(selected)}${selected.attachment.path} · 작업 위치에서 읽음`}
            </span>
          </div>
        </div>
        <div className="pane-actions">
          {(selected !== undefined || preview !== undefined) && (
            <button
              className="icon-button"
              type="button"
              aria-label="첨부 다시 읽기"
              title="다시 읽기"
              onClick={() => setReload((count) => count + 1)}
            >
              <Icon name="refresh" size={14} />
            </button>
          )}
        </div>
      </header>
      <div className="ws-check-attachments-body">
        <ul className="ws-check-attachment-list" aria-label="열어 볼 것">
          {readable.map((entry) => (
            <li key={keyOf(entry)}>
              <button
                type="button"
                aria-pressed={entry === selected}
                onClick={() => setChosen(keyOf(entry))}
                title={entry.attachment.path}
              >
                <Icon name="file" size={14} />
                <span className="ws-check-attachment-name">
                  {from(entry)}
                  {entry.attachment.label ?? fileName(entry.attachment.path)}
                </span>
              </button>
            </li>
          ))}
          {links.map((entry) => (
            <li key={keyOf(entry)} className="ws-check-attachment-link">
              <a href={entry.attachment.url} target="_blank" rel="noopener noreferrer">
                <Icon name="globe" size={14} />
                <span className="ws-check-attachment-name">
                  {from(entry)}
                  {entry.attachment.label ?? entry.attachment.url}
                </span>
                <Icon name="external" size={12} className="ws-check-attachment-out" />
                <span className="sr-only">(새 탭)</span>
              </a>
              {entry.attachment.url.startsWith("http://") && (
                <button
                  type="button"
                  className="ws-check-attachment-here"
                  aria-pressed={entry === preview}
                  onClick={() => setChosen(entry === preview ? null : keyOf(entry))}
                >
                  {entry === preview ? "닫기" : "여기서 보기"}
                </button>
              )}
            </li>
          ))}
        </ul>
        {preview !== undefined && app !== null && (
          <div className="ws-check-attachment-preview">
            <PreviewFrame
              key={`${keyOf(preview)}:${reload}`}
              api={app.api}
              url={preview.attachment.url}
              title={`첨부 미리보기: ${preview.attachment.url}`}
              onEnterFrame={onActivate}
            />
          </div>
        )}
        {selected !== undefined && app !== null && (
          <AttachmentContent
            key={`${keyOf(selected)}:${selected.handoff.round ?? 1}:${reload}`}
            projectId={attachmentProjectId(selected.handoff, requester(selected))}
            kind={selected.attachment.kind}
            path={selected.attachment.path}
          />
        )}
      </div>
    </section>
  );
}

type Loaded =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly source: string }
  | { readonly state: "failed"; readonly message: string };

function AttachmentContent({
  projectId,
  kind,
  path,
}: {
  readonly projectId: string | null;
  readonly kind: "file" | "doc";
  readonly path: string;
}): React.JSX.Element {
  const api = useContext(AgentAppContext)?.api;
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  useEffect(() => {
    if (api === undefined || projectId === null) return;
    let stopped = false;
    const read =
      kind === "doc"
        ? api.document(projectId, path).then((document) => document.source)
        : api.file(projectId, path).then((file) => file.source);
    read.then(
      (source) => !stopped && setLoaded({ state: "ready", source }),
      (failure: unknown) => !stopped && setLoaded({ state: "failed", message: messageOf(failure) }),
    );
    return () => {
      stopped = true;
    };
  }, [api, kind, path, projectId]);

  if (projectId === null) {
    return <p className="ws-check-attachment-note">이 첨부를 읽을 위치를 찾지 못했습니다.</p>;
  }
  if (loaded.state === "loading") {
    return (
      <p className="ws-check-attachment-note" role="status">
        읽는 중…
      </p>
    );
  }
  if (loaded.state === "failed") {
    return (
      <p className="ws-check-attachment-note" role="alert">
        {loaded.message}
      </p>
    );
  }
  return (
    <div className="ws-check-attachment-content" tabIndex={0} aria-label={`${path} 내용`}>
      {kind === "doc" || path.toLowerCase().endsWith(".md") ? (
        <SafeMarkdown markdown={loaded.source} />
      ) : (
        <pre>
          <code>{loaded.source}</code>
        </pre>
      )}
    </div>
  );
}

function keyOf(entry: CheckAttachment): string {
  const attachment = entry.attachment;
  return `${entry.handoff.id}:${attachment.kind}:${attachment.kind === "url" ? attachment.url : attachment.path}`;
}

function fileName(path: string): string {
  return path.split("/").at(-1) ?? path;
}
