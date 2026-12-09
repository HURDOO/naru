import type { AgentSession, PaneConversation } from "@naru/contracts/naru-agent/v1";
import { type FormEvent, useState } from "react";
import { useAgentApp } from "./agent-context";
import { ago } from "./agent-model";
import { Avatar } from "./agent-ui";
import { AgentRow } from "./ControlRoom";
import {
  paneIdentity,
  panePresence,
  panePresenceLabel,
  previewFor,
  useConversationMapData,
} from "./conversation-map";

/**
 * The conversation map (AP-D064, AP-D080): every agent and every conversation the person opened in
 * a Pane, each with its name, one-line role, work place (with its branch and preview) and state.
 */
export function ConversationMap({
  agents,
  tasks,
  empty,
}: {
  readonly agents: readonly AgentSession[];
  readonly tasks: Parameters<typeof AgentRow>[0]["tasks"];
  readonly empty: React.ReactNode;
}): React.JSX.Element {
  const app = useAgentApp();
  const data = useConversationMapData(app.api);
  if (agents.length === 0 && data.panes.length === 0) return <>{empty}</>;
  return (
    <ul className="ag-agent-list ag-conversation-map">
      {agents.map((agent) => (
        <li key={agent.id} className="ag-map-item">
          <AgentRow agent={agent} tasks={tasks} />
          <Details
            data={data}
            roleLine={agent.roleLine ?? null}
            workProjectId={agent.workProjectId ?? agent.projectId}
            waiting={0}
            name={app.identity(agent).name}
            onSave={(roleLine) =>
              app.act(roleLine === null ? "역할을 지웠습니다." : "역할을 적었습니다.", () =>
                app.api.setAgentRoleLine(agent.id, roleLine),
              )
            }
          />
        </li>
      ))}
      {data.panes.map((pane) => (
        <li key={pane.paneId} className="ag-map-item">
          <PaneRow pane={pane} />
          <Details
            data={data}
            roleLine={pane.roleLine}
            workProjectId={pane.projectId}
            waiting={pane.waitingMessages}
            name={paneIdentity(pane, (id) => app.projectName(id)).name}
            onSave={(roleLine) =>
              app
                .act(roleLine === null ? "역할을 지웠습니다." : "역할을 적었습니다.", () =>
                  app.api.setPaneRoleLine(pane.paneId, roleLine),
                )
                .then((done) => {
                  data.refresh();
                  return done;
                })
            }
          />
        </li>
      ))}
    </ul>
  );
}

/** A conversation the person opened: opens its Pane in the workspace. */
function PaneRow({ pane }: { readonly pane: PaneConversation }): React.JSX.Element {
  const app = useAgentApp();
  const identity = paneIdentity(pane, (id) => app.projectName(id));
  const presence = panePresence(pane);
  const state = panePresenceLabel(pane);
  return (
    <button
      type="button"
      className="ag-agent-row"
      data-presence={presence}
      aria-label={`${identity.name} (${identity.role}, ${identity.title} Pane), ${state}, 작업공간에서 열기`}
      onClick={() => app.openPane(pane.paneId, pane.projectId)}
    >
      <Avatar identity={identity} size={30} presence={presence} />
      <span className="ag-agent-text">
        <span className="ag-agent-name">
          {identity.name}
          {/* The Pane as the workspace calls it, so the two are easy to match. */}
          <span className="ag-agent-project">{identity.title}</span>
        </span>
        <span className="ag-agent-activity">{state}</span>
      </span>
      <span className="ag-agent-time">{ago(pane.updatedAt, app.now)}</span>
    </button>
  );
}

/** Its one-line role (the person can write it), where it works and what waits for it. */
function Details({
  data,
  roleLine,
  workProjectId,
  waiting,
  name,
  onSave,
}: {
  readonly data: ReturnType<typeof useConversationMapData>;
  readonly roleLine: string | null;
  readonly workProjectId: string | null;
  readonly waiting: number;
  readonly name: string;
  readonly onSave: (roleLine: string | null) => Promise<boolean>;
}): React.JSX.Element {
  const app = useAgentApp();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const branch = workProjectId === null ? undefined : data.branches.get(workProjectId);
  const preview = previewFor(data.previews, workProjectId);
  const previewUrl = preview === null ? null : (preview.url ?? preview.tailnetUrl);
  const save = (value: string | null) => {
    setBusy(true);
    void onSave(value).then((done) => {
      setBusy(false);
      if (done) setEditing(false);
    });
  };
  return (
    <div className="ag-map-details">
      {editing ? (
        <form
          className="ag-map-role-form"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            save(draft.trim() === "" ? null : draft.trim());
          }}
        >
          <input
            aria-label={`${name}의 한 줄 역할`}
            value={draft}
            maxLength={80}
            placeholder="예: 배포 준비"
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setEditing(false);
            }}
          />
          <button className="ag-button" data-variant="primary" type="submit" disabled={busy}>
            저장
          </button>
          <button className="ag-button" type="button" onClick={() => setEditing(false)}>
            취소
          </button>
        </form>
      ) : (
        <p className="ag-map-role">
          {roleLine === null ? <span className="ag-muted">역할 없음</span> : roleLine}
          <button
            className="ag-link"
            type="button"
            disabled={!app.mutationAllowed}
            aria-label={`${name}의 역할 ${roleLine === null ? "적기" : "고치기"}`}
            onClick={() => {
              setDraft(roleLine ?? "");
              setEditing(true);
            }}
          >
            {roleLine === null ? "적기" : "고치기"}
          </button>
        </p>
      )}
      <p className="ag-map-place">
        <span>
          {workProjectId === null ? "자리 없음" : app.projectName(workProjectId)}
          {branch === undefined ? "" : ` · ${branch}`}
        </span>
        {preview !== null &&
          (previewUrl === null ? (
            <span className="ag-muted">미리보기 :{preview.port}</span>
          ) : (
            <a className="ag-link" href={previewUrl} target="_blank" rel="noreferrer">
              미리보기 :{preview.port}
            </a>
          ))}
        {waiting > 0 && <span className="ag-map-waiting">받을 말 {waiting}</span>}
      </p>
    </div>
  );
}
