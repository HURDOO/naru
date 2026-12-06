import type { AgentSession } from "@naru/contracts/naru-agent/v1";
import { useAgentApp } from "./agent-context";
import { isOrchestrator } from "./next-model";

export interface Speaker {
  readonly name: string;
  readonly glyph: string;
  readonly color: string;
}

/**
 * How the new screen names an agent (시안 C): the orchestrator is 총괄 (another project's is
 * "<project> 총괄"), a worker its own word, without the project prefix the job already shows.
 */
export function useSpeaker(): (agent: AgentSession | undefined) => Speaker {
  const app = useAgentApp();
  return (agent) => {
    if (agent === undefined) return { name: "에이전트", glyph: "?", color: "#7f8a90" };
    const identity = app.identity(agent);
    if (isOrchestrator(agent)) {
      const own = agent.projectId === app.currentProjectId || agent.projectId === null;
      return {
        name: own ? "총괄" : `${app.projectName(agent.projectId)} 총괄`,
        glyph: "총",
        color: identity.color,
      };
    }
    const word = typeof agent.nameWord === "string" ? agent.nameWord : identity.name;
    return { name: word, glyph: word.slice(0, 1).toUpperCase(), color: identity.color };
  };
}
