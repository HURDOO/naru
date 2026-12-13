import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type {
  Actor,
  AgentWorktree,
  Artifact,
  HandoffAttachment,
} from "@naru/contracts/naru-agent/v1";
import { checkBranchPair, readBranchMap, verifyBranchEnds } from "./room-branches.js";
import type {
  BranchPair,
  MergeRequest,
  RoomChangesView,
  RoomBranch,
} from "@naru/contracts/naru-agent/v1/room";
import {
  AgentPlatformError,
  type AgentPlatformCore,
  type CommandContext,
} from "../agent-platform/core.js";
import type { NaruRepository } from "../database.js";
import { AppError } from "../errors.js";
import { GitCommandError, type GitCommandRunner } from "../git-metadata.js";
import type { ProjectPathPolicy } from "../path-policy.js";

/** Git work stays under the agent socket's idle timeout so a slow command fails, not the call. */
export const AGENT_GIT_TIMEOUT_MS = 8_000;

export interface AgentWorkspaceOptions {
  readonly core: AgentPlatformCore;
  readonly repository: NaruRepository;
  readonly pathPolicy: ProjectPathPolicy;
  readonly git: GitCommandRunner;
  /** Registers a path as a Naru project (the catalog groups worktrees with their repository). */
  readonly registerProject: (realPath: string, name: string) => Promise<{ readonly id: string }>;
  /**
   * The person's own git config files (e.g. `~/.gitconfig`). Naru's git runs without them, so the
   * merge commit's identity is read from them; the project's own identity comes first.
   */
  readonly personGitConfigFiles?: readonly string[];
  /** Whether a Pane's session runs now; a worktree with one running stays (AP-D036). */
  readonly paneRunning?: (paneId: string) => boolean;
  /** Throws when the path is not a readable document or file inside the project. */
  readonly checkViewPath: (
    projectPath: string,
    kind: "files" | "docs",
    relativePath: string,
  ) => Promise<void>;
  /**
   * A file's text inside a project, under the person's file policy (no symlinks, no protected or
   * sensitive paths): a room's shared document and a new file's diff (AP-D088, AP-D092).
   */
  readonly readText?: (projectPath: string, relativePath: string) => Promise<string>;
}

/** A room's work place as its changes are read (AP-D092). */
export interface RoomWorkPlace {
  readonly taskId: string;
  readonly workProjectId: string;
  /** The project the task merges into. */
  readonly parentProjectId: string;
}

export interface BranchAction {
  readonly roomCompletedAt?: string | undefined;
  readonly workProjectId: string;
  readonly pair: BranchPair;
  readonly requestId: string | null;
}

/** Characters of one file's diff the room's screen gets. */
const DIFF_CHARACTERS = 200_000;

/**
 * Workspace and merge tools (AP-D004 L5/L6, AP-D016, AP-D019). Core decides who may act; this class
 * does the git and Naru project work. Naru never pushes. A merge commits on its own or not at all: a
 * conflict is aborted, so it never leaves conflicts in the person's checkout.
 */
export class AgentWorkspace {
  readonly #options: AgentWorkspaceOptions;
  /** One merge at a time per project (AP-D090): a later one waits for the one before. */
  readonly #mergeLines = new Map<string, Promise<unknown>>();

  constructor(options: AgentWorkspaceOptions) {
    this.#options = options;
  }

  async compareBranches(projectId: string, sources: readonly RoomBranch[]) {
    return (await readBranchMap(this.#options, projectId, sources)).map;
  }

  /** Only a person using the map can reserve a place in the merge order. */
  async prepareBranch(
    context: CommandContext,
    input: BranchAction,
    control: () => void,
  ): Promise<MergeRequest> {
    const { core } = this.#options;
    const { task, branch } = core.selectedWorktree(context.actor, input.workProjectId);
    return this.#inOrder(task.projectId, async () => {
      const fileDigests = await checkBranchPair(
        this.#options,
        task.projectId,
        { workProjectId: input.workProjectId, branch },
        input.pair,
      );
      control();
      return core.requestMerge(context, { ...input, fileDigests });
    });
  }

