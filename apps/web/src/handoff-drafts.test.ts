import { describe, expect, it } from "vitest";
import type { Handoff, WorkDraft } from "@naru/contracts/naru-agent/v1";
import type { HandoffDrafts } from "./api";
import { seenDraftFor, versionMoved } from "./handoff-drafts";

const draft = (id: string, seq: number, label: string | null = null): WorkDraft => ({
  id,
  workProjectId: "w1",
  projectId: "p1",
  seq,
  ref: `refs/naru/drafts/w1/${seq}`,
  commit: "0".repeat(40),
  head: null,
  picture: "taken",
  agentSessionId: null,
  label,
  starredAt: null,
  createdAt: "2026-12-10T05:00:00.000Z",
});

// Alternatives A (1) and B (2) are stacked first; the request's draft is B, the last one.
const A = draft("draft-a", 1, "A: 목록형");
const B = draft("draft-b", 2, "B: 카드형");
const handoff = {
  id: "h1",
  draftId: B.id,
  payload: {
    options: [
      { label: "A", description: "목록형", draftId: A.id },
      { label: "B", description: "카드형", draftId: B.id },
    ],
  },
} as unknown as Handoff;
const shown: HandoffDrafts = {
  asked: B,
  current: B,
  options: [
    { label: "A", draft: A },
    { label: "B", draft: B },
  ],
};

describe("the draft an answer says the person saw (AP-D079)", () => {
  it("is the request's draft even when an earlier alternative is picked", () => {
    // Sending A's own draft read as stale on the server and refused the pick (D screen, T4).
    expect(seenDraftFor(shown, handoff)).toBe(B.id);
    expect(seenDraftFor(null, handoff)).toBe(B.id);
  });

  it("is the newer draft once the work place moved on and the screen shows it", () => {
    const C = draft("draft-c", 3);
    const moved: HandoffDrafts = { ...shown, current: C };
    expect(versionMoved(moved)).toBe(true);
    expect(seenDraftFor(moved, handoff)).toBe(C.id);
  });

  it("is none for a request without drafts", () => {
    const plain = { ...handoff, draftId: null } as Handoff;
    expect(seenDraftFor(null, plain)).toBeNull();
    expect(versionMoved(null)).toBe(false);
  });
});
