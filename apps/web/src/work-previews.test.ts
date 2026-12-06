import { describe, expect, it } from "vitest";
import type { WorkPreviewView } from "./api";
import { pickDraft, previewBehind, previewNote, shortCommit } from "./work-previews";

const preview = (overrides: Partial<WorkPreviewView> = {}): WorkPreviewView => ({
  workProjectId: "00000000-0000-4000-8000-000000000001",
  projectId: "00000000-0000-4000-8000-000000000002",
  port: 43_100,
  command: "pnpm dev",
  path: "/",
  processId: "00000000-0000-4000-8000-000000000003",
  commit: "a".repeat(40),
  startedAt: "2026-12-07T10:00:00.000Z",
  stoppedAt: null,
  updatedAt: "2026-12-07T10:00:00.000Z",
  name: "blog-tags",
  state: "running",
  paneId: null,
  exitCode: null,
  url: "http://192.0.2.10:43100/",
  tailnetUrl: null,
  currentCommit: "a".repeat(40),
  ...overrides,
});

describe("work place previews on screen (AP-D073)", () => {
  it("says nothing about a running preview of the work place as it is", () => {
    expect(previewBehind(preview())).toBe(false);
    expect(previewNote(preview())).toBeNull();
    expect(shortCommit("a".repeat(40))).toBe("aaaaaaa");
    expect(shortCommit(null)).toBe("git 밖");
  });

  it("shows a preview the work place moved past", () => {
    const behind = preview({ currentCommit: "b".repeat(40) });
    expect(previewBehind(behind)).toBe(true);
    expect(previewNote(behind)).toContain("커밋이 바뀌었습니다(지금 bbbbbbb)");
    // Outside git there is nothing to compare.
    expect(previewBehind(preview({ commit: null, currentCommit: null }))).toBe(false);
  });

  it("says what happened to a preview that is not running", () => {
    expect(previewNote(preview({ state: "failing", exitCode: 1 }))).toContain("종료 코드 1로");
    expect(previewNote(preview({ state: "failing" }))).not.toContain("종료 코드");
    expect(previewNote(preview({ state: "not-answering" }))).toContain("응답하지 않습니다");
    expect(previewNote(preview({ state: "ended" }))).toContain("곧 같은 명령으로");
    expect(previewNote(preview({ state: "off" }))).toContain("같은 주소로");
  });
});

describe("picking drafts to look at (AP-D078)", () => {
  it("shows one large, two side by side, and drops the first for a third", () => {
    expect(pickDraft([], "a")).toEqual(["a"]);
    expect(pickDraft(["a"], "b")).toEqual(["a", "b"]);
    expect(pickDraft(["a", "b"], "c")).toEqual(["b", "c"]);
    expect(pickDraft(["a", "b"], "a")).toEqual(["b"]);
  });
});