  /** A final, distinct human action. Never enqueue a delayed merge on receipt of a lead's OK. */
  async mergeBranch(
    context: CommandContext,
    input: BranchAction,
    control: () => void,
  ): Promise<Artifact> {
    const { core } = this.#options;
    const { task } = core.selectedWorktree(context.actor, input.workProjectId);
    return this.#inOrder(task.projectId, () =>
      this.#merge(context, task.id, { ...input, control }),
    );
  }

  #inOrder<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    const line = this.#mergeLines.get(projectId) ?? Promise.resolve();
    const run = line.then(operation);
    this.#mergeLines.set(
      projectId,
      run.catch(() => undefined),
    );
    return run;
  }

  /**
   * What each of a room's work places changed against where it left its project (AP-D092): the
   * branch's and the uncommitted changes since the merge base with the project's HEAD, and new
   * files.
   */
  async roomChanges(places: readonly RoomWorkPlace[]): Promise<RoomChangesView["places"]> {
    const result: RoomChangesView["places"][number][] = [];
    for (const place of places) {
      const project = this.#options.repository.getProject(place.workProjectId);
      const name = project?.name ?? place.workProjectId;
      try {
        const work = this.#project(place.workProjectId);
        const parent = this.#project(place.parentProjectId);
        const root = this.#approvedRoot(work.path);
        const base = await this.#mergeBase(work.path, parent.path, root);
        const branch = await this.#git(work.path, root, [
          "symbolic-ref",
          "--quiet",
          "--short",
          "HEAD",
        ]).then(
          (value) => value.trim(),
          () => null,
        );
        const files = parseNumstat(await this.#git(work.path, root, ["diff", "--numstat", base]));
        const known = new Set(files.map((file) => file.path));
        const untracked = (
          await this.#git(work.path, root, ["ls-files", "--others", "--exclude-standard"])
        )
          .split("\n")
          .filter((path) => path !== "" && !known.has(path))
          .map((path) => ({ path, added: null, removed: null }));
        result.push({
          taskId: place.taskId,
          workProjectId: place.workProjectId,
          name,
          branch,
          base: base.slice(0, 12),
          files: [...files, ...untracked].slice(0, 500),
          error: null,
        });
      } catch (error) {
        result.push({
          taskId: place.taskId,
          workProjectId: place.workProjectId,
          name,
          branch: null,
          base: null,
          files: [],
          error: error instanceof Error ? error.message : "git failed",
        });
      }
    }
    return result;
  }

  /** One file's diff in a room's work place (AP-D092); a new file shows as all added. */
  async roomFileDiff(place: RoomWorkPlace, path: string): Promise<string> {
    const relative = path.trim();
    if (relative === "" || relative.startsWith("/") || relative.split(/[\\/]/u).includes("..")) {
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "Give a path inside the work place.");
    }
    const work = this.#project(place.workProjectId);
    const parent = this.#project(place.parentProjectId);
    const root = this.#approvedRoot(work.path);
    const base = await this.#mergeBase(work.path, parent.path, root);
    const diff = await this.#git(work.path, root, ["diff", base, "--", relative]);
    if (diff.trim() !== "") return diff.slice(0, DIFF_CHARACTERS);
    const read = this.#options.readText;
    if (read === undefined) return "";
    const text = await translate(() => read(work.path, relative));
    return [
      `+++ ${relative} (new)`,
      ...text
        .slice(0, DIFF_CHARACTERS)
        .split("\n")
        .map((line) => `+${line}`),
    ].join("\n");
  }

  /** A document a room's worker shared, read where it is (AP-D088). */
  async readRoomDocument(workProjectId: string, path: string): Promise<string> {
    const read = this.#options.readText;
    if (read === undefined) {
      throw new AgentPlatformError("AGENT_RUNTIME_UNAVAILABLE", "Documents cannot be read here.");
    }
    const project = this.#project(workProjectId);
    this.#approvedRoot(project.path);
    return translate(() => read(project.path, path));
  }

  async #mergeBase(workPath: string, parentPath: string, root: string): Promise<string> {
    const parentHead = (await this.#git(parentPath, root, ["rev-parse", "HEAD"])).trim();
    return (await this.#git(workPath, root, ["merge-base", "HEAD", parentHead])).trim();
  }

  async #branchHead(cwd: string, root: string, branch: string): Promise<string> {
    if (!/^[A-Za-z0-9._/-]+$/u.test(branch) || branch.startsWith("-") || branch.includes("..")) {
      throw new AgentPlatformError("AGENT_INVALID_STATE", "The task branch name is not usable.");
    }
    return (await this.#git(cwd, root, ["rev-parse", `refs/heads/${branch}`])).trim();
  }

  /**
   * Creates `naru/<slug>-<task>` in a sibling worktree inside the approved roots, connects it as a
   * Naru project and records the branch on the task. A retry returns the same worktree.
   */
  async createWorktree(
    context: CommandContext,
    input: { readonly taskId: string; readonly slug: string },
  ): Promise<{ readonly projectId: string; readonly path: string; readonly branch: string }> {
    const { core, repository, pathPolicy } = this.#options;
    const task = core.authorizeWorktree(context.actor, input.taskId);
    const slug = worktreeSlug(input.slug);
    const suffix = task.id.slice(0, 8);
    const branch = `naru/${slug}-${suffix}`;
    const existing = core.findTaskWorktree(task.id, branch);
    if (existing !== null) {
      const project = repository.getProject(existing.projectId);
      if (project !== undefined) return { projectId: project.id, path: project.path, branch };
    }
    const parent = this.#project(task.projectId);
    const root = this.#approvedRoot(parent.path);
    const target = join(dirname(parent.path), `${basename(parent.path)}-${slug}-${suffix}`);
    // The parent path is canonical, so its sibling cannot escape through a symlink.
    if (pathPolicy.approvedRootFor(target) === undefined) {
      throw new AgentPlatformError(
        "AGENT_SCOPE_DENIED",
        "The worktree would be outside the approved project roots.",
      );
    }
    if (await exists(target)) {
      throw new AgentPlatformError("AGENT_INVALID_STATE", "The worktree directory already exists.");
    }
    await this.#git(parent.path, root, ["worktree", "add", "-b", branch, target, "HEAD"]);
    const validated = await translate(() => pathPolicy.validate(target));
    const project = await translate(() =>
      this.#options.registerProject(validated.realPath, `${parent.name} · ${slug}`),
    );
    core.recordWorktree(context, { taskId: task.id, worktreeProjectId: project.id, branch });
    return { projectId: project.id, path: validated.realPath, branch };
  }

  /**
   * Merges the task's branch into the branch checked out in the task's project with a merge commit
   * once the merge gate is open (AP-D019). Refuses a dirty checkout and a detached HEAD; a conflict
   * is aborted and refused, so the agents resolve it in the task's worktree.
   */
  async merge(context: CommandContext, input: { readonly taskId: string }): Promise<Artifact> {
    const { core } = this.#options;
    // Refused at once when the gate is closed; otherwise it takes its place in the project's line,
    // where the gate is checked again (AP-D090).
    const { task } = core.authorizeMerge(context.actor, input.taskId);
    if (core.roomOfTask(task.id) !== null)
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "방의 합치기는 사람이 워크트리에서 실행해요.",
      );
    return this.#inOrder(task.projectId, () => this.#merge(context, input.taskId));
  }

  async #merge(
    context: CommandContext,
    taskId: string,
    action?: BranchAction & { control: () => void },
  ): Promise<Artifact> {
    const { core } = this.#options;
    const { task, branch } = action
      ? core.selectedWorktree(context.actor, action.workProjectId)
      : core.authorizeMerge(context.actor, taskId);
    if (task.id !== taskId)
      throw new AgentPlatformError("AGENT_REVISION_STALE", "작업이 바뀌었어요.");
    if (action)
      await checkBranchPair(
        this.#options,
        task.projectId,
        { workProjectId: action.workProjectId, branch },
        action.pair,
      );
    const project = this.#project(task.projectId);
    const root = this.#approvedRoot(project.path);
    if (!/^[A-Za-z0-9._/-]+$/u.test(branch) || branch.startsWith("-") || branch.includes("..")) {
      throw new AgentPlatformError("AGENT_INVALID_STATE", "The task branch name is not usable.");
    }
    // A room's task merges only the commit the person approved (AP-D090).
    const head = await this.#branchHead(project.path, root, branch);
    core.assertMergeHead(task.id, head);
    const target = (
      await this.#git(project.path, root, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
        refusal: "The project has no branch checked out (detached HEAD).",
      })
    ).trim();
    if (target === branch) {
      throw new AgentPlatformError(
        "AGENT_INVALID_STATE",
        "The project already has the task branch checked out.",
      );
    }
    const changes = await this.#git(project.path, root, [
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]);
    if (changes.trim() !== "") {
      throw new AgentPlatformError(
        "AGENT_INVALID_STATE",
        `The project checkout of ${target} has uncommitted changes; ask the person first.`,
      );
    }
    const before = (await this.#git(project.path, root, ["rev-parse", "HEAD"])).trim();
    const title = task.title.replace(/\s+/gu, " ").trim().slice(0, 100);
    const config = [...MERGE_CONFIG, ...(await this.#identity(project.path, root))];
    // Revalidate after async preparation. Git receives the exact object, never a moving branch.
    const latest = await this.#branchHead(project.path, root, branch);
    if (head !== latest)
      throw new AgentPlatformError("AGENT_REVISION_STALE", "The branch changed before merging.");
    let receipt = context;
    if (action) {
      const { pair, workProjectId, requestId } = action;
      // Never abort a merge the person already started in their checkout.
      const inProgress = await this.#options.git
        .run(project.path, root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])
        .then(
          () => true,
          (err: unknown) =>
            !(err instanceof GitCommandError && err.reason === "exit" && err.exitCode === 1),
        );
      if (inProgress)
        throw new AgentPlatformError(
          "AGENT_INVALID_STATE",
          "기준 브랜치에서 진행 중인 합치기를 먼저 확인해 주세요.",
        );
      await verifyBranchEnds(this.#options, task.projectId, { workProjectId, branch }, pair);
      action.control();
      const selected = core.selectedWorktree(context.actor, workProjectId);
      const request = selected.request;
      if (
        !request ||
        request.id !== requestId ||
        request.workProjectId !== workProjectId ||
        request.roomCompletedAt !== action.roomCompletedAt ||
        request.person === "declined" ||
        request.lead !== "ok" ||
        request.targetBranch !== target ||
        request.targetCommit !== before ||
        pair.targetCommit !== before ||
        pair.targetBranch !== target ||
        pair.headCommit !== latest ||
        !["done", "review"].includes(selected.task.status) ||
        selected.branch !== branch
      )
        throw new AgentPlatformError(
          "AGENT_REVISION_STALE",
          "합치기 대상이나 허락이 바뀌었어요. 워크트리에서 다시 확인해 주세요.",
        );
      // Reserve the caller's key before touching Git. Keep the result key separate from the vote.
      receipt = {
        ...context,
        idempotencyKey: createHash("sha256")
          .update("branch-result:" + request.id)
          .digest("hex"),
      };
      if (core.commandRecorded(context.actor, receipt.idempotencyKey))
        throw new AgentPlatformError("AGENT_INVALID_STATE", "이미 처리한 요청이에요.");
      core.answerMerge(context, { requestId: request.id, as: "person", approve: true });
    }
    core.authorizeMerge(context.actor, taskId);
    core.assertMergeHead(task.id, latest);
    try {
      await this.#git(
        project.path,
        root,
        [
          "merge",
          "--no-ff",
          "--no-edit",
          "--quiet",
          "-m",
          `Merge ${branch}: ${title}`,
          "-m",
          `Naru-Task: ${task.id}`,
          head,
        ],
        { config },
      );
    } catch (error) {
      const refusal = await this.#refuseMerge(project.path, root, branch, target, error, !!action);
      if (action?.requestId) core.closeFailedMerge(receipt, action.requestId);
      throw refusal;
    }
    const commit = (await this.#git(project.path, root, ["rev-parse", "HEAD"])).trim();
    return core.recordMerge(receipt, {
      taskId: task.id,
      commit,
      summary:
        commit === before
          ? `${branch} was already in ${target}`
          : `${branch} → ${target} (merge commit)`,
    });
  }

  /**
   * Removes a merged task's worktree and branch when its job completes (AP-D030, AP-D036): only a
   * worktree Naru made, with nothing uncommitted or untracked, whose branch is in the merge commit
   * and whose project has no running Pane and no Agent Platform record. Anything else stays, with the reason.
   * Remote repositories are never touched.
   */
  async removeMergedWorktree(
    worktree: AgentWorktree,
    mergeCommit: string,
  ): Promise<WorktreeRemoval> {
    const { core, repository } = this.#options;
    const branch = worktree.branch;
    const kept = (reason: NonNullable<WorktreeRemoval["reason"]>): WorktreeRemoval => ({
      branch,
      removed: false,
      branchDeleted: false,
      reason,
    });
    const project = repository.getProject(worktree.projectId);
    const parent = repository.getProject(worktree.parentProjectId);
    if (project === undefined || parent === undefined) return kept("missing");
    if (!/^[A-Za-z0-9._/-]+$/u.test(branch) || branch.startsWith("-") || branch.includes("..")) {
      return kept("failed");
    }
    if (!/^[0-9a-f]{7,64}$/u.test(mergeCommit)) return kept("unmerged");
    // Every project has Pane records; one that runs (a terminal or agent in the worktree) counts.
    const running = this.#options.paneRunning ?? (() => false);
    if (
      repository.getWorkspace(project.id).panes.some((pane) => running(pane.id)) ||
      core.countProjectAgentRecords(project.id) > 0
    ) {
      return kept("in-use");
    }
    let root: string;
    try {
      root = this.#approvedRoot(parent.path);
      this.#approvedRoot(project.path);
    } catch {
      return kept("failed");
    }
    try {
      const changes = await this.#git(project.path, root, [
        "status",
        "--porcelain",
        "--untracked-files=all",
      ]);
      if (changes.trim() !== "") return kept("changes");
      const merged = await this.#git(parent.path, root, [
        "merge-base",
        "--is-ancestor",
        `refs/heads/${branch}`,
        mergeCommit,
      ]).then(
        () => true,
        () => false,
      );
      if (!merged) return kept("unmerged");
      // Without --force: git itself refuses a worktree that is not clean.
      await this.#git(parent.path, root, ["worktree", "remove", project.path]);
    } catch {
      return kept("failed");
    }
    const branchDeleted = await this.#git(parent.path, root, ["branch", "-d", branch]).then(
      () => true,
      () => false,
    );
    repository.deleteProject(project.id);
    return { branch, removed: true, branchDeleted, reason: null };
  }

  /**
   * A failed merge that stopped on conflicts is aborted, so the person's checkout is as it was; the
   * agents resolve the conflict in the task's worktree and get the result reviewed again.
   */
  async #refuseMerge(
    cwd: string,
    root: string,
    branch: string,
    target: string,
    error: unknown,
    onMap: boolean,
  ): Promise<unknown> {
    const merging = await this.#git(cwd, root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).then(
      () => true,
      () => false,
    );
    if (!merging) return error;
    const conflicted = (
      await this.#git(cwd, root, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "")
    )
      .split("\n")
      .filter((line) => line !== "");
    const restored = await this.#git(cwd, root, ["merge", "--abort"]).then(
      () => true,
      () => false,
    );
    const files =
      conflicted.length === 0
        ? ""
        : ` (${conflicted.slice(0, 20).join(", ")}${conflicted.length > 20 ? ", …" : ""})`;
    if (onMap)
      return new AgentPlatformError(
        "AGENT_INVALID_STATE",
        restored
          ? `변경이 충돌해 ${target}을 원래대로 돌렸어요. 작업 분기에서 충돌을 풀고 다시 검토해 주세요.`
          : `충돌로 합치기를 멈췄어요. 자동으로 되돌리지 못해 ${target}의 상태를 확인해야 해요.`,
      );
    return new AgentPlatformError(
      "AGENT_INVALID_STATE",
      restored
        ? `${branch} conflicts with ${target}${files}. Merge ${target} into the task branch in its ` +
            "worktree, resolve the conflicts, get it reviewed again, then merge."
        : `${branch} conflicts with ${target}${files} and the merge could not be undone; ask the ` +
            "person to look at the project checkout.",
    );
  }

  /** The merge commit's identity: the project's own, else the person's, else Naru's. */
  async #identity(cwd: string, root: string): Promise<readonly string[]> {
    const sources = [
      [],
      ...(this.#options.personGitConfigFiles ?? []).map((file) => ["--file", file]),
    ];
    for (const source of sources) {
      const read = (key: string) =>
        this.#git(cwd, root, ["config", ...source, "--get", key]).then(
          (value) => value.trim(),
          () => "",
        );
      const name = await read("user.name");
      const email = await read("user.email");
      if (name !== "" && email !== "") return [`user.name=${name}`, `user.email=${email}`];
    }
    return ["user.name=Naru", "user.email=naru@localhost"];
  }

  /** Opens a Files or Docs Pane for the person, titled so they know an agent opened it. */
  async openPane(
    context: CommandContext,
    input: {
      readonly projectId: string;
      readonly kind: "files" | "docs";
      readonly title: string;
      readonly path?: string;
    },
  ): Promise<{ readonly paneId: string; readonly projectId: string }> {
    const { core, repository } = this.#options;
    core.authorizePaneOpen(context.actor, input.projectId);
    const project = this.#project(input.projectId);
    if (input.path !== undefined) {
      if (input.kind === "docs" && !input.path.startsWith("docs/")) {
        throw new AgentPlatformError(
          "AGENT_SCOPE_DENIED",
          "A Docs Pane opens documents under docs/ only.",
        );
      }
      await translate(() => this.#options.checkViewPath(project.path, input.kind, input.path!));
    }
    const pane = await translate(() =>
      Promise.resolve().then(() =>
        repository.createAgentViewPane(
          project.id,
          input.kind,
          `${input.title} · agent`,
          input.path ?? null,
        ),
      ),
    );
    return { paneId: pane.id, projectId: project.id };
  }

  /**
   * A check request's file and document attachments must be readable where its agent works: its
   * worktree (AP-D049), else the request's project (AP-D050). A person-made request is not checked.
   */
  async checkAttachments(
    actor: Actor,
    projectId: string | null,
    attachments: readonly HandoffAttachment[],
  ): Promise<void> {
    const paths = attachments.filter(
      (attachment): attachment is Extract<HandoffAttachment, { kind: "file" | "doc" }> =>
        attachment.kind === "file" || attachment.kind === "doc",
    );
    if (paths.length === 0) return;
    const agent =
      actor.kind === "agent"
        ? this.#options.core.getAgentSession({ kind: "system" }, actor.agentSessionId)
        : null;
    const rootId =
      (agent === null ? null : this.#options.core.agentWorkPlace(agent.id)) ?? projectId;
    if (rootId === null) {
      throw new AgentPlatformError("AGENT_SCOPE_DENIED", "File attachments need a project.");
    }
    const root = this.#project(rootId);
    for (const attachment of paths) {
      const kind = attachment.kind === "doc" ? "docs" : "files";
      if (kind === "docs" && !attachment.path.startsWith("docs/")) {
        throw new AgentPlatformError(
          "AGENT_SCOPE_DENIED",
          "A document attachment is a path under docs/.",
        );
      }
      await translate(() => this.#options.checkViewPath(root.path, kind, attachment.path));
    }
  }

  #project(projectId: string): {
    readonly id: string;
    readonly name: string;
    readonly path: string;
  } {
    const project = this.#options.repository.getProject(projectId);
    if (project === undefined) {
      throw new AgentPlatformError("AGENT_NOT_FOUND", "The project is no longer connected.");
    }
    return project;
  }

  #approvedRoot(path: string): string {
    const root = this.#options.pathPolicy.approvedRootFor(path);
    if (root === undefined) {
      throw new AgentPlatformError(
        "AGENT_SCOPE_DENIED",
        "The project is outside the approved project roots.",
      );
    }
    return root;
  }

  async #git(
    cwd: string,
    root: string,
    args: readonly string[],
    options: { readonly refusal?: string; readonly config?: readonly string[] } = {},
  ): Promise<string> {
    const config = (options.config ?? []).flatMap((entry) => ["-c", entry]);
    try {
      return (await this.#options.git.run(cwd, root, [...config, ...args])).toString("utf8");
    } catch (error) {
      if (error instanceof GitCommandError && error.reason === "exit") {
        throw new AgentPlatformError(
          "AGENT_INVALID_STATE",
          options.refusal ?? `git ${args[0]} failed: ${firstLine(error.stderr)}`,
        );
      }
      throw new AgentPlatformError(
        "AGENT_RUNTIME_UNAVAILABLE",
        `git ${args[0]} did not finish in time.`,
      );
    }
  }
}

