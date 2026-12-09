import type { ProjectGroup } from "@naru/contracts";
import type { PaneConversation, PaneMessage } from "@naru/contracts/naru-agent/v1";
import { describe, expect, it } from "vitest";
import type { WorkPreviewView } from "./api";
import {
  branchesByProject,
  paneIdentity,
  paneMessageInput,
  panePresence,
  panePresenceLabel,
  previewFor,
} from "./conversation-map";

const AT = "2026-12-07T00:00:00.000Z";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const pane = (overrides: Partial<PaneConversation> = {}): PaneConversation => ({
  paneId: ID(1),
  projectId: ID(2),
  kind: "claude",
  nameWord: "cello",
  title: "Claude Code 1",
  roleLine: null,
  status: "running",
  activity: "idle",
  waitingMessages: 0,
  createdAt: AT,
  updatedAt: AT,
  ...overrides,
});

describe("the conversation map (AP-D080)", () => {
  it("reads each connected work place's branch, a detached one by its short commit", () => {
    const activity = { state: "idle", interactionRequiredCount: 0, updatedAt: null } as const;
    const target = (projectId: string, head: unknown) => ({
      registration: "connected",
      projectId,
      label: "x",
      path: "/tmp/example",
      availability: "ready",
      activity,
      git: { kind: "worktree", role: "primary", head, locked: false, prunable: false },
      createdAt: AT,
      updatedAt: AT,
    });
    const groups = [
      {
        id: ID(9),
        name: "blog",
        kind: "standalone",
        activity,
        targets: [
          target(ID(3), { kind: "branch", name: "refs/heads/feat/tags", oid: "a".repeat(40) }),
          target(ID(4), { kind: "detached", oid: "b".repeat(40) }),
          target(ID(5), { kind: "unborn", name: null }),
        ],
        createdAt: AT,
        updatedAt: AT,
      },
    ] as unknown as ProjectGroup[];
    expect([...branchesByProject(groups)]).toEqual([
      [ID(3), "feat/tags"],
      [ID(4), "bbbbbbb"],
    ]);
  });

  it("says what a person's conversation does with the agents' dots", () => {
    expect([
      panePresence(pane({ activity: "running" })),
      panePresenceLabel(pane({ activity: "running" })),
    ]).toEqual(["working", "일하는 중"]);
    expect(panePresenceLabel(pane({ activity: "interaction-required" }))).toBe("입력 필요");
    expect(panePresenceLabel(pane({ activity: "completed" }))).toBe("기다림");
    expect([
      panePresence(pane({ status: "exited" })),
      panePresenceLabel(pane({ status: "exited" })),
    ]).toEqual(["stopped", "꺼짐"]);
    expect(panePresence(pane({ status: "error" }))).toBe("failed");
    expect(paneIdentity(pane({ kind: "codex" }), () => "shop")).toMatchObject({
      name: "shop-cello",
      role: "내 Codex",
      title: "Claude Code 1",
      glyph: "C",
    });
  });

  it("opens a work place's preview only while it serves", () => {
    const preview = { workProjectId: ID(2), port: 43_101, state: "running" } as WorkPreviewView;
    expect(previewFor([preview], ID(2))?.port).toBe(43_101);
    expect(previewFor([{ ...preview, state: "ended" }], ID(2))).toBeNull();
    expect(previewFor([preview], ID(3))).toBeNull();
    expect(previewFor([preview], null)).toBeNull();
  });

  it("puts a message in with who said it", () => {
    const message = { fromName: "blog-maple", text: "배포 주소 알려줘" } as PaneMessage;
    expect(paneMessageInput(message)).toBe("[blog-maple] 배포 주소 알려줘");
  });
});
