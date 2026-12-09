import type {
  AgentEvent,
  AgentSession,
  Handoff,
  Instruction,
  InstructionReceipt,
  JobMessage,
  JobReport,
} from "@naru/contracts/naru-agent/v1";
import type { JobConversation } from "./api";

/** Whether one of the person's words reached the job's orchestrator, as Naru saw it (AP-D069). */
export interface WordReceipt {
  readonly recordedAt: string;
  /** When a turn first started with it. */
  readonly deliveredAt: string | null;
  readonly readAt: string | null;
  /** Who read it: the orchestrator when it did, else the first agent that did. */
  readonly readerId: string | null;
}

export type ConversationItem =
  | {
      readonly kind: "person";
      readonly key: string;
      readonly at: string;
      readonly instruction: Instruction;
      /** "맡김" for the goal, "2라운드 · 고칠 점" for a later round; null for a reply. */
      readonly label: string | null;
      readonly receipt: WordReceipt;
    }
  | {
      readonly kind: "agent";
      readonly key: string;
      readonly at: string;
      readonly message: JobMessage;
    }
  | {
      /** A question or check an agent asked, where it was asked, with its buttons (AP-D056). */
      readonly kind: "handoff";
      readonly key: string;
      readonly at: string;
      readonly handoff: Handoff;
    }
  | {
      /** The orchestrator's result report and the decisions it asks (AP-D052). */
      readonly kind: "report";
      readonly key: string;
      readonly at: string;
      readonly report: JobReport;
      readonly decisions: readonly Handoff[];
    }
  | {
      /** The job's orchestrator asked another project, verbatim (AP-D077). */
      readonly kind: "request";
      readonly key: string;
      readonly at: string;
      readonly request: Instruction;
      readonly projectId: string;
    }
  | {
      /** The project changed outside the job's agents' turns (AP-D071), as Naru saw it in git. */
      readonly kind: "outside";
      readonly key: string;
      readonly at: string;
      readonly branch: string | null;
      readonly commits: number;
      readonly files: number;
      readonly paths: readonly string[];
    };

/**
 * The person's words, the agents' messages, their questions and checks and the result reports of a
 * job, in the order they came. A report's decisions show inside the report, not on their own.
 */
export function conversationItems(conversation: JobConversation): ConversationItem[] {
  const handoffs = conversation.handoffs ?? [];
  const reports = conversation.reports ?? [];
  const inReports = new Set(reports.flatMap((report) => report.decisionHandoffIds));
  const goalId = conversation.job.goal.id;
  const rounds = new Map(
    (conversation.job.followUps ?? []).map((followUp, index) => [followUp.id, index + 2]),
  );
  const orchestrators = new Set([
    ...conversation.recipientAgentSessionIds,
    ...(conversation.joinedAgentSessionIds ?? []),
    ...conversation.agents.filter(isOrchestrator).map((agent) => agent.id),
  ]);
  const items: ConversationItem[] = [
    ...conversation.words.map((instruction): ConversationItem => ({
      kind: "person",
      key: `word:${instruction.id}`,
      at: instruction.createdAt,
      instruction,
      label:
        instruction.id === goalId
          ? "맡김"
          : rounds.has(instruction.id)
            ? `${rounds.get(instruction.id)}라운드 · 고칠 점`
            : null,
      receipt: wordReceipt(
        instruction,
        conversation.receipts.filter((receipt) => receipt.instructionId === instruction.id),
        orchestrators,
      ),
    })),
    ...conversation.messages.map((message): ConversationItem => ({
      kind: "agent",
      key: `message:${message.id}`,
      at: message.createdAt,
      message,
    })),
    ...handoffs
      .filter((handoff) => !inReports.has(handoff.id))
      .map((handoff): ConversationItem => ({
        kind: "handoff",
        key: `handoff:${handoff.id}`,
        at: handoff.createdAt,
        handoff,
      })),
    ...reports.map((report): ConversationItem => ({
      kind: "report",
      key: `report:${report.id}`,
      at: report.createdAt,
      report,
      decisions: report.decisionHandoffIds.flatMap(
        (id) => handoffs.find((handoff) => handoff.id === id) ?? [],
      ),
    })),
    ...(conversation.requests ?? []).flatMap((request): ConversationItem[] =>
      request.scope.kind === "project"
        ? [
            {
              kind: "request",
              key: `request:${request.id}`,
              at: request.createdAt,
              request,
              projectId: request.scope.projectId,
            },
          ]
        : [],
    ),
    ...(conversation.outsideChanges ?? []).map(outsideChange),
  ];
  // Stable: at the same instant the person's word comes before the answer to it.
  return items.sort((left, right) => left.at.localeCompare(right.at));
}

function outsideChange(event: AgentEvent): ConversationItem {
  const count = (value: unknown) => (typeof value === "number" ? value : 0);
  return {
    kind: "outside",
    key: `outside:${event.id}`,
    at: event.createdAt,
    branch: typeof event.data.branch === "string" ? event.data.branch : null,
    commits: count(event.data.commits),
    files: count(event.data.files),
    paths:
      typeof event.data.paths === "string" && event.data.paths !== ""
        ? event.data.paths.split("\n")
        : [],
  };
}

function wordReceipt(
  instruction: Instruction,
  receipts: readonly InstructionReceipt[],
  orchestrators: ReadonlySet<string>,
): WordReceipt {
  const earliest = (values: readonly (string | null)[]) =>
    values.filter((value): value is string => value !== null).sort()[0] ?? null;
  const reads = receipts
    .filter((receipt) => receipt.readAt !== null)
    .sort((left, right) => left.readAt!.localeCompare(right.readAt!));
  const reader =
    reads.find((receipt) => orchestrators.has(receipt.agentSessionId)) ?? reads[0] ?? null;
  return {
    recordedAt: instruction.createdAt,
    deliveredAt: earliest(receipts.map((receipt) => receipt.deliveredAt)),
    readAt: reader?.readAt ?? null,
    readerId: reader?.agentSessionId ?? null,
  };
}

function isOrchestrator(agent: AgentSession): boolean {
  return agent.role === "project-orchestrator" || agent.role === "main-orchestrator";
}

/**
 * The other project's orchestrator the person names in their words (its word or whole name), as
 * Naru routes them (AP-D077); undefined when none or several are named.
 */
export function namedOrchestrator(
  text: string,
  joined: readonly AgentSession[],
): AgentSession | undefined {
  const lower = text.toLowerCase();
  const named = joined.filter((agent) => {
    const word = agent.nameWord;
    return (
      typeof word === "string" &&
      word !== "" &&
      new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`, "u").test(lower)
    );
  });
  return named.length === 1 ? named[0] : undefined;
}

/**
 * What the person waits for now: nothing when an agent answered their latest word, else how far
 * that word got. The screen says it under the conversation.
 */
export function awaiting(
  items: readonly ConversationItem[],
): { readonly word: Instruction; readonly receipt: WordReceipt } | null {
  // A change Naru saw in the project answers nobody; an orchestrator's request to another project
  // is not an answer to the person either.
  const last = items.filter((item) => item.kind !== "outside" && item.kind !== "request").at(-1);
  if (last === undefined || last.kind !== "person") return null;
  return { word: last.instruction, receipt: last.receipt };
}