/** What became of a merged task's worktree when its job completed (AP-D036). */
export interface WorktreeRemoval {
  readonly branch: string;
  readonly removed: boolean;
  /** `git branch -d` refuses a branch that is not merged into the checked-out branch. */
  readonly branchDeleted: boolean;
  /**
   * Why it stays: uncommitted or untracked work (`changes`), commits not in the merge
   * (`unmerged`), a Pane or Naru record in its project (`in-use`), already gone (`missing`), or git
   * refused (`failed`).
   */
  readonly reason: "changes" | "unmerged" | "in-use" | "missing" | "failed" | null;
}

/** Naru's own git never runs repository code: hooks would run in the server with its bare env. */
const MERGE_CONFIG = ["core.hooksPath=/dev/null"] as const;

/** Lowercase letters, digits and dashes; what is left of the agent's label, never empty. */
export function worktreeSlug(label: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32)
    .replace(/-+$/u, "");
  return slug === "" ? "task" : slug;
}

/** `git diff --numstat` lines: added, removed (`-` for binary) and path. */
export function parseNumstat(
  output: string,
): { readonly path: string; readonly added: number | null; readonly removed: number | null }[] {
  return output
    .split("\n")
    .map((line) => /^(\d+|-)\t(\d+|-)\t(.+)$/u.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({
      path: match[3]!,
      added: match[1] === "-" ? null : Number(match[1]),
      removed: match[2] === "-" ? null : Number(match[2]),
    }));
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function firstLine(stderr: Buffer): string {
  return (
    stderr
      .toString("utf8")
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

/** Naru's own refusals (path policy, catalog) reach the agent as Agent Platform errors. */
async function translate<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AppError) {
      throw new AgentPlatformError(
        error.statusCode === 403 ? "AGENT_SCOPE_DENIED" : "AGENT_INVALID_STATE",
        error.message,
      );
    }
    throw error;
  }
}
