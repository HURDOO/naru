import { createHash } from "node:crypto";
import type { BranchPair, ProjectBranches, RoomBranch } from "@naru/contracts/naru-agent/v1/room";
import { AgentPlatformError } from "../agent-platform/core.js";
import { GitMetadataAdapter } from "../git-metadata.js";
import type { AgentWorkspaceOptions } from "./workspace.js";

type Source = Pick<RoomBranch, "workProjectId" | "branch">;
const invalid = () =>
  new AgentPlatformError(
    "AGENT_REVISION_STALE",
    "브랜치나 커밋이 바뀌었어요. 워크트리에서 두 쪽을 다시 확인해 주세요.",
  );

/** Inspect the connected parent once. Only registered, approved paths from its Git family qualify. */
export async function readBranchMap(
  options: AgentWorkspaceOptions,
  projectId: string,
  sources: readonly Source[],
) {
  const { repository, pathPolicy, git } = options;
  const project = repository.getProject(projectId);
  if (!project) throw invalid();
  const root = pathPolicy.approvedRootFor(project.path);
  if (!root) throw invalid();
  const adapter = new GitMetadataAdapter(pathPolicy, git);
  const inspected = await adapter.inspect(project.path).catch(() => null);
  if (inspected?.kind !== "worktree" || inspected.currentWorktreePath !== project.path)
    throw invalid();
  const target = inspected.worktrees.find((w) => w.current)?.head;
  if (target?.kind !== "branch")
    throw new AgentPlatformError("AGENT_INVALID_STATE", "프로젝트에 체크아웃한 브랜치가 없어요.");
  const run = async (cwd: string, args: string[]) =>
    (await git.run(cwd, root, args)).toString("utf8");
  const dirty = async (path: string) =>
    (await run(path, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"]))
      .length > 0;
  const targetDirty = await dirty(project.path).catch(() => {
    throw invalid();
  });
  const paths = new Map<string, Set<string>>();
  const targetPaths = new Map<string, Set<string>>();
  const changedFiles = async (range: string) =>
    new Set(
      (
        await run(project.path, [
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--name-only",
          "--no-renames",
          "-z",
          range,
          "--",
        ])
      )
        .split("\0")
        .filter(Boolean),
    );
  const common = (left: Set<string>, right: Set<string>) => {
    let count = 0;
    for (const path of left) if (right.has(path)) count++;
    return count;
  };
  const rows: Omit<ProjectBranches["comparisons"][number], "shared" | "includes">[] = [];
  const ancestors = new Map<string, Set<string>>();
  // Bound process fanout, and let healthy siblings remain usable when one checkout disappeared.
  for (const { workProjectId, branch } of sources) {
    const work = repository.getProject(workProjectId);
    const source = inspected.worktrees.find((w) => !w.current && w.path === work?.path)?.head;
    if (!work || source?.kind !== "branch" || source.name !== branch) continue;
    try {
      if (pathPolicy.approvedRootFor(work.path) !== root) continue;
      // A registered path could now be a different checkout or have an unsafe .git pointer.
      const checked = await adapter.inspect(work.path);
      if (
        checked.kind !== "worktree" ||
        checked.currentWorktreePath !== work.path ||
        checked.commonDirectory !== inspected.commonDirectory
      )
        continue;
      const local = checked.worktrees.find((w) => w.current)?.head;
      if (local?.kind !== "branch" || local.name !== branch || local.oid !== source.oid) continue;
      const [base, counts, names, changed] = await Promise.all([
        run(project.path, ["merge-base", target.oid, source.oid]),
        run(project.path, ["rev-list", "--left-right", "--count", target.oid + "..." + source.oid]),
        changedFiles(target.oid + "..." + source.oid),
        dirty(work.path),
      ]);
      const [behind, ahead] = counts.trim().split(/\s+/u).map(Number);
      if (
        behind === undefined ||
        ahead === undefined ||
        !Number.isSafeInteger(ahead) ||
        !Number.isSafeInteger(behind)
      )
        continue;
      const fork = base.trim();
      if (behind && ahead && !targetPaths.has(fork))
        targetPaths.set(fork, await changedFiles(fork + ".." + target.oid));
      const moved = targetPaths.get(fork);
      // A selected branch can contain another worktree's committed work even if its files
      // were later renamed or reverted. Compare tips, independent of path overlap.
      if (ahead > 1 && sources.length > 1)
        ancestors.set(
          workProjectId,
          new Set(
            (
              await run(project.path, [
                "for-each-ref",
                "--format=%(objectname)",
                "--merged=" + source.oid,
                "--no-merged=" + target.oid,
                "refs/heads/",
              ])
            ).split("\n"),
          ),
        );
      paths.set(workProjectId, names);
      rows.push({
        workProjectId,
        base: fork,
        ahead,
        behind,
        dirty: changed,
        files: names.size,
        targetOverlap: moved ? common(names, moved) : 0,
        pair: { headCommit: source.oid, targetBranch: target.name, targetCommit: target.oid },
      });
    } catch {
      continue;
    }
  }
  const map: ProjectBranches = {
    target: { branch: target.name, commit: target.oid, dirty: targetDirty },
    comparisons: rows.map((row) => ({
      ...row,
      includes: rows
        .filter(
          (other) =>
            other !== row &&
            other.ahead > 0 &&
            (other.pair.headCommit === row.pair.headCommit ||
              ancestors.get(row.workProjectId)?.has(other.pair.headCommit)),
        )
        .map((other) => other.workProjectId),
      shared: rows.flatMap((other) => {
        if (other === row) return [];
        const files = common(paths.get(row.workProjectId)!, paths.get(other.workProjectId)!);
        return files ? [{ workProjectId: other.workProjectId, files }] : [];
      }),
    })),
  };
  return { map, paths };
}

/** Recheck names, object IDs and uncommitted work after all asynchronous preparation. */
export async function verifyBranchEnds(
  options: AgentWorkspaceOptions,
  projectId: string,
  source: Source,
  pair: BranchPair,
) {
  const check = async (id: string, branch: string, head: string) => {
    const project = options.repository.getProject(id);
    if (!project) throw invalid();
    const root = options.pathPolicy.approvedRootFor(project.path);
    const checked = await options.pathPolicy.validate(project.path).catch(() => null);
    if (!root || checked?.realPath !== project.path) throw invalid();
    const git = options.git;
    const status = await git
      .run(project.path, root, [
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "--branch",
        "--no-ahead-behind",
        "--untracked-files=normal",
      ])
      .catch(() => null);
    const lines = status?.toString("utf8").split("\n").filter(Boolean) ?? [];
    if (!lines.includes("# branch.head " + branch) || !lines.includes("# branch.oid " + head))
      throw invalid();
    if (lines.some((line) => !line.startsWith("# ")))
      throw new AgentPlatformError(
        "AGENT_INVALID_STATE",
        "커밋 전 변경이 있어요. 두 작업 자리를 다시 확인해 주세요.",
      );
  };
  await Promise.all([
    check(projectId, pair.targetBranch, pair.targetCommit),
    check(source.workProjectId, source.branch, pair.headCommit),
  ]);
}

/** Re-read before both coordination and execution. A mixed or dirty checkout gets no approval. */
export async function checkBranchPair(
  options: AgentWorkspaceOptions,
  projectId: string,
  source: Source,
  pair: BranchPair,
): Promise<string[]> {
  const { map, paths } = await readBranchMap(options, projectId, [source]);
  const comparison = map.comparisons[0];
  if (
    !comparison ||
    comparison.pair.headCommit !== pair.headCommit ||
    map.target.branch !== pair.targetBranch ||
    map.target.commit !== pair.targetCommit
  )
    throw invalid();
  if (comparison.dirty || map.target.dirty || !comparison.ahead)
    throw new AgentPlatformError(
      "AGENT_INVALID_STATE",
      "커밋하지 않은 변경이 있거나 합칠 커밋이 없어요.",
    );
  return [...paths.get(source.workProjectId)!].map((name) =>
    createHash("sha256").update(name).digest("hex"),
  );
}
