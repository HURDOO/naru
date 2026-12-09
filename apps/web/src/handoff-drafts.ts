import type { Handoff } from "@naru/contracts/naru-agent/v1";
import { useCallback, useEffect, useState } from "react";
import { useAgentApp } from "./agent-context";
import type { HandoffDrafts } from "./api";

const HANDOFF_DRAFTS_POLL_MS = 5_000;

/**
 * A request's drafts while it is shown (AP-D079), and the one the person is looking at: the
 * current draft, sent with their answer.
 */
export function useHandoffDrafts(handoff: Handoff): {
  readonly drafts: HandoffDrafts | null;
  readonly seenDraftId: string | null;
  readonly refresh: () => void;
} {
  const { api } = useAgentApp();
  const [drafts, setDrafts] = useState<HandoffDrafts | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((count) => count + 1), []);
  const versioned =
    (handoff.draftId !== null && handoff.draftId !== undefined) ||
    handoff.payload.options.some((option) => option.draftId !== undefined);
  useEffect(() => {
    if (!versioned) return;
    let live = true;
    const read = () =>
      void api.handoffDrafts(handoff.id).then(
        (result) => live && setDrafts(result),
        () => undefined,
      );
    read();
    const timer = setInterval(read, HANDOFF_DRAFTS_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, handoff.id, handoff.draftId, versioned, tick]);
  return { drafts, seenDraftId: drafts?.current?.id ?? null, refresh };
}

/** Whether the work place moved on since the request asked about its draft. */
export function versionMoved(drafts: HandoffDrafts | null): boolean {
  return (
    drafts !== null &&
    drafts.asked !== null &&
    drafts.current !== null &&
    drafts.current.id !== drafts.asked.id
  );
}
