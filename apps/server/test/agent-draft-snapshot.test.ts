import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { draftRef, snapshotDraft } from "../src/agent-runtime/draft-snapshot.js";
import { SystemGitCommandRunner } from "../src/git-metadata.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** git with no user or system config, as Naru runs it; commits carry a fixture identity. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync("/usr/bin/git", args, {
    cwd,
    env: {
      PATH: "/usr/bin:/bin",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.test",
    },
    encoding: "utf8",
  }).trim();
}

function repository() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "naru-drafts-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "site");
  const scratch = join(root, "scratch");
  mkdirSync(path);
  mkdirSync(scratch, { mode: 0o700 });
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, ".gitignore"), "dist/\n");
  writeFileSync(join(path, "index.html"), "<h1>첫 시안</h1>\n");
  git(path, "add", "-A");
  git(path, "commit", "-q", "-m", "start");
  const runner = new SystemGitCommandRunner(undefined, 8_000);
  const take = (seq: number, lastTree: string | null) =>
    snapshotDraft({ git: runner, path, root, workProjectId: "place", seq, lastTree, scratch });
  return { root, path, scratch, take };
}

describe("draft snapshots (AP-D078)", () => {
  it("keeps the files as they are at a hidden ref without touching branch, index or files", async () => {
    const r = repository();
    const head = git(r.path, "rev-parse", "HEAD");
    // Unstaged edit, a staged file and a new file; an ignored build output.
    writeFileSync(join(r.path, "index.html"), "<h1>둘째 시안</h1>\n");
    writeFileSync(join(r.path, "style.css"), "h1 { color: teal; }\n");
    git(r.path, "add", "style.css");
    writeFileSync(join(r.path, "notes.md"), "새 파일\n");
    mkdirSync(join(r.path, "dist"));
    writeFileSync(join(r.path, "dist", "bundle.js"), "built\n");
    const status = git(r.path, "status", "--porcelain");

    const draft = await r.take(1, null);
    expect(draft).toMatchObject({ ref: draftRef("place", 1), head });
    expect(git(r.path, "cat-file", "-p", `${draft!.commit}:index.html`)).toBe("<h1>둘째 시안</h1>");
    expect(git(r.path, "ls-tree", "--name-only", draft!.commit).split("\n").sort()).toEqual([
      ".gitignore",
      "index.html",
      "notes.md",
      "style.css",
    ]);
    expect(git(r.path, "rev-parse", `${draft!.commit}^`)).toBe(head);
    // Nothing of the person's work place moved.
    expect(git(r.path, "rev-parse", "HEAD")).toBe(head);
    expect(git(r.path, "branch", "--list")).toBe("* main");
    expect(git(r.path, "status", "--porcelain")).toBe(status);
    expect(readFileSync(join(r.path, "index.html"), "utf8")).toBe("<h1>둘째 시안</h1>\n");
    // Not a branch: what is merged or pushed by default does not see it.
    expect(git(r.path, "for-each-ref", "--format=%(refname)", "refs/heads")).toBe(
      "refs/heads/main",
    );
    expect(git(r.path, "rev-parse", draftRef("place", 1))).toBe(draft!.commit);
  });

  it("does not stack a draft when nothing changed, and stacks the next one when it did", async () => {
    const r = repository();
    const first = await r.take(1, null);
    expect(await r.take(2, first!.tree)).toBeNull();
    writeFileSync(join(r.path, "index.html"), "<h1>셋째 시안</h1>\n");
    const second = await r.take(2, first!.tree);
    expect(second).toMatchObject({ ref: draftRef("place", 2) });
    expect(second!.tree).not.toBe(first!.tree);
    // The first is still there: going back never loses a draft.
    expect(git(r.path, "cat-file", "-p", `${draftRef("place", 1)}:index.html`)).toBe(
      "<h1>첫 시안</h1>",
    );
  });
});
