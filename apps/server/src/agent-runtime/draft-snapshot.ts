import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { GitCommandRunner } from "../git-metadata.js";

/** Who the draft commits are by; never the person's identity (AP-D078). */
const DRAFT_IDENTITY = {
  GIT_AUTHOR_NAME: "Naru",
  GIT_AUTHOR_EMAIL: "drafts@naru.invalid",
  GIT_COMMITTER_NAME: "Naru",
  GIT_COMMITTER_EMAIL: "drafts@naru.invalid",
} as const;

export interface DraftSnapshot {
  /** `refs/naru/drafts/<work place id>/<number>`: not a branch, so not merged or pushed. */
  readonly ref: string;
  readonly commit: string;
  readonly tree: string;
  /** HEAD of the work place when it was taken; null before the first commit. */
  readonly head: string | null;
}

/** The ref a work place's draft lives at. */
export function draftRef(workProjectId: string, seq: number): string {
  return `refs/naru/drafts/${workProjectId}/${seq}`;
}

/**
 * Takes a work place's files as they are now (tracked and new files, what `.gitignore` leaves out
 * left out) as a draft commit at a hidden ref, through a private index. The work place's branch,
 * index and files stay untouched. Returns null when the files are the same as `lastTree`.
 */
export async function snapshotDraft(input: {
  readonly git: GitCommandRunner;
  readonly path: string;
  readonly root: string;
  readonly workProjectId: string;
  readonly seq: number;
  readonly lastTree: string | null;
  /** An owner-only directory for the private index. */
  readonly scratch: string;
}): Promise<DraftSnapshot | null> {
  const { git, path, root } = input;
  const index = join(input.scratch, `draft-index-${randomUUID()}`);
  const withIndex = { GIT_INDEX_FILE: index };
  const text = (buffer: Buffer) => buffer.toString("utf8").trim();
  try {
    const head = await git
      .run(path, root, ["rev-parse", "--verify", "--quiet", "HEAD"])
      .then(text, () => "");
    if (head !== "") await git.run(path, root, ["read-tree", head], withIndex);
    await git.run(path, root, ["add", "--all", "--", "."], withIndex);
    const tree = text(await git.run(path, root, ["write-tree"], withIndex));
    if (tree === input.lastTree) return null;
    const commit = text(
      await git.run(
        path,
        root,
        [
          "commit-tree",
          tree,
          ...(head === "" ? [] : ["-p", head]),
          "-m",
          `Naru draft ${input.seq}`,
        ],
        DRAFT_IDENTITY,
      ),
    );
    const ref = draftRef(input.workProjectId, input.seq);
    await git.run(path, root, ["update-ref", ref, commit]);
    return { ref, commit, tree, head: head === "" ? null : head };
  } finally {
    await rm(index, { force: true });
    await rm(`${index}.lock`, { force: true });
  }
}
