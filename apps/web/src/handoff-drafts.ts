import type { Handoff } from "@naru/contracts/naru-agent/v1";
import { useCallback, useEffect, useState } from "react";
import { useAgentApp } from "./agent-context";
import type { HandoffDrafts } from "./api";

const HANDOFF_DRAFTS_POLL_MS = 5_000;

/**
 * A request's drafts while it is shown (AP-D079), and the one the person is looking at: the
 * current draft, sent with their answer.
 */
export function useHandoffDrafts(handoff: Handoff | null): {
  readonly drafts: HandoffDrafts | null;
  readonly seenDraftId: string | null;
  readonly refresh: () => void;
} {
  const { api } = useAgentApp();
  const [loaded, setLoaded] = useState<{ key: string; drafts: HandoffDrafts } | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((count) => count + 1), []);
  const id = handoff?.id ?? null;
  const askedId = handoff?.draftId ?? null;
  const round = handoff?.round ?? 1;
  const key = `${id}:${round}:${askedId}`;
  const drafts = loaded?.key === key ? loaded.drafts : null;
  const versioned =
    handoff !== null &&
    (askedId !== null || handoff.payload.options.some((option) => option.draftId !== undefined));
  useEffect(() => {
    if (!versioned || id === null) return;
    let live = true;
    let started = 0;
    const read = () => {
      const current = ++started;
      void api.handoffDrafts(id).then(
        (result) => {
          if (
            live &&
            current === started &&
            (result.round ?? 1) === round &&
            (result.asked?.id ?? null) === askedId
          ) {
            setLoaded({ key, drafts: result });
          }
        },
        () => undefined,
      );
    };
    read();
    const timer = setInterval(read, HANDOFF_DRAFTS_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, id, askedId, versioned, tick, key, round]);
  return { drafts, seenDraftId: drafts?.current?.id ?? null, refresh };
}

/**
 * The draft an answer says the person saw (AP-D079): the one shown now, or before that is read the
 * draft the request asked about. Never a picked alternative's own draft: alternatives are stacked
 * before the request, so an earlier one would read as stale and refuse the pick.
 */
export function seenDraftFor(drafts: HandoffDrafts | null, handoff: Handoff): string | null {
  return drafts?.current?.id ?? handoff.draftId ?? null;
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
