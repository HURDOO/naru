import type {
  AgentSession,
  Instruction,
  InstructionReceipt,
  JobMessage,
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
    };

/** The person's words and the agents' messages of a job, in the order they were said. */
export function conversationItems(conversation: JobConversation): ConversationItem[] {
  const goalId = conversation.job.goal.id;
  const rounds = new Map(
    (conversation.job.followUps ?? []).map((followUp, index) => [followUp.id, index + 2]),
  );
  const orchestrators = new Set([
    ...conversation.recipientAgentSessionIds,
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
  ];
  // Stable: at the same instant the person's word comes before the answer to it.
  return items.sort((left, right) => left.at.localeCompare(right.at));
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
 * What the person waits for now: nothing when an agent answered their latest word, else how far
 * that word got. The screen says it under the conversation.
 */
export function awaiting(
  items: readonly ConversationItem[],
): { readonly word: Instruction; readonly receipt: WordReceipt } | null {
  const last = items.at(-1);
  if (last === undefined || last.kind !== "person") return null;
  return { word: last.instruction, receipt: last.receipt };
}
