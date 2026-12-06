import { z } from "zod";
import { NARU_AGENT_LIMITS, type Actor, type PaneHandover } from "@naru/contracts/naru-agent/v1";
import type { AgentPlatformCore } from "./core.js";

const HUMAN: Actor = { kind: "human" };

/**
 * A Naru tool for the agent in the person's own Claude or Codex Pane (AP-D071, AP-D075). It acts for
 * the person, so it only proposes: what it hands over waits over the Pane until the person sends it.
 */
export interface PaneTool {
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodType;
  run(core: AgentPlatformCore, paneId: string, input: unknown): unknown;
}

const Text = (max: number) => z.string().trim().min(1).max(max);
const WAITS =
  "Naru shows it above the person's Pane: they send it as written, edit it first, or drop it. " +
  "Nothing is recorded until they send it; read_results shows what became of it.";

function paneTool<S extends z.ZodObject>(
  name: string,
  description: string,
  input: S,
  run: (core: AgentPlatformCore, paneId: string, input: z.infer<S>) => unknown,
): PaneTool {
  return {
    name,
    description,
    input,
    run: (core, paneId, raw) => run(core, paneId, input.parse(raw)),
  };
}

export const PANE_TOOLS: readonly PaneTool[] = [
  paneTool(
    "ask_project",
    "Hand a goal to one of the person's projects in Naru, as the person's own words, verbatim: that " +
      "project's orchestrator takes it as a job with its own conversation. Write the goal the way " +
      `the person would. ${WAITS}`,
    z.strictObject({
      project: Text(200).describe("The project's name as Naru shows it, or its id."),
      text: Text(NARU_AGENT_LIMITS.instructionCharacters).describe(
        "The goal, in the person's words.",
      ),
    }),
    (core, paneId, input) =>
      proposed(
        core.proposeHandover(paneId, { kind: "ask", project: input.project, text: input.text }),
      ),
  ),
  paneTool(
    "talk_to_agent",
    "Say something to an agent in Naru by its name (the word, e.g. lotus, or project-word), as the " +
      `person's own words, verbatim. ${WAITS}`,
    z.strictObject({
      agent: Text(80).describe("The agent's name word or full name."),
      text: Text(NARU_AGENT_LIMITS.instructionCharacters).describe(
        "What to say, in the person's words.",
      ),
    }),
    (core, paneId, input) =>
      proposed(core.proposeHandover(paneId, { kind: "say", agent: input.agent, text: input.text })),
  ),
  paneTool(
    "read_results",
    "Read what the person's jobs in Naru came to. Without job_id: their jobs (open first) with " +
      "state and result summary, and what this Pane handed over with what became of it. With " +
      "job_id: that job's conversation (the person's words, the agents' messages) and its latest " +
      "result report.",
    z.strictObject({
      job_id: z.string().uuid().optional().describe("A job from the list (its goal id)."),
    }),
    (core, paneId, input) =>
      input.job_id === undefined ? overview(core, paneId) : job(core, input.job_id),
  ),
];

export function paneToolDefinitions(): {
  name: string;
  description: string;
  inputSchema: unknown;
}[] {
  return PANE_TOOLS.map((tool) => {
    const schema = z.toJSONSchema(tool.input) as Record<string, unknown>;
    delete schema.$schema;
    return { name: tool.name, description: tool.description, inputSchema: schema };
  });
}

function proposed(handover: PaneHandover) {
  return { handover_id: handover.id, status: handover.status, note: WAITS };
}

function names(core: AgentPlatformCore) {
  const projects = new Map(
    core.listProjects(HUMAN).map((project) => [project.projectId, project.name]),
  );
  const agent = (id: string | null) => {
    if (id === null) return null;
    try {
      const session = core.getAgentSession(HUMAN, id);
      const project = projects.get(session.projectId ?? "") ?? "";
      return session.nameWord ? `${project}-${session.nameWord}` : session.role;
    } catch {
      return null;
    }
  };
  return {
    project: (id: string | null) => (id === null ? null : (projects.get(id) ?? null)),
    agent,
  };
}

const brief = (text: string | null | undefined, max = 300) =>
  text === null || text === undefined ? null : text.length > max ? `${text.slice(0, max)}…` : text;

function overview(core: AgentPlatformCore, paneId: string) {
  const name = names(core);
  const jobs = core
    .listJobs(HUMAN)
    .sort((left, right) => Number(Boolean(left.completedAt)) - Number(Boolean(right.completedAt)))
    .slice(0, 20)
    .map((item) => ({
      job_id: item.goal.id,
      goal: brief(item.goal.verbatim),
      projects: item.projectIds.map((id) => name.project(id)),
      state: item.completedAt ? "completed" : item.report ? "result-reported" : "working",
      tasks: item.tasks.length,
      result: brief(item.report?.summary),
    }));
  const handovers = core.listPaneHandovers(paneId).map((handover) => ({
    handover_id: handover.id,
    kind: handover.kind,
    to:
      handover.kind === "ask"
        ? name.project(handover.projectId)
        : name.agent(handover.agentSessionId),
    text: brief(handover.text, 200),
    status: handover.status,
    // A goal sent to a project is the job it started.
    job_id: handover.kind === "ask" && handover.status === "sent" ? handover.instructionId : null,
  }));
  return { jobs, handovers };
}

function job(core: AgentPlatformCore, goalId: string) {
  const name = names(core);
  const conversation = core.getJobConversation(HUMAN, goalId);
  const report = conversation.reports.at(-1);
  return {
    job_id: goalId,
    goal: conversation.job.goal.verbatim,
    projects: conversation.job.projectIds.map((id) => name.project(id)),
    completed: Boolean(conversation.job.completedAt),
    words: conversation.words
      .slice(-10)
      .map((word) => ({ at: word.createdAt, text: brief(word.verbatim, 600) })),
    messages: conversation.messages.slice(-20).map((message) => ({
      at: message.createdAt,
      by: name.agent(message.authorAgentSessionId),
      text: brief(message.text, 1_200),
    })),
    result:
      report === undefined
        ? null
        : {
            summary: report.summary,
            changed: report.changed,
            verified: report.verified,
            notes: report.notes,
          },
  };
}
