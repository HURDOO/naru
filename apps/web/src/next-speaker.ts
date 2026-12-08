import type { AgentSession } from "@naru/contracts/naru-agent/v1";
import { createContext, useContext } from "react";
import { useAgentApp } from "./agent-context";
import { isOrchestrator, leadName } from "./next-model";

export interface Speaker {
  readonly name: string;
  readonly glyph: string;
  readonly color: string;
}

/**
 * The project whose orchestrator is plain 총괄 here: the open job's (null for a job given
 * everywhere). Outside a job it is absent, and every orchestrator carries its project's name.
 */
export const SpeakerHomeContext = createContext<string | null | undefined>(undefined);

/**
 * How the new screen names an agent (시안 C): the job's orchestrator is 총괄, another project's
 * "<project> 총괄", a worker its own word, without the project prefix the job already shows.
 */
export function useSpeaker(): (agent: AgentSession | undefined) => Speaker {
  const app = useAgentApp();
  const home = useContext(SpeakerHomeContext);
  return (agent) => {
    if (agent === undefined) return { name: "에이전트", glyph: "?", color: "#7f8a90" };
    const identity = app.identity(agent);
    if (isOrchestrator(agent)) {
      return {
        name: leadName(agent.projectId, home, (id) => app.projectName(id)),
        glyph: "총",
        color: identity.color,
      };
    }
    const word = typeof agent.nameWord === "string" ? agent.nameWord : identity.name;
    return { name: word, glyph: word.slice(0, 1).toUpperCase(), color: identity.color };
  };
}
