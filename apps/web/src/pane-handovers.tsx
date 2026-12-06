import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Pane } from "@naru/contracts";
import type { NaruApi, PaneHandoverView } from "./api";
import { HandoverBar } from "./HandoverBar";

const HANDOVER_POLL_MS = 3_000;

/** What the agents in the person's own Panes proposed to hand over, re-read while shown (AP-D075). */
export function usePaneHandovers(api: NaruApi): {
  readonly handovers: readonly PaneHandoverView[];
  readonly refresh: () => void;
} {
  const [handovers, setHandovers] = useState<readonly PaneHandoverView[]>([]);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((count) => count + 1), []);
  useEffect(() => {
    let live = true;
    const read = () =>
      void api.handovers().then(
        (result) => live && setHandovers(result.handovers),
        // No Agent Platform here, or a moment offline: nothing waits.
        () => live && setHandovers([]),
      );
    read();
    const timer = setInterval(read, HANDOVER_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, tick]);
  return { handovers, refresh };
}

/** The bar for each of the person's own Claude and Codex Panes that has something to hand over. */
export function useHandoverBanner(
  api: NaruApi,
  mutationAllowed: boolean,
): (pane: Pane) => ReactNode {
  const { handovers, refresh } = usePaneHandovers(api);
  return (pane) => {
    if (pane.kind !== "claude" && pane.kind !== "codex") return null;
    const mine = handovers.filter((handover) => handover.paneId === pane.id);
    if (mine.length === 0) return null;
    return (
      <HandoverBar
        handovers={mine}
        api={api}
        mutationAllowed={mutationAllowed}
        onChanged={refresh}
      />
    );
  };
}
