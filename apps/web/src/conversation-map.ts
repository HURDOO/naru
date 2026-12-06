import type { PaneConversation, PaneMessage } from "@naru/contracts/naru-agent/v1";
import type { ProjectGroup } from "@naru/contracts";
import { useCallback, useEffect, useState } from "react";
import type { Presence } from "./agent-model";
import type { NaruApi, WorkPreviewView } from "./api";

const MAP_POLL_MS = 5_000;
const BRANCH_POLL_MS = 30_000;
const PERSON_COLOR = "#9aa5b1";

/** The branch each connected project or worktree is on, from the project catalogue. */
export function branchesByProject(groups: readonly ProjectGroup[]): ReadonlyMap<string, string> {
  const branches = new Map<string, string>();
  for (const target of groups.flatMap((group) => group.targets)) {
    if (target.registration !== "connected" || target.git?.kind !== "worktree") continue;
    const head = target.git.head;
    // A detached HEAD by its short commit; a branch with no commit yet still by its name.
    const name = head.kind === "detached" ? head.oid.slice(0, 7) : head.name;
    if (name !== null) branches.set(target.projectId, name.replace(/^refs\/heads\//, ""));
  }
  return branches;
}

/** A conversation the person opened, as the map shows its state with the agents' dots. */
export function panePresence(pane: PaneConversation): Presence {
  if (pane.status === "error") return "failed";
  if (pane.status !== "running") return "stopped";
  switch (pane.activity) {
    case "running":
      return "working";
    case "interaction-required":
      return "waiting";
    case "failed":
      return "failed";
    default:
      return "resting";
  }
}

export function panePresenceLabel(pane: PaneConversation): string {
  if (pane.status === "error") return "멈춤";
  if (pane.status !== "running") return "꺼짐";
  switch (pane.activity) {
    case "running":
      return "일하는 중";
    case "interaction-required":
      return "입력 필요";
    case "failed":
      return "실패";
    default:
      return "기다림";
  }
}

/**
 * The person's own conversation's name and avatar, like an agent's (AP-D070, AP-D080), and its
 * Pane's title as the workspace shows it.
 */
export function paneIdentity(
  pane: PaneConversation,
  projectName: (projectId: string | null) => string,
): {
  readonly name: string;
  readonly role: string;
  readonly title: string;
  readonly glyph: string;
  readonly color: string;
} {
  return {
    name: `${projectName(pane.projectId)}-${pane.nameWord}`,
    role: pane.kind === "codex" ? "내 Codex" : "내 Claude",
    title: pane.title,
    glyph: pane.nameWord.slice(0, 1).toUpperCase(),
    color: PERSON_COLOR,
  };
}

/** A work place's preview address to open, while it serves. */
export function previewFor(
  previews: readonly WorkPreviewView[],
  workProjectId: string | null,
): WorkPreviewView | null {
  if (workProjectId === null) return null;
  const preview = previews.find((item) => item.workProjectId === workProjectId);
  return preview !== undefined && (preview.state === "running" || preview.state === "starting")
    ? preview
    : null;
}

/**
 * What the conversation map reads besides the board (AP-D080): the person's own conversations,
 * the branches, the previews. Each is re-read while the map is shown; a failure keeps what was read.
 */
export function useConversationMapData(api: NaruApi): {
  readonly panes: readonly PaneConversation[];
  readonly branches: ReadonlyMap<string, string>;
  readonly previews: readonly WorkPreviewView[];
  readonly refresh: () => void;
} {
  const [panes, setPanes] = useState<readonly PaneConversation[]>([]);
  const [previews, setPreviews] = useState<readonly WorkPreviewView[]>([]);
  const [branches, setBranches] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((count) => count + 1), []);
  useEffect(() => {
    let live = true;
    const read = () => {
      void api.paneConversations().then(
        (result) => live && setPanes(result.panes),
        () => undefined,
      );
      void api.previews().then(
        (result) => live && setPreviews(result.previews),
        () => undefined,
      );
    };
    read();
    const timer = setInterval(read, MAP_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, tick]);
  useEffect(() => {
    let live = true;
    const read = () =>
      void api.projectGroups().then(
        (groups) => live && setBranches(branchesByProject(groups)),
        () => undefined,
      );
    read();
    const timer = setInterval(read, BRANCH_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api]);
  return { panes, branches, previews, refresh };
}

/** What other conversations said to the person's own, waiting over their Panes (AP-D080). */
export function usePaneMessages(api: NaruApi): {
  readonly messages: readonly PaneMessage[];
  readonly refresh: () => void;
} {
  const [messages, setMessages] = useState<readonly PaneMessage[]>([]);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((count) => count + 1), []);
  useEffect(() => {
    let live = true;
    const read = () =>
      void api.paneMessages().then(
        (result) => live && setMessages(result.messages),
        // No Agent Platform here, or a moment offline: nothing waits.
        () => live && setMessages([]),
      );
    read();
    const timer = setInterval(read, 3_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, tick]);
  return { messages, refresh };
}

/** How a message goes into the Pane's input: who said it, then what (AP-D080). */
export function paneMessageInput(message: PaneMessage): string {
  return `[${message.fromName}] ${message.text}`;
}
