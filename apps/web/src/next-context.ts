import { createContext, useContext } from "react";

/** What the new screen's parts share besides the agent data (시안 C). */
export interface NextScreen {
  /**
   * Runs a change on this device. When another screen controls Naru, the press first takes control
   * here and the change runs once this device has it; the person presses once either way.
   */
  readonly guard: (run: () => void) => void;
  /** Whether a press is waiting for this device to get control. */
  readonly takingControl: boolean;
  readonly openJob: (goalId: string) => void;
  readonly openThread: (agentSessionId: string) => void;
  /** The agent whose thread is open, if any. */
  readonly threadAgentId: string | null;
}

export const NextScreenContext = createContext<NextScreen | null>(null);

export function useNextScreen(): NextScreen {
  const value = useContext(NextScreenContext);
  if (value === null) throw new Error("The new screen's parts need NextApp.");
  return value;
}
