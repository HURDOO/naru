import type Database from "better-sqlite3";
import {
  type Actor,
  type AgentEvent,
  type AgentEventType,
  type AgentSession,
  type AgentTask,
  type AgentWorktree,
  type Artifact,
  type Handoff,
  type Instruction,
  type InstructionReceipt,
  type InstructionScope,
  type IntentContract,
  type JobMessage,
  type JobReport,
  type Plan,
  type Review,
  type Run,
  type SharedProcess,
  type WorkPreview,
  type WorkDraft,
  type PaneHandover,
  type PaneConversation,
  type PaneMessage,
  type HandoffReceipt,
  HandoffPayloadSchema,
  HandoffResolutionSchema,
  IntentContractBodySchema,
  JobReportSchema,
} from "@naru/contracts/naru-agent/v1";
import { z } from "zod";
import { pickAgentNameWord } from "./agent-names.js";
import { AgentRoomStore } from "./room-store.js";

/** SQL mapping for the v20 Agent Platform tables. Policy lives in AgentPlatformCore. */
export class AgentPlatformStore {
  readonly #database: Database.Database;
  /** Rooms (v35, AP-D087): the same database, so their writes join the same transactions. */
  readonly rooms: AgentRoomStore;

  constructor(database: Database.Database) {
    this.#database = database;
    this.rooms = new AgentRoomStore(database);
  }

  transaction<T>(work: () => T): T {
    return this.#database.transaction(work)();
  }

  /** Connected Naru projects by name (no paths): what a main orchestrator may plan across. */
  listProjects(): { readonly id: string; readonly name: string }[] {
    return this.#database.prepare("SELECT id, name FROM projects ORDER BY name, id").all() as {
      id: string;
      name: string;
    }[];
  }

  projectExists(projectId: string): boolean {
    return (
      this.#database.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId) !== undefined
    );
  }

  // Instructions ---------------------------------------------------------------------------------

  insertInstruction(instruction: Instruction): void {
    const scope = scopeColumns(instruction.scope);
    this.#database
      .prepare(
        `INSERT INTO agent_instructions (
           id, scope_kind, project_id, task_id, agent_session_id, author_kind,
           author_agent_session_id, channel, origin_user_instruction_id, supersedes_id, verbatim,
           forgotten_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        instruction.id,
        scope.kind,
        scope.projectId,
        scope.taskId,
        scope.agentSessionId,
        instruction.author.kind,
        instruction.author.kind === "agent" ? instruction.author.agentSessionId : null,
        instruction.channel,
        instruction.originUserInstructionId,
        instruction.supersedesId,
        instruction.verbatim,
        instruction.createdAt,
      );
  }

  getInstruction(id: string): Instruction | null {
    const row = this.#database.prepare("SELECT * FROM agent_instructions WHERE id = ?").get(id) as
      InstructionRow | undefined;
    return row === undefined ? null : instructionFromRow(row);
  }

  /**
   * Human instructions that apply to a project, task or agent, oldest first, excluding ones that a
   * later instruction superseded. Global instructions always apply. With `openJobsOnly` (what agents
   * work by, AP-D044), a completed job's instructions and words to a cleaned-up agent are left out.
   */
  listApplicableHumanInstructions(target: {
    readonly projectId: string | null;
    readonly taskId: string | null;
    readonly agentSessionId: string | null;
    /** Also what the person said directly to any agent of the project (orchestrators). */
    readonly agentWords?: boolean;
    readonly openJobsOnly?: boolean;
  }): Instruction[] {
    const rows = this.#database
      .prepare(
        `SELECT * FROM agent_instructions AS i
         WHERE i.author_kind = 'human'
           AND (
             i.scope_kind = 'global'
             OR (i.scope_kind = 'project' AND i.project_id = @projectId)
             OR (i.scope_kind = 'task' AND i.task_id = @taskId)
             OR (i.scope_kind = 'agent' AND i.agent_session_id = @agentSessionId)
             OR (@agentWords = 1 AND i.scope_kind = 'agent' AND i.project_id IS @projectId)
           )
           AND NOT EXISTS (
             SELECT 1 FROM agent_instructions AS later WHERE later.supersedes_id = i.id
           )
           ${
             target.openJobsOnly === true
               ? `AND NOT ${inCompletedJob("i.id")}
                  AND NOT (i.scope_kind = 'agent' AND EXISTS (
                    SELECT 1 FROM agent_sessions AS s
                    WHERE s.id = i.agent_session_id AND s.retired_at IS NOT NULL
                  ))`
               : ""
           }
         ORDER BY i.created_at, i.rowid`,
      )
      .all({
        projectId: target.projectId,
        taskId: target.taskId,
        agentSessionId: target.agentSessionId,
        agentWords: target.agentWords === true ? 1 : 0,
      }) as InstructionRow[];
    return rows.map(instructionFromRow);
  }

  /**
   * Instructions addressed to an agent or its tasks (and, for a project orchestrator, to its
   * project), by anyone, still in force, oldest first. With `openJobsOnly` (AP-D044), not those of
   * a job the person completed.
   */
  listAddressedInstructions(
    agentSessionId: string,
    projectId: string | null,
    limit: number,
    options: { readonly openJobsOnly?: boolean } = {},
  ): Instruction[] {
    const rows = this.#database
      .prepare(
        `SELECT * FROM (
           SELECT i.*, i.rowid AS position FROM agent_instructions AS i
           WHERE (
               (i.scope_kind = 'agent' AND i.agent_session_id = @agentSessionId)
               OR (i.scope_kind = 'task' AND i.task_id IN (
                 SELECT id FROM agent_tasks WHERE assignee_agent_session_id = @agentSessionId
               ))
               -- A room's goal is its workers', not the project orchestrator's (AP-D088).
               OR (i.scope_kind = 'project' AND i.project_id = @projectId
                 AND i.id NOT IN (SELECT goal_instruction_id FROM agent_rooms))
               OR i.id IN (
                 SELECT goal_instruction_id FROM agent_room_members
                 WHERE agent_session_id = @agentSessionId
               )
             )
             AND NOT EXISTS (
               SELECT 1 FROM agent_instructions AS later WHERE later.supersedes_id = i.id
             )
             ${options.openJobsOnly === true ? `AND NOT ${inCompletedJob("i.id")}` : ""}
           ORDER BY i.created_at DESC, i.rowid DESC
           LIMIT @limit
         ) ORDER BY created_at, position`,
      )
      .all({ agentSessionId, projectId, limit }) as InstructionRow[];
    return rows.map(instructionFromRow);
  }

  forgetInstruction(id: string, forgottenAt: string): boolean {
    return (
      this.#database
        .prepare(
          `UPDATE agent_instructions SET verbatim = NULL, forgotten_at = ?
           WHERE id = ? AND forgotten_at IS NULL`,
        )
        .run(forgottenAt, id).changes === 1
    );
  }

  // Intent contracts and plans -------------------------------------------------------------------

  nextIntentContractVersion(projectId: string): number {
    return nextVersion(this.#database, "agent_intent_contracts", projectId);
  }

  insertIntentContract(contract: IntentContract): void {
    this.#database
      .prepare(
        `INSERT INTO agent_intent_contracts (
           id, project_id, version, status, body_json, source_instruction_id,
           approved_by_handoff_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        contract.id,
        contract.projectId,
        contract.version,
        contract.status,
        JSON.stringify(contract.body),
        contract.sourceInstructionId,
        contract.approvedByHandoffId,
        contract.createdAt,
      );
  }

  getIntentContract(id: string): IntentContract | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_intent_contracts WHERE id = ?")
      .get(id) as IntentContractRow | undefined;
    return row === undefined ? null : intentContractFromRow(row);
  }

  getApprovedIntentContract(projectId: string): IntentContract | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_intent_contracts WHERE project_id = ? AND status = 'approved'")
      .get(projectId) as IntentContractRow | undefined;
    return row === undefined ? null : intentContractFromRow(row);
  }

  /** The newest proposal after the approved version: what still waits for the user. */
  getPendingIntentContract(projectId: string): IntentContract | null {
    const row = this.#database
      .prepare(
        `SELECT * FROM agent_intent_contracts
         WHERE project_id = ? AND status = 'proposed' AND version > COALESCE(
           (SELECT MAX(version) FROM agent_intent_contracts
            WHERE project_id = ? AND status = 'approved'), 0)
         ORDER BY version DESC LIMIT 1`,
      )
      .get(projectId, projectId) as IntentContractRow | undefined;
    return row === undefined ? null : intentContractFromRow(row);
  }

  approveIntentContract(id: string, projectId: string, handoffId: string | null): void {
    this.#database
      .prepare(
        `UPDATE agent_intent_contracts SET status = 'superseded'
         WHERE project_id = ? AND status = 'approved'`,
      )
      .run(projectId);
    this.#database
      .prepare(
        `UPDATE agent_intent_contracts SET status = 'approved', approved_by_handoff_id = ?
         WHERE id = ?`,
      )
      .run(handoffId, id);
  }

  nextPlanVersion(projectId: string): number {
    return nextVersion(this.#database, "agent_plans", projectId);
  }

  insertPlan(plan: Plan): void {
    if (plan.status === "active") {
      this.#database
        .prepare(
          "UPDATE agent_plans SET status = 'superseded' WHERE project_id = ? AND status = 'active'",
        )
        .run(plan.projectId);
    }
    this.#database
      .prepare(
        `INSERT INTO agent_plans (
           id, project_id, version, status, owner_agent_session_id, summary, intent_contract_id,
           created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        plan.id,
        plan.projectId,
        plan.version,
        plan.status,
        plan.ownerAgentSessionId,
        plan.summary,
        plan.intentContractId,
        plan.createdAt,
      );
  }

  getActivePlan(projectId: string): Plan | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_plans WHERE project_id = ? AND status = 'active'")
      .get(projectId) as PlanRow | undefined;
    return row === undefined ? null : planFromRow(row);
  }

  getPlan(id: string): Plan | null {
    const row = this.#database.prepare("SELECT * FROM agent_plans WHERE id = ?").get(id) as
      PlanRow | undefined;
    return row === undefined ? null : planFromRow(row);
  }

  // Tasks ----------------------------------------------------------------------------------------

  insertTask(task: AgentTask): void {
    this.#database
      .prepare(
        `INSERT INTO agent_tasks (
           id, project_id, plan_id, title, purpose, completion_criteria_json, status, priority,
           assignee_agent_session_id, origin_instruction_id, intent_contract_id, revision,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        task.id,
        task.projectId,
        task.planId,
        task.title,
        task.purpose,
        JSON.stringify(task.completionCriteria),
        task.status,
        task.priority,
        task.assigneeAgentSessionId,
        task.originInstructionId,
        task.intentContractId,
        task.revision,
        task.createdAt,
        task.updatedAt,
      );
    this.#replaceDependencies(task.id, task.dependsOn);
  }

  getTask(id: string): AgentTask | null {
    const row = this.#database.prepare("SELECT * FROM agent_tasks WHERE id = ?").get(id) as
      TaskRow | undefined;
    return row === undefined ? null : this.#taskFromRow(row);
  }

  /** A project's tasks; with `openJobsOnly`, not those of a job the person completed (AP-D044). */
  listTasks(projectId: string, options: { readonly openJobsOnly?: boolean } = {}): AgentTask[] {
    const rows = this.#database
      .prepare(
        `SELECT * FROM agent_tasks AS t WHERE t.project_id = ?
         ${options.openJobsOnly === true ? `AND NOT ${inCompletedJob("t.origin_instruction_id")}` : ""}
         ORDER BY t.priority DESC, t.created_at`,
      )
      .all(projectId) as TaskRow[];
    return rows.map((row) => this.#taskFromRow(row));
  }

  /** How many of a project's tasks belong to jobs the person completed (AP-D044). */
  countCompletedJobTasks(projectId: string): number {
    return (
      this.#database
        .prepare(
          `SELECT COUNT(*) AS count FROM agent_tasks AS t
           WHERE t.project_id = ? AND ${inCompletedJob("t.origin_instruction_id")}`,
        )
        .get(projectId) as { count: number }
    ).count;
  }

  /** Writes a whole task row only when the stored revision still matches. */
  updateTask(task: AgentTask, expectedRevision: number): boolean {
    const result = this.#database
      .prepare(
        `UPDATE agent_tasks SET
           plan_id = ?, title = ?, purpose = ?, completion_criteria_json = ?, status = ?,
           priority = ?, assignee_agent_session_id = ?, intent_contract_id = ?, revision = ?,
           updated_at = ?
         WHERE id = ? AND revision = ?`,
      )
      .run(
        task.planId,
        task.title,
        task.purpose,
        JSON.stringify(task.completionCriteria),
        task.status,
        task.priority,
        task.assigneeAgentSessionId,
        task.intentContractId,
        task.revision,
        task.updatedAt,
        task.id,
        expectedRevision,
      );
    if (result.changes !== 1) return false;
    this.#replaceDependencies(task.id, task.dependsOn);
    return true;
  }

  /** Every task reachable through depends_on edges, starting from the given tasks. */
  dependencyClosure(taskIds: readonly string[]): Set<string> {
    const seen = new Set<string>();
    const pending = [...taskIds];
    const next = this.#database.prepare(
      "SELECT depends_on_task_id FROM agent_task_dependencies WHERE task_id = ?",
    );
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const dependency of next.pluck().all(current) as string[]) pending.push(dependency);
    }
    return seen;
  }

  #replaceDependencies(taskId: string, dependsOn: readonly string[]): void {
    this.#database.prepare("DELETE FROM agent_task_dependencies WHERE task_id = ?").run(taskId);
    const insert = this.#database.prepare(
      "INSERT INTO agent_task_dependencies (task_id, depends_on_task_id) VALUES (?, ?)",
    );
    for (const dependency of dependsOn) insert.run(taskId, dependency);
  }

  #taskFromRow(row: TaskRow): AgentTask {
    const dependsOn = this.#database
      .prepare(
        `SELECT depends_on_task_id FROM agent_task_dependencies WHERE task_id = ?
         ORDER BY depends_on_task_id`,
      )
      .pluck()
      .all(row.id) as string[];
    return {
      id: row.id,
      projectId: row.project_id,
      planId: row.plan_id,
      title: row.title,
      purpose: row.purpose,
      completionCriteria: StringListSchema.parse(JSON.parse(row.completion_criteria_json)),
      status: row.status,
      priority: row.priority,
      assigneeAgentSessionId: row.assignee_agent_session_id,
      originInstructionId: row.origin_instruction_id,
      intentContractId: row.intent_contract_id,
      dependsOn,
      revision: row.revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // Runs -----------------------------------------------------------------------------------------

  nextRunAttempt(taskId: string): number {
    const current = this.#database
      .prepare("SELECT COALESCE(MAX(attempt), 0) FROM agent_runs WHERE task_id = ?")
      .pluck()
      .get(taskId) as number;
    return current + 1;
  }

  insertRun(run: Run): void {
    this.#database
      .prepare(
        `INSERT INTO agent_runs (
           id, task_id, agent_session_id, runtime, model, status, attempt, error_class, summary,
           started_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.taskId,
        run.agentSessionId,
        run.runtime,
        run.model,
        run.status,
        run.attempt,
        run.errorClass,
        run.summary,
        run.startedAt,
        run.finishedAt,
      );
  }

  getRun(id: string): Run | null {
    const row = this.#database.prepare("SELECT * FROM agent_runs WHERE id = ?").get(id) as
      RunRow | undefined;
    return row === undefined ? null : runFromRow(row);
  }

  listRuns(taskId: string): Run[] {
    const rows = this.#database
      .prepare("SELECT * FROM agent_runs WHERE task_id = ? ORDER BY started_at, rowid")
      .all(taskId) as RunRow[];
    return rows.map(runFromRow);
  }

  listRunsByStatus(statuses: readonly Run["status"][]): Run[] {
    const placeholders = statuses.map(() => "?").join(", ");
    const rows = this.#database
      .prepare(`SELECT * FROM agent_runs WHERE status IN (${placeholders}) ORDER BY started_at`)
      .all(...statuses) as RunRow[];
    return rows.map(runFromRow);
  }

  updateRun(run: Run): void {
    this.#database
      .prepare(
        `UPDATE agent_runs SET status = ?, error_class = ?, summary = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(run.status, run.errorClass, run.summary, run.finishedAt, run.id);
  }

  // Agent sessions -------------------------------------------------------------------------------

  insertAgentSession(session: AgentSession): void {
    this.#database
      .prepare(
        `INSERT INTO agent_sessions (
           id, project_id, role, runtime, runtime_session_ref, parent_agent_session_id, native,
           observation, conversation_writer, human_hold_since, status, pane_id, launch_mode,
           task_id, work_project_id, name_word, role_line, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.projectId,
        session.role,
        session.runtime,
        session.runtimeSessionRef,
        session.parentAgentSessionId,
        session.native ? 1 : 0,
        session.observation,
        session.conversationWriter,
        session.humanHoldSince,
        session.status,
        session.paneId,
        session.launchMode,
        session.taskId ?? null,
        session.workProjectId ?? null,
        session.nameWord ?? null,
        session.roleLine ?? null,
        session.createdAt,
        session.updatedAt,
      );
  }

  /** What an agent is for, in one line (AP-D080); null clears it. */
  setAgentRoleLine(agentSessionId: string, roleLine: string | null, updatedAt: string): void {
    this.#database
      .prepare("UPDATE agent_sessions SET role_line = ?, updated_at = ? WHERE id = ?")
      .run(roleLine, updatedAt, agentSessionId);
  }

  /** A word no agent that is not cleaned up has (AP-D070), for a new agent with this id. */
  freeNameWord(agentSessionId: string): string {
    return pickAgentNameWord(agentSessionId, this.#liveNameWords());
  }

  /** Words of agents not cleaned up and of the person's own conversations (AP-D070, AP-D080). */
  #liveNameWords(): Set<string> {
    return new Set(
      this.#database
        .prepare(
          `SELECT name_word FROM agent_sessions
           WHERE retired_at IS NULL AND name_word IS NOT NULL
           UNION SELECT name_word FROM agent_pane_conversations`,
        )
        .pluck()
        .all() as string[],
    );
  }

  /** The agent that is not cleaned up and has this word (AP-D070). */
  findLiveAgentSessionByNameWord(word: string): AgentSession | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_sessions WHERE name_word = ? AND retired_at IS NULL")
      .get(word) as AgentSessionRow | undefined;
    return row === undefined ? null : agentSessionFromRow(row);
  }

  /** Live agents started for any of the tasks (AP-D049): members of those tasks' jobs. */
  listAgentSessionsForTasks(taskIds: readonly string[]): AgentSession[] {
    if (taskIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_sessions WHERE task_id IN (${taskIds.map(() => "?").join(", ")})
           ORDER BY created_at`,
        )
        .all(...taskIds) as AgentSessionRow[]
    ).map(agentSessionFromRow);
  }

  getAgentSession(id: string): AgentSession | null {
    const row = this.#database.prepare("SELECT * FROM agent_sessions WHERE id = ?").get(id) as
      AgentSessionRow | undefined;
    return row === undefined ? null : agentSessionFromRow(row);
  }

  /** Sessions of one project, or the global ones when projectId is null; never cleaned-up ones. */
  listAgentSessions(projectId: string | null): AgentSession[] {
    const rows = (
      projectId === null
        ? this.#database
            .prepare(
              `SELECT * FROM agent_sessions WHERE project_id IS NULL AND retired_at IS NULL
               ORDER BY created_at`,
            )
            .all()
        : this.#database
            .prepare(
              `SELECT * FROM agent_sessions WHERE project_id = ? AND retired_at IS NULL
               ORDER BY created_at`,
            )
            .all(projectId)
    ) as AgentSessionRow[];
    return rows.map(agentSessionFromRow);
  }

  /** Cleaned-up sessions (AP-D033), so records that name them still show who they were. */
  listRetiredAgentSessions(): AgentSession[] {
    return (
      this.#database
        .prepare("SELECT * FROM agent_sessions WHERE retired_at IS NOT NULL ORDER BY created_at")
        .all() as AgentSessionRow[]
    ).map(agentSessionFromRow);
  }

  retireAgentSession(id: string, at: string): void {
    this.#database
      .prepare("UPDATE agent_sessions SET retired_at = ?, updated_at = ? WHERE id = ?")
      .run(at, at, id);
  }

  /**
   * A job's reopening brings back the agents its completion cleaned up (AP-D036). Its word went back
   * to the list (AP-D070): when another agent has it now, this one gets a free word.
   */
  unretireAgentSession(id: string, at: string): void {
    const current = this.getAgentSession(id)?.nameWord ?? null;
    const taken = this.#liveNameWords();
    const word = current !== null && !taken.has(current) ? current : pickAgentNameWord(id, taken);
    this.#database
      .prepare(
        "UPDATE agent_sessions SET retired_at = NULL, name_word = ?, updated_at = ? WHERE id = ?",
      )
      .run(word, at, id);
  }

  retireSharedProcess(id: string, at: string): void {
    this.#database
      .prepare("UPDATE agent_shared_processes SET retired_at = ?, updated_at = ? WHERE id = ?")
      .run(at, at, id);
  }

  listAgentProjectIds(): string[] {
    return this.#database
      .prepare(
        `SELECT project_id FROM agent_sessions WHERE project_id IS NOT NULL
         UNION SELECT project_id FROM agent_tasks
         UNION SELECT project_id FROM agent_handoffs WHERE project_id IS NOT NULL
         ORDER BY project_id`,
      )
      .pluck()
      .all() as string[];
  }

  listLiveAgentSessions(): AgentSession[] {
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_sessions WHERE status IN ('starting', 'active', 'idle')
           ORDER BY created_at`,
        )
        .all() as AgentSessionRow[]
    ).map(agentSessionFromRow);
  }

  /** Agent session whose dash-less id starts with `prefix` (native session names, AP-D015). */
  findAgentSessionsByIdPrefix(prefix: string): AgentSession[] {
    const rows = this.#database
      .prepare("SELECT * FROM agent_sessions WHERE replace(id, '-', '') LIKE ? || '%'")
      .all(prefix) as AgentSessionRow[];
    return rows.map(agentSessionFromRow);
  }

  bindAgentPane(agentSessionId: string, paneId: string, updatedAt: string): void {
    this.#database
      .prepare("UPDATE agent_sessions SET pane_id = ?, updated_at = ? WHERE id = ?")
      .run(paneId, updatedAt, agentSessionId);
  }

  findAgentSessionByPane(paneId: string): AgentSession | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_sessions WHERE pane_id = ?")
      .get(paneId) as AgentSessionRow | undefined;
    return row === undefined ? null : agentSessionFromRow(row);
  }

  updateAgentSession(session: AgentSession): void {
    this.#database
      .prepare(
        `UPDATE agent_sessions SET runtime_session_ref = ?, observation = ?,
           conversation_writer = ?, human_hold_since = ?, status = ?, launch_mode = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        session.runtimeSessionRef,
        session.observation,
        session.conversationWriter,
        session.humanHoldSince,
        session.status,
        session.launchMode,
        session.updatedAt,
        session.id,
      );
  }

  // Shared processes -----------------------------------------------------------------------------

  insertSharedProcess(process: SharedProcess): void {
    this.#database
      .prepare(
        `INSERT INTO agent_shared_processes (
           id, project_id, task_id, run_id, agent_session_id, purpose, command, ports_json, keep,
           pane_id, human_hold_since, status, exit_code, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        process.id,
        process.projectId,
        process.taskId,
        process.runId,
        process.agentSessionId,
        process.purpose,
        process.command,
        JSON.stringify(process.ports),
        process.keep,
        process.paneId,
        process.humanHoldSince,
        process.status,
        process.exitCode,
        process.createdAt,
        process.updatedAt,
      );
  }

  getSharedProcess(id: string): SharedProcess | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_shared_processes WHERE id = ?")
      .get(id) as SharedProcessRow | undefined;
    return row === undefined ? null : sharedProcessFromRow(row);
  }

  findSharedProcessByPane(paneId: string): SharedProcess | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_shared_processes WHERE pane_id = ?")
      .get(paneId) as SharedProcessRow | undefined;
    return row === undefined ? null : sharedProcessFromRow(row);
  }

  listSharedProcesses(filter: { projectId?: string; runId?: string }): SharedProcess[] {
    const rows = (
      filter.runId !== undefined
        ? this.#database
            .prepare("SELECT * FROM agent_shared_processes WHERE run_id = ? ORDER BY created_at")
            .all(filter.runId)
        : this.#database
            .prepare(
              `SELECT * FROM agent_shared_processes WHERE project_id = ? AND retired_at IS NULL
               ORDER BY created_at`,
            )
            .all(filter.projectId ?? "")
    ) as SharedProcessRow[];
    return rows.map(sharedProcessFromRow);
  }

  /** Agent sessions and shared processes a person holds now (AP-D005 auto-return). */
  listHumanHolds(): {
    kind: "agent" | "process";
    id: string;
    heldSince: string;
    paneId: string | null;
  }[] {
    return this.#database
      .prepare(
        `SELECT 'agent' AS kind, id, human_hold_since AS heldSince, pane_id AS paneId
           FROM agent_sessions WHERE human_hold_since IS NOT NULL
         UNION ALL
         SELECT 'process' AS kind, id, human_hold_since AS heldSince, pane_id AS paneId
           FROM agent_shared_processes WHERE human_hold_since IS NOT NULL`,
      )
      .all() as {
      kind: "agent" | "process";
      id: string;
      heldSince: string;
      paneId: string | null;
    }[];
  }

  /** Processes Naru still considers alive; checked against the Host after a restart. */
  listActiveSharedProcesses(): SharedProcess[] {
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_shared_processes WHERE status IN ('starting', 'running')
           ORDER BY created_at`,
        )
        .all() as SharedProcessRow[]
    ).map(sharedProcessFromRow);
  }

  updateSharedProcess(process: SharedProcess): void {
    this.#database
      .prepare(
        `UPDATE agent_shared_processes SET pane_id = ?, human_hold_since = ?, status = ?,
           exit_code = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        process.paneId,
        process.humanHoldSince,
        process.status,
        process.exitCode,
        process.updatedAt,
        process.id,
      );
  }

  insertSharedProcessInput(input: {
    readonly id: string;
    readonly processId: string;
    readonly agentSessionId: string;
    readonly verbatim: string;
    readonly createdAt: string;
  }): void {
    this.#database
      .prepare(
        `INSERT INTO agent_shared_process_inputs (id, process_id, agent_session_id, verbatim, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.processId, input.agentSessionId, input.verbatim, input.createdAt);
  }

  listSharedProcessInputs(
    processId: string,
  ): { verbatim: string; agentSessionId: string | null }[] {
    return (
      this.#database
        .prepare(
          `SELECT verbatim, agent_session_id FROM agent_shared_process_inputs
           WHERE process_id = ? ORDER BY created_at, rowid`,
        )
        .all(processId) as { verbatim: string; agent_session_id: string | null }[]
    ).map((row) => ({ verbatim: row.verbatim, agentSessionId: row.agent_session_id }));
  }

  // Handoffs, reviews, artifacts -----------------------------------------------------------------

  insertHandoff(handoff: Handoff): void {
    this.#database
      .prepare(
        `INSERT INTO agent_handoffs (
           id, project_id, kind, status, requested_by_kind, requested_by_agent_session_id,
           payload_json, resolution_json, job_goal_id, round, created_at, updated_at, resolved_at,
           draft_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        handoff.id,
        handoff.projectId,
        handoff.kind,
        handoff.status,
        handoff.requestedBy.kind,
        handoff.requestedBy.kind === "agent" ? handoff.requestedBy.agentSessionId : null,
        JSON.stringify(handoff.payload),
        handoff.resolution === null ? null : JSON.stringify(handoff.resolution),
        handoff.jobGoalId ?? null,
        handoff.round ?? 1,
        handoff.createdAt,
        handoff.updatedAt ?? null,
        handoff.resolvedAt,
        handoff.draftId ?? null,
      );
  }

  /** Its agent's new round of an open handoff (AP-D050); false when it is no longer open. */
  updateOpenHandoff(handoff: Handoff): boolean {
    return (
      this.#database
        .prepare(
          `UPDATE agent_handoffs SET payload_json = ?, round = ?, updated_at = ?, draft_id = ?
           WHERE id = ? AND status = 'open'`,
        )
        .run(
          JSON.stringify(handoff.payload),
          handoff.round ?? 1,
          handoff.updatedAt ?? null,
          handoff.draftId ?? null,
          handoff.id,
        ).changes === 1
    );
  }

  getHandoff(id: string): Handoff | null {
    const row = this.#database.prepare("SELECT * FROM agent_handoffs WHERE id = ?").get(id) as
      HandoffRow | undefined;
    return row === undefined ? null : handoffFromRow(row);
  }

  listOpenHandoffs(projectId: string | null): Handoff[] {
    const rows = (
      projectId === null
        ? this.#database
            .prepare("SELECT * FROM agent_handoffs WHERE status = 'open' ORDER BY created_at")
            .all()
        : this.#database
            .prepare(
              `SELECT * FROM agent_handoffs WHERE status = 'open' AND project_id = ?
               ORDER BY created_at`,
            )
            .all(projectId)
    ) as HandoffRow[];
    return rows.map(handoffFromRow);
  }

  /** The latest handoffs an agent asked that a person answered, oldest first (AP-D035). */
  listAnsweredHandoffs(agentSessionId: string, limit: number): Handoff[] {
    const rows = this.#database
      .prepare(
        `SELECT * FROM (
           SELECT * FROM agent_handoffs
           WHERE requested_by_agent_session_id = ? AND status = 'resolved'
           ORDER BY resolved_at DESC LIMIT ?
         ) ORDER BY resolved_at`,
      )
      .all(agentSessionId, limit) as HandoffRow[];
    return rows.map(handoffFromRow);
  }

  /** The person's latest intent contract approvals in a project, oldest first (AP-D035). */
  listContractApprovals(
    projectId: string,
    limit: number,
  ): { readonly contractId: string; readonly version: number; readonly at: string }[] {
    const rows = this.#database
      .prepare(
        `SELECT * FROM (
           SELECT seq, subject_id, data_json, created_at FROM agent_events
           WHERE type = 'intent_contract.approved' AND project_id = ?
           ORDER BY seq DESC LIMIT ?
         ) ORDER BY seq`,
      )
      .all(projectId, limit) as {
      subject_id: string;
      data_json: string;
      created_at: string;
    }[];
    return rows.map((row) => ({
      contractId: row.subject_id,
      version: Number((JSON.parse(row.data_json) as { version?: unknown }).version),
      at: row.created_at,
    }));
  }

  /** Resolves or cancels an open handoff exactly once. */
  closeHandoff(handoff: Handoff): boolean {
    return (
      this.#database
        .prepare(
          `UPDATE agent_handoffs SET status = ?, resolution_json = ?, resolved_at = ?
           WHERE id = ? AND status = 'open'`,
        )
        .run(
          handoff.status,
          handoff.resolution === null ? null : JSON.stringify(handoff.resolution),
          handoff.resolvedAt,
          handoff.id,
        ).changes === 1
    );
  }

  insertReview(review: Review): void {
    this.#database
      .prepare(
        `INSERT INTO agent_reviews (
           id, task_id, run_id, reviewer_agent_session_id, kind, verdict, findings, created_at,
           reviewed_commit, intent_version
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        review.id,
        review.taskId,
        review.runId,
        review.reviewerAgentSessionId,
        review.kind,
        review.verdict,
        review.findings,
        review.createdAt,
        review.reviewedCommit ?? null,
        review.intentVersion ?? null,
      );
  }

  listReviews(taskId: string): Review[] {
    const rows = this.#database
      .prepare("SELECT * FROM agent_reviews WHERE task_id = ? ORDER BY created_at, rowid")
      .all(taskId) as ReviewRow[];
    return rows.map(reviewFromRow);
  }

  insertArtifact(artifact: Artifact): void {
    this.#database
      .prepare(
        `INSERT INTO agent_artifacts (
           id, task_id, run_id, kind, reference, summary, exit_code, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        artifact.id,
        artifact.taskId,
        artifact.runId,
        artifact.kind,
        artifact.reference,
        artifact.summary,
        artifact.exitCode,
        artifact.createdAt,
      );
  }

  listArtifacts(taskId: string): Artifact[] {
    const rows = this.#database
      .prepare("SELECT * FROM agent_artifacts WHERE task_id = ? ORDER BY created_at, rowid")
      .all(taskId) as ArtifactRow[];
    return rows.map(artifactFromRow);
  }

  // Worktrees (AP-D016) --------------------------------------------------------------------------

  insertWorktree(worktree: AgentWorktree): void {
    this.#database
      .prepare(
        `INSERT INTO agent_worktrees (
           project_id, parent_project_id, task_id, branch, created_by_agent_session_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        worktree.projectId,
        worktree.parentProjectId,
        worktree.taskId,
        worktree.branch,
        worktree.createdByAgentSessionId,
        worktree.createdAt,
      );
  }

  getWorktree(projectId: string): AgentWorktree | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_worktrees WHERE project_id = ?")
      .get(projectId) as WorktreeRow | undefined;
    return row === undefined ? null : worktreeFromRow(row);
  }

  findTaskWorktree(taskId: string, branch: string): AgentWorktree | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_worktrees WHERE task_id = ? AND branch = ?")
      .get(taskId, branch) as WorktreeRow | undefined;
    return row === undefined ? null : worktreeFromRow(row);
  }

  // Native messages (AP-D015) -------------------------------------------------------------------

  insertNativeMessage(input: {
    readonly instructionId: string;
    readonly senderAgentSessionId: string;
    readonly recipientAgentSessionId: string;
    readonly bodyDigest: string;
    readonly senderPids: readonly number[];
    readonly createdAt: string;
  }): void {
    this.#database
      .prepare(
        `INSERT INTO agent_native_messages (
           instruction_id, sender_agent_session_id, recipient_agent_session_id, body_digest,
           sender_pids_json, status, created_at, delivered_at
         ) VALUES (?, ?, ?, ?, ?, 'authorized', ?, NULL)`,
      )
      .run(
        input.instructionId,
        input.senderAgentSessionId,
        input.recipientAgentSessionId,
        input.bodyDigest,
        JSON.stringify(input.senderPids),
        input.createdAt,
      );
  }

  /** Oldest authorized, undelivered message to `recipient` with this body digest. */
  findPendingNativeMessages(
    recipientAgentSessionId: string,
    bodyDigest: string,
  ): { instructionId: string; senderAgentSessionId: string; senderPids: number[] }[] {
    const rows = this.#database
      .prepare(
        `SELECT instruction_id, sender_agent_session_id, sender_pids_json
         FROM agent_native_messages
         WHERE recipient_agent_session_id = ? AND body_digest = ? AND status = 'authorized'
         ORDER BY created_at, rowid`,
      )
      .all(recipientAgentSessionId, bodyDigest) as {
      instruction_id: string;
      sender_agent_session_id: string;
      sender_pids_json: string;
    }[];
    return rows.map((row) => ({
      instructionId: row.instruction_id,
      senderAgentSessionId: row.sender_agent_session_id,
      senderPids: z.array(z.number().int()).parse(JSON.parse(row.sender_pids_json)),
    }));
  }

  markNativeMessageDelivered(instructionId: string, deliveredAt: string): boolean {
    return (
      this.#database
        .prepare(
          `UPDATE agent_native_messages SET status = 'delivered', delivered_at = ?
           WHERE instruction_id = ? AND status = 'authorized'`,
        )
        .run(deliveredAt, instructionId).changes === 1
    );
  }

  /** The latest active task assigned to an agent, used as provenance for its native messages. */
  findCurrentTaskForAgent(agentSessionId: string): AgentTask | null {
    const row = this.#database
      .prepare(
        `SELECT * FROM agent_tasks
         WHERE assignee_agent_session_id = ? AND status IN ('running', 'ready', 'review', 'blocked')
         ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, updated_at DESC
         LIMIT 1`,
      )
      .get(agentSessionId) as TaskRow | undefined;
    return row === undefined ? null : this.#taskFromRow(row);
  }

  // Agent capabilities --------------------------------------------------------------------------

  /** Only a digest is stored; the bearer token exists in the agent process environment alone. */
  insertCapability(digest: string, agentSessionId: string, createdAt: string): void {
    this.#database
      .prepare(
        `INSERT INTO agent_capabilities (digest, agent_session_id, created_at, revoked_at)
         VALUES (?, ?, ?, NULL)`,
      )
      .run(digest, agentSessionId, createdAt);
  }

  findCapabilitySession(digest: string): string | null {
    return (
      (this.#database
        .prepare(
          "SELECT agent_session_id FROM agent_capabilities WHERE digest = ? AND revoked_at IS NULL",
        )
        .pluck()
        .get(digest) as string | undefined) ?? null
    );
  }

  revokeCapabilities(agentSessionId: string, revokedAt: string): number {
    return this.#database
      .prepare(
        `UPDATE agent_capabilities SET revoked_at = ?
         WHERE agent_session_id = ? AND revoked_at IS NULL`,
      )
      .run(revokedAt, agentSessionId).changes;
  }

  // Runtime launches -----------------------------------------------------------------------------

  /** One live launch token per agent session; replacing it invalidates the previous runner. */
  replaceRuntimeLaunch(agentSessionId: string, tokenDigest: string, createdAt: string): void {
    this.#database
      .prepare(
        `INSERT INTO agent_runtime_launches (agent_session_id, token_digest, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(agent_session_id) DO UPDATE SET token_digest = excluded.token_digest,
           created_at = excluded.created_at`,
      )
      .run(agentSessionId, tokenDigest, createdAt);
  }

  findRuntimeLaunch(tokenDigest: string): string | null {
    return (
      (this.#database
        .prepare("SELECT agent_session_id FROM agent_runtime_launches WHERE token_digest = ?")
        .pluck()
        .get(tokenDigest) as string | undefined) ?? null
    );
  }

  deleteRuntimeLaunch(agentSessionId: string): void {
    this.#database
      .prepare("DELETE FROM agent_runtime_launches WHERE agent_session_id = ?")
      .run(agentSessionId);
  }

  // Events and idempotency -----------------------------------------------------------------------

  /** Events of one type recorded for the same cause (`correlationId`), oldest first. */
  /** The first activity after the nudge stays fixed even as the task keeps working. */
  firstTaskActivityAfter(taskId: string, afterSeq: number): string | null {
    return (
      (this.#database
        .prepare(
          `
      SELECT created_at FROM (
        SELECT seq,created_at FROM agent_events
         WHERE subject_id=? AND type='task.updated' AND seq>?
        UNION ALL
        SELECT seq,created_at FROM agent_events WHERE correlation_id=?
         AND type IN ('run.started','run.progress','run.finished','review.submitted','artifact.published') AND seq>?
      ) ORDER BY seq LIMIT 1
    `,
        )
        .pluck()
        .get(taskId, afterSeq, taskId, afterSeq) as string | undefined) ?? null
    );
  }

  latestRunProgress(taskId: string): string | null {
    return (
      (this.#database
        .prepare(
          "SELECT created_at FROM agent_events WHERE correlation_id=? AND type='run.progress' ORDER BY seq DESC LIMIT 1",
        )
        .pluck()
        .get(taskId) as string | undefined) ?? null
    );
  }

  listCorrelatedEvents(correlationId: string, type: AgentEvent["type"]): AgentEvent[] {
    return (
      this.#database
        .prepare("SELECT * FROM agent_events WHERE correlation_id = ? AND type = ? ORDER BY seq")
        .all(correlationId, type) as EventRow[]
    ).map(eventFromRow);
  }

  appendEvent(event: Omit<AgentEvent, "seq">): AgentEvent {
    const result = this.#database
      .prepare(
        `INSERT INTO agent_events (
           id, type, project_id, actor_kind, actor_agent_session_id, subject_id, correlation_id,
           data_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.type,
        event.projectId,
        event.actor.kind,
        event.actor.kind === "agent" ? event.actor.agentSessionId : null,
        event.subjectId,
        event.correlationId,
        JSON.stringify(event.data),
        event.createdAt,
      );
    return { ...event, seq: Number(result.lastInsertRowid) };
  }

  /** The newest events of one project only (no global ones), newest first. */
  latestProjectEvents(projectId: string, limit: number): AgentEvent[] {
    return (
      this.#database
        .prepare("SELECT * FROM agent_events WHERE project_id = ? ORDER BY seq DESC LIMIT ?")
        .all(projectId, limit) as EventRow[]
    ).map(eventFromRow);
  }

  /** Events of one type in some projects since a time, oldest first. */
  listProjectEventsSince(
    projectIds: readonly string[],
    type: AgentEventType,
    since: string,
  ): AgentEvent[] {
    if (projectIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_events
           WHERE type = ? AND created_at >= ?
             AND project_id IN (${projectIds.map(() => "?").join(", ")})
           ORDER BY seq`,
        )
        .all(type, since, ...projectIds) as EventRow[]
    ).map(eventFromRow);
  }

  /** The person's goals (global or project scope), newest first, still in force (AP-D034). */
  listHumanGoals(limit: number): Instruction[] {
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_instructions AS i
           WHERE i.author_kind = 'human' AND i.scope_kind IN ('global', 'project')
             AND i.forgotten_at IS NULL AND i.origin_user_instruction_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM agent_instructions AS later WHERE later.supersedes_id = i.id)
           ORDER BY COALESCE(
             (SELECT MAX(next.created_at) FROM agent_instructions AS next
              WHERE next.author_kind = 'human' AND next.origin_user_instruction_id = i.id),
             i.created_at
           ) DESC, i.rowid DESC LIMIT ?`,
        )
        .all(limit) as InstructionRow[]
    ).map(instructionFromRow);
  }

  /**
   * Tasks and agent delegations that serve the given goals, directly or through a delegation, the
   * person's later rounds of each goal (AP-D036, AP-D052) and their other words in its conversation
   * (AP-D069), whose work belongs to the same goal.
   */
  listGoalWork(goalIds: readonly string[]): {
    readonly tasks: { readonly goalId: string; readonly task: AgentTask }[];
    readonly delegations: { readonly goalId: string; readonly instruction: Instruction }[];
    readonly followUps: { readonly goalId: string; readonly instruction: Instruction }[];
    readonly replies: { readonly goalId: string; readonly instruction: Instruction }[];
  } {
    if (goalIds.length === 0) return { tasks: [], delegations: [], followUps: [], replies: [] };
    const marks = goalIds.map(() => "?").join(", ");
    const later = (
      this.#database
        .prepare(
          `SELECT * FROM agent_instructions
           WHERE author_kind = 'human' AND origin_user_instruction_id IN (${marks})
           ORDER BY created_at, rowid`,
        )
        .all(...goalIds) as InstructionRow[]
    ).map(instructionFromRow);
    // A reopening or a follow-up names the instruction that opened its round.
    const rounds = new Set(
      this.#database
        .prepare(
          `SELECT correlation_id FROM agent_events
           WHERE type IN ('job.reopened', 'job.follow_up') AND subject_id IN (${marks})
             AND correlation_id IS NOT NULL`,
        )
        .pluck()
        .all(...goalIds) as string[],
    );
    const followUps = later.filter((instruction) => rounds.has(instruction.id));
    const replies = later.filter((instruction) => !rounds.has(instruction.id));
    const goalOf = new Map<string, string>(goalIds.map((id) => [id, id]));
    for (const followUp of later) goalOf.set(followUp.id, followUp.originUserInstructionId!);
    const asked = [...goalOf.keys()];
    const delegations = (
      this.#database
        .prepare(
          `SELECT * FROM agent_instructions
           WHERE author_kind = 'agent'
             AND origin_user_instruction_id IN (${asked.map(() => "?").join(", ")})
           ORDER BY created_at, rowid`,
        )
        .all(...asked) as InstructionRow[]
    ).map(instructionFromRow);
    for (const delegation of delegations) {
      if (delegation.originUserInstructionId !== null) {
        goalOf.set(delegation.id, goalOf.get(delegation.originUserInstructionId)!);
      }
    }
    const origins = [...goalOf.keys()];
    const tasks = (
      this.#database
        .prepare(
          `SELECT * FROM agent_tasks WHERE origin_instruction_id IN (${origins.map(() => "?").join(", ")})
           ORDER BY created_at, rowid`,
        )
        .all(...origins) as TaskRow[]
    ).map((row) => this.#taskFromRow(row));
    return {
      tasks: tasks.map((task) => ({ goalId: goalOf.get(task.originInstructionId)!, task })),
      delegations: delegations.map((instruction) => ({
        goalId: goalOf.get(instruction.originUserInstructionId!)!,
        instruction,
      })),
      followUps: followUps.map((instruction) => ({
        goalId: instruction.originUserInstructionId!,
        instruction,
      })),
      replies: replies.map((instruction) => ({
        goalId: instruction.originUserInstructionId!,
        instruction,
      })),
    };
  }

  // Jobs (AP-D036) ------------------------------------------------------------------------------

  getJobState(goalId: string): JobState | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_jobs WHERE goal_instruction_id = ?")
      .get(goalId) as JobRow | undefined;
    return row === undefined ? null : jobStateFromRow(row);
  }

  listJobStates(goalIds: readonly string[]): JobState[] {
    if (goalIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_jobs
           WHERE goal_instruction_id IN (${goalIds.map(() => "?").join(", ")})`,
        )
        .all(...goalIds) as JobRow[]
    ).map(jobStateFromRow);
  }

  saveJobState(state: JobState): void {
    this.#database
      .prepare(
        `INSERT INTO agent_jobs (goal_instruction_id, round, completed_at, retired_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (goal_instruction_id) DO UPDATE SET round = excluded.round,
           completed_at = excluded.completed_at, retired_json = excluded.retired_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        state.goalId,
        state.round,
        state.completedAt,
        JSON.stringify(state.retiredAgentSessionIds),
        state.updatedAt,
      );
  }

  // Job result reports (AP-D052) --------------------------------------------------------------

  insertJobReport(report: JobReport): void {
    this.#database
      .prepare(
        `INSERT INTO agent_job_reports (
           id, goal_instruction_id, round, reported_by, report_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        report.id,
        report.goalId,
        report.round,
        report.reportedBy,
        JSON.stringify(report),
        report.createdAt,
      );
  }

  getJobReport(id: string): JobReport | null {
    const json = this.#database
      .prepare("SELECT report_json FROM agent_job_reports WHERE id = ?")
      .pluck()
      .get(id) as string | undefined;
    return json === undefined ? null : JobReportSchema.parse(JSON.parse(json));
  }

  /** A job's reports, oldest first. */
  listJobReports(goalId: string): JobReport[] {
    return (
      this.#database
        .prepare(
          `SELECT report_json FROM agent_job_reports WHERE goal_instruction_id = ?
           ORDER BY created_at, rowid`,
        )
        .pluck()
        .all(goalId) as string[]
    ).map((json) => JobReportSchema.parse(JSON.parse(json)));
  }

  /** The newest report of each job. */
  listLatestJobReports(goalIds: readonly string[]): JobReport[] {
    if (goalIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT report_json FROM agent_job_reports AS report
           WHERE goal_instruction_id IN (${goalIds.map(() => "?").join(", ")})
             AND NOT EXISTS (
               SELECT 1 FROM agent_job_reports AS later
               WHERE later.goal_instruction_id = report.goal_instruction_id
                 AND (later.created_at > report.created_at
                   OR (later.created_at = report.created_at AND later.rowid > report.rowid))
             )`,
        )
        .pluck()
        .all(...goalIds) as string[]
    ).map((json) => JobReportSchema.parse(JSON.parse(json)));
  }

  // Naru tools in the person's own Panes (AP-D075) ----------------------------------------------

  insertPaneCapability(digest: string, paneId: string, createdAt: string): void {
    this.#database
      .prepare("INSERT INTO agent_pane_capabilities (digest, pane_id, created_at) VALUES (?, ?, ?)")
      .run(digest, paneId, createdAt);
  }

  /** The Pane a credential is bound to, while neither it nor its Pane is gone. */
  findPaneByCapability(digest: string): string | null {
    const row = this.#database
      .prepare(
        `SELECT c.pane_id FROM agent_pane_capabilities AS c JOIN panes AS p ON p.id = c.pane_id
         WHERE c.digest = ? AND c.revoked_at IS NULL`,
      )
      .get(digest) as { pane_id: string } | undefined;
    return row?.pane_id ?? null;
  }

  /** A Pane's kind, for the runtime its handovers' orchestrator starts with. */
  getPaneKind(paneId: string): string | null {
    const row = this.#database.prepare("SELECT kind FROM panes WHERE id = ?").get(paneId) as
      { kind: string } | undefined;
    return row?.kind ?? null;
  }

  revokePaneCapabilities(paneId: string, at: string): void {
    this.#database
      .prepare(
        "UPDATE agent_pane_capabilities SET revoked_at = ? WHERE pane_id = ? AND revoked_at IS NULL",
      )
      .run(at, paneId);
  }

  insertHandover(handover: PaneHandover): void {
    this.#database
      .prepare(
        `INSERT INTO agent_pane_handovers (
           id, pane_id, kind, project_id, agent_session_id, text, status, instruction_id,
           created_at, decided_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        handover.id,
        handover.paneId,
        handover.kind,
        handover.projectId,
        handover.agentSessionId,
        handover.text,
        handover.status,
        handover.instructionId,
        handover.createdAt,
        handover.decidedAt,
      );
  }

  getHandover(id: string): PaneHandover | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_pane_handovers WHERE id = ?")
      .get(id) as HandoverRow | undefined;
    return row === undefined ? null : handoverFromRow(row);
  }

  /** Pending handovers of every Pane, or a Pane's latest ones, oldest first. */
  listHandovers(filter: { readonly pending: true } | { readonly paneId: string }): PaneHandover[] {
    const rows =
      "pending" in filter
        ? this.#database
            .prepare(
              "SELECT * FROM agent_pane_handovers WHERE status = 'pending' ORDER BY created_at",
            )
            .all()
        : this.#database
            .prepare(
              `SELECT * FROM (SELECT * FROM agent_pane_handovers WHERE pane_id = ?
               ORDER BY created_at DESC LIMIT 20) ORDER BY created_at`,
            )
            .all(filter.paneId);
    return (rows as HandoverRow[]).map(handoverFromRow);
  }

  decideHandover(
    id: string,
    decision: {
      readonly status: "sent" | "dropped";
      readonly text: string;
      readonly instructionId: string | null;
      readonly at: string;
    },
  ): void {
    this.#database
      .prepare(
        `UPDATE agent_pane_handovers SET status = ?, text = ?, instruction_id = ?, decided_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(decision.status, decision.text, decision.instructionId, decision.at, id);
  }

  // The person's own conversations (AP-D080) ------------------------------------------------------

  /**
   * Claude and Codex Panes no managed agent runs in that have run (running, or a conversation to
   * resume): the conversations the person opened. A project's Codex Pane never started is not one.
   */
  #personPaneIds(): string[] {
    return this.#database
      .prepare(
        `SELECT id FROM panes WHERE kind IN ('claude', 'codex')
         AND id NOT IN (SELECT pane_id FROM agent_sessions WHERE pane_id IS NOT NULL)
         AND (status = 'running' OR codex_session_id IS NOT NULL OR claude_session_id IS NOT NULL)
         ORDER BY created_at`,
      )
      .pluck()
      .all() as string[];
  }

  /**
   * Names every conversation the person opened that has none yet, each with a word no live agent
   * or other conversation has. Returns the ones that got a name.
   */
  nameNewPaneConversations(at: string): string[] {
    const named = this.#database
      .prepare(`SELECT pane_id FROM agent_pane_conversations`)
      .pluck()
      .all() as string[];
    const has = new Set(named);
    const added: string[] = [];
    for (const paneId of this.#personPaneIds()) {
      if (has.has(paneId)) continue;
      const word = pickAgentNameWord(paneId, this.#liveNameWords());
      this.#database
        .prepare(
          `INSERT INTO agent_pane_conversations (pane_id, name_word, role_line, created_at, updated_at)
           VALUES (?, ?, NULL, ?, ?)`,
        )
        .run(paneId, word, at, at);
      added.push(paneId);
    }
    return added;
  }

  /** The person's own conversations with their Pane's run and the messages waiting for them. */
  listPaneConversations(): PaneConversation[] {
    const rows = this.#database
      .prepare(
        `SELECT c.pane_id, p.project_id, p.kind, c.name_word, c.role_line, p.status,
                COALESCE(p.custom_title, p.title) AS title,
                p.activity_state, c.created_at, c.updated_at,
                (SELECT COUNT(*) FROM agent_pane_messages m
                 WHERE m.pane_id = c.pane_id AND m.status = 'pending') AS waiting
         FROM agent_pane_conversations c JOIN panes p ON p.id = c.pane_id
         WHERE p.kind IN ('claude', 'codex')
           AND p.id NOT IN (SELECT pane_id FROM agent_sessions WHERE pane_id IS NOT NULL)
         ORDER BY c.created_at`,
      )
      .all() as PaneConversationRow[];
    return rows.map(paneConversationFromRow);
  }

  getPaneConversation(paneId: string): PaneConversation | null {
    return (
      this.listPaneConversations().find((conversation) => conversation.paneId === paneId) ?? null
    );
  }

  findPaneConversationByNameWord(word: string): PaneConversation | null {
    return (
      this.listPaneConversations().find((conversation) => conversation.nameWord === word) ?? null
    );
  }

  setPaneRoleLine(paneId: string, roleLine: string | null, at: string): void {
    this.#database
      .prepare(
        "UPDATE agent_pane_conversations SET role_line = ?, updated_at = ? WHERE pane_id = ?",
      )
      .run(roleLine, at, paneId);
  }

  insertPaneMessage(message: PaneMessage): void {
    this.#database
      .prepare(
        `INSERT INTO agent_pane_messages (
           id, pane_id, from_name, from_agent_session_id, from_pane_id, text, status, created_at,
           decided_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.paneId,
        message.fromName,
        message.fromAgentSessionId,
        message.fromPaneId,
        message.text,
        message.status,
        message.createdAt,
        message.decidedAt,
      );
  }

  getPaneMessage(id: string): PaneMessage | null {
    const row = this.#database.prepare("SELECT * FROM agent_pane_messages WHERE id = ?").get(id) as
      PaneMessageRow | undefined;
    return row === undefined ? null : paneMessageFromRow(row);
  }

  /** Messages waiting over every Pane, oldest first. */
  listPendingPaneMessages(): PaneMessage[] {
    return (
      this.#database
        .prepare("SELECT * FROM agent_pane_messages WHERE status = 'pending' ORDER BY created_at")
        .all() as PaneMessageRow[]
    ).map(paneMessageFromRow);
  }

  decidePaneMessage(id: string, status: "put" | "dropped", at: string): boolean {
    return (
      this.#database
        .prepare(
          `UPDATE agent_pane_messages SET status = ?, decided_at = ?
           WHERE id = ? AND status = 'pending'`,
        )
        .run(status, at, id).changes === 1
    );
  }

  // Work place drafts (AP-D078) ---------------------------------------------------------------

  insertDraft(draft: WorkDraft & { readonly tree: string }): void {
    this.#database
      .prepare(
        `INSERT INTO agent_drafts (
           id, work_project_id, project_id, seq, ref, commit_sha, tree_sha, head_sha, picture,
           agent_session_id, starred_at, created_at, label
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        draft.id,
        draft.workProjectId,
        draft.projectId,
        draft.seq,
        draft.ref,
        draft.commit,
        draft.tree,
        draft.head,
        draft.picture,
        draft.agentSessionId,
        draft.starredAt,
        draft.createdAt,
        draft.label ?? null,
      );
  }

  /** The latest draft of a work place, if any. */
  latestDraft(workProjectId: string): WorkDraft | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_drafts WHERE work_project_id = ? ORDER BY seq DESC LIMIT 1")
      .get(workProjectId) as DraftRow | undefined;
    return row === undefined ? null : draftFromRow(row);
  }

  /** A work place's draft by its number. */
  findDraft(workProjectId: string, seq: number): WorkDraft | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_drafts WHERE work_project_id = ? AND seq = ?")
      .get(workProjectId, seq) as DraftRow | undefined;
    return row === undefined ? null : draftFromRow(row);
  }

  getDraft(id: string): WorkDraft | null {
    const row = this.#database.prepare("SELECT * FROM agent_drafts WHERE id = ?").get(id) as
      DraftRow | undefined;
    return row === undefined ? null : draftFromRow(row);
  }

  /** A work place's drafts, oldest first. */
  listDrafts(workProjectId: string): WorkDraft[] {
    return (
      this.#database
        .prepare("SELECT * FROM agent_drafts WHERE work_project_id = ? ORDER BY seq")
        .all(workProjectId) as DraftRow[]
    ).map(draftFromRow);
  }

  /** The latest draft's number and tree, to number the next and skip an unchanged one. */
  lastDraft(workProjectId: string): { readonly seq: number; readonly tree: string } | null {
    const row = this.#database
      .prepare(
        "SELECT seq, tree_sha FROM agent_drafts WHERE work_project_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(workProjectId) as { seq: number; tree_sha: string } | undefined;
    return row === undefined ? null : { seq: row.seq, tree: row.tree_sha };
  }

  setDraftStar(id: string, starredAt: string | null): void {
    this.#database
      .prepare("UPDATE agent_drafts SET starred_at = ? WHERE id = ?")
      .run(starredAt, id);
  }

  // Work place previews (AP-D073) -------------------------------------------------------------

  getPreview(workProjectId: string): WorkPreview | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_previews WHERE work_project_id = ?")
      .get(workProjectId) as PreviewRow | undefined;
    return row === undefined ? null : previewFromRow(row);
  }

  /** Previews of some projects (and their worktrees), or of all when none are named. */
  listPreviews(projectIds?: readonly string[]): WorkPreview[] {
    const rows =
      projectIds === undefined
        ? this.#database.prepare("SELECT * FROM agent_previews ORDER BY port").all()
        : projectIds.length === 0
          ? []
          : this.#database
              .prepare(
                `SELECT * FROM agent_previews
                 WHERE project_id IN (${projectIds.map(() => "?").join(", ")}) ORDER BY port`,
              )
              .all(...projectIds);
    return (rows as PreviewRow[]).map(previewFromRow);
  }

  savePreview(preview: WorkPreview): void {
    this.#database
      .prepare(
        `INSERT INTO agent_previews (
           work_project_id, project_id, port, command, path, process_id, commit_sha, started_at,
           stopped_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (work_project_id) DO UPDATE SET port = excluded.port,
           command = excluded.command, path = excluded.path, process_id = excluded.process_id,
           commit_sha = excluded.commit_sha, started_at = excluded.started_at,
           stopped_at = excluded.stopped_at, updated_at = excluded.updated_at`,
      )
      .run(
        preview.workProjectId,
        preview.projectId,
        preview.port,
        preview.command,
        preview.path,
        preview.processId,
        preview.commit,
        preview.startedAt,
        preview.stoppedAt,
        preview.updatedAt,
      );
  }

  // Job conversations (AP-D069) ---------------------------------------------------------------

  insertJobMessage(message: JobMessage): void {
    this.#database
      .prepare(
        `INSERT INTO agent_job_messages (
           id, goal_instruction_id, author_agent_session_id, text, created_at
         ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.goalId,
        message.authorAgentSessionId,
        message.text,
        message.createdAt,
      );
  }

  getJobMessage(id: string): JobMessage | null {
    const row = this.#database.prepare("SELECT * FROM agent_job_messages WHERE id = ?").get(id) as
      JobMessageRow | undefined;
    return row === undefined ? null : jobMessageFromRow(row);
  }

  /** A job's messages, oldest first. */
  listJobMessages(goalId: string): JobMessage[] {
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_job_messages WHERE goal_instruction_id = ?
           ORDER BY created_at, rowid`,
        )
        .all(goalId) as JobMessageRow[]
    ).map(jobMessageFromRow);
  }

  /** The first time each instruction reached a turn of the agent; later ones keep that time. */
  recordInstructionDeliveries(
    agentSessionId: string,
    instructionIds: readonly string[],
    at: string,
  ): void {
    const record = this.#database.prepare(
      `INSERT INTO agent_instruction_receipts (instruction_id, agent_session_id, delivered_at)
       VALUES (?, ?, ?)
       ON CONFLICT (instruction_id, agent_session_id)
       DO UPDATE SET delivered_at = COALESCE(delivered_at, excluded.delivered_at)`,
    );
    for (const id of instructionIds) record.run(id, agentSessionId, at);
  }

  /** The first time the agent's tool call returned each instruction. */
  recordInstructionReads(
    agentSessionId: string,
    instructionIds: readonly string[],
    at: string,
  ): void {
    const record = this.#database.prepare(
      `INSERT INTO agent_instruction_receipts (instruction_id, agent_session_id, read_at)
       VALUES (?, ?, ?)
       ON CONFLICT (instruction_id, agent_session_id)
       DO UPDATE SET read_at = COALESCE(read_at, excluded.read_at)`,
    );
    for (const id of instructionIds) record.run(id, agentSessionId, at);
  }

  listInstructionReceipts(instructionIds: readonly string[]): InstructionReceipt[] {
    if (instructionIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_instruction_receipts
           WHERE instruction_id IN (${instructionIds.map(() => "?").join(", ")})
           ORDER BY COALESCE(delivered_at, read_at), agent_session_id`,
        )
        .all(...instructionIds) as ReceiptRow[]
    ).map((row) => ({
      instructionId: row.instruction_id,
      agentSessionId: row.agent_session_id,
      deliveredAt: row.delivered_at,
      readAt: row.read_at,
    }));
  }

  /**
   * The first time the person's answer to each request reached a turn of its agent, or that agent
   * read it (AP-D074); later ones keep that time.
   */
  recordHandoffReceipt(
    agentSessionId: string,
    handoffIds: readonly string[],
    field: "delivered_at" | "read_at",
    at: string,
  ): void {
    const record = this.#database.prepare(
      `INSERT INTO agent_handoff_receipts (handoff_id, agent_session_id, ${field})
       VALUES (?, ?, ?)
       ON CONFLICT (handoff_id, agent_session_id)
       DO UPDATE SET ${field} = COALESCE(${field}, excluded.${field})`,
    );
    for (const id of handoffIds) record.run(id, agentSessionId, at);
  }

  listHandoffReceipts(handoffIds: readonly string[]): HandoffReceipt[] {
    if (handoffIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_handoff_receipts
           WHERE handoff_id IN (${handoffIds.map(() => "?").join(", ")})
           ORDER BY COALESCE(delivered_at, read_at), agent_session_id`,
        )
        .all(...handoffIds) as {
        handoff_id: string;
        agent_session_id: string;
        delivered_at: string | null;
        read_at: string | null;
      }[]
    ).map((row) => ({
      handoffId: row.handoff_id,
      agentSessionId: row.agent_session_id,
      deliveredAt: row.delivered_at,
      readAt: row.read_at,
    }));
  }

  /** Every handoff of a job, oldest first (AP-D052 shows its questions and checks). */
  listJobHandoffs(goalId: string): Handoff[] {
    return (
      this.#database
        .prepare("SELECT * FROM agent_handoffs WHERE job_goal_id = ? ORDER BY created_at")
        .all(goalId) as HandoffRow[]
    ).map(handoffFromRow);
  }

  /** Agents the completion of any job cleaned up, so another job's reopening may bring them back. */
  listJobRetiredAgentIds(): string[] {
    const rows = this.#database
      .prepare("SELECT retired_json FROM agent_jobs")
      .pluck()
      .all() as string[];
    return [...new Set(rows.flatMap((row) => JSON.parse(row) as string[]))];
  }

  /** Projects that are worktrees Naru made (AP-D049 hides them from the project list). */
  listWorktreeProjectIds(): string[] {
    return this.#database
      .prepare("SELECT project_id FROM agent_worktrees ORDER BY project_id")
      .pluck()
      .all() as string[];
  }

  /** Newest checkout of each task comes first on the project map. */
  listWorktrees(): AgentWorktree[] {
    return (
      this.#database
        .prepare(
          "SELECT * FROM agent_worktrees WHERE task_id IS NOT NULL ORDER BY created_at DESC, rowid DESC",
        )
        .all() as WorktreeRow[]
    ).map(worktreeFromRow);
  }

  /** Worktrees Naru made for these tasks (AP-D016). */
  listTaskWorktrees(taskIds: readonly string[]): AgentWorktree[] {
    if (taskIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_worktrees WHERE task_id IN (${taskIds.map(() => "?").join(", ")})
           ORDER BY created_at, rowid`,
        )
        .all(...taskIds) as WorktreeRow[]
    ).map(worktreeFromRow);
  }

  /**
   * Agent Platform rows that live in a project and would go with its Naru connection, and live
   * agents that work in it (AP-D049).
   */
  countProjectAgentRecords(projectId: string): number {
    return this.#database
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM agent_sessions WHERE project_id = ?) +
           (SELECT COUNT(*) FROM agent_shared_processes WHERE project_id = ?) +
           (SELECT COUNT(*) FROM agent_instructions WHERE project_id = ?) +
           (SELECT COUNT(*) FROM agent_tasks WHERE project_id = ?) +
           (SELECT COUNT(*) FROM agent_events WHERE project_id = ?) +
           (SELECT COUNT(*) FROM agent_worktrees WHERE parent_project_id = ?) +
           (SELECT COUNT(*) FROM agent_sessions WHERE work_project_id = ? AND retired_at IS NULL)`,
      )
      .pluck()
      .get(projectId, projectId, projectId, projectId, projectId, projectId, projectId) as number;
  }

  /** Projects with open tasks, for the stall check (AP-D034). */
  listProjectsWithOpenTasks(): string[] {
    return this.#database
      .prepare(
        `SELECT DISTINCT project_id FROM agent_tasks
         WHERE status IN ('pending', 'ready', 'running', 'blocked', 'review') ORDER BY project_id`,
      )
      .pluck()
      .all() as string[];
  }

  /**
   * Projects where a word the person gave to the project since `since`, in a job that is not
   * completed, has not been read by a project orchestrator (AP-D069).
   */
  listProjectsWithUnreadHumanWords(since: string): string[] {
    return this.#database
      .prepare(
        `SELECT DISTINCT i.project_id FROM agent_instructions AS i
         WHERE i.author_kind = 'human' AND i.scope_kind = 'project' AND i.forgotten_at IS NULL
           AND i.created_at >= ?
           -- A room's goal is its workers' to read, not an orchestrator's (AP-D088).
           AND i.id NOT IN (SELECT goal_instruction_id FROM agent_rooms)
           AND NOT EXISTS (
             SELECT 1 FROM agent_instruction_receipts AS receipt
             JOIN agent_sessions AS reader ON reader.id = receipt.agent_session_id
             WHERE receipt.instruction_id = i.id AND receipt.read_at IS NOT NULL
               AND reader.role = 'project-orchestrator'
           )
           AND NOT EXISTS (
             SELECT 1 FROM agent_jobs AS job
             WHERE job.goal_instruction_id = COALESCE(i.origin_user_instruction_id, i.id)
               AND job.completed_at IS NOT NULL
           )
         ORDER BY i.project_id`,
      )
      .pluck()
      .all(since) as string[];
  }

  /** Events after `afterSeq`; a project filter still includes global (null project) events. */
  readEvents(options: {
    readonly afterSeq: number;
    readonly projectId?: string;
    readonly limit: number;
    /** The newest `limit` matches instead of the oldest; the result stays ascending. */
    readonly latest?: boolean;
  }): AgentEvent[] {
    const order = options.latest === true ? "DESC" : "ASC";
    const rows = (
      options.projectId === undefined
        ? this.#database
            .prepare(`SELECT * FROM agent_events WHERE seq > ? ORDER BY seq ${order} LIMIT ?`)
            .all(options.afterSeq, options.limit)
        : this.#database
            .prepare(
              `SELECT * FROM agent_events
               WHERE seq > ? AND (project_id = ? OR project_id IS NULL)
               ORDER BY seq ${order} LIMIT ?`,
            )
            .all(options.afterSeq, options.projectId, options.limit)
    ) as EventRow[];
    if (options.latest === true) rows.reverse();
    return rows.map(eventFromRow);
  }

  getCursor(consumerId: string): number {
    return (
      (this.#database
        .prepare("SELECT last_seq FROM agent_event_cursors WHERE consumer_id = ?")
        .pluck()
        .get(consumerId) as number | undefined) ?? 0
    );
  }

  /** Cursors only move forward so a late acknowledgement cannot replay delivered events. */
  advanceCursor(consumerId: string, seq: number): void {
    this.#database
      .prepare(
        `INSERT INTO agent_event_cursors (consumer_id, last_seq) VALUES (?, ?)
         ON CONFLICT(consumer_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)`,
      )
      .run(consumerId, seq);
  }

  findCommand(
    actorKey: string,
    idempotencyKey: string,
  ): { fingerprint: string; resultType: string; resultId: string } | null {
    const row = this.#database
      .prepare(
        `SELECT fingerprint, result_type, result_id FROM agent_commands
         WHERE actor_key = ? AND idempotency_key = ?`,
      )
      .get(actorKey, idempotencyKey) as
      { fingerprint: string; result_type: string; result_id: string } | undefined;
    return row === undefined
      ? null
      : { fingerprint: row.fingerprint, resultType: row.result_type, resultId: row.result_id };
  }

  recordCommand(input: {
    readonly actorKey: string;
    readonly idempotencyKey: string;
    readonly fingerprint: string;
    readonly resultType: string;
    readonly resultId: string;
    readonly createdAt: string;
  }): void {
    this.#database
      .prepare(
        `INSERT INTO agent_commands (
           actor_key, idempotency_key, fingerprint, result_type, result_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.actorKey,
        input.idempotencyKey,
        input.fingerprint,
        input.resultType,
        input.resultId,
        input.createdAt,
      );
  }
}

const StringListSchema = z.array(z.string());

/**
 * Whether the instruction in `column` belongs to a job the person completed (AP-D036, AP-D044). A
 * job is its goal; the goal's next rounds cite it, and delegations and tasks cite the goal or a
 * round, so the goal is the instruction itself, its origin, or its origin's origin.
 */
function inCompletedJob(column: string): string {
  return `EXISTS (
    SELECT 1 FROM agent_jobs AS job
    WHERE job.completed_at IS NOT NULL AND job.goal_instruction_id IN (
      ${column},
      (SELECT origin.origin_user_instruction_id FROM agent_instructions AS origin
       WHERE origin.id = ${column}),
      (SELECT root.origin_user_instruction_id FROM agent_instructions AS origin
       JOIN agent_instructions AS root ON root.id = origin.origin_user_instruction_id
       WHERE origin.id = ${column})
    )
  )`;
}

function nextVersion(database: Database.Database, table: string, projectId: string): number {
  const current = database
    .prepare(`SELECT COALESCE(MAX(version), 0) FROM ${table} WHERE project_id = ?`)
    .pluck()
    .get(projectId) as number;
  return current + 1;
}

function scopeColumns(scope: InstructionScope): {
  kind: InstructionScope["kind"];
  projectId: string | null;
  taskId: string | null;
  agentSessionId: string | null;
} {
  switch (scope.kind) {
    case "global":
      return { kind: "global", projectId: null, taskId: null, agentSessionId: null };
    case "project":
      return { kind: "project", projectId: scope.projectId, taskId: null, agentSessionId: null };
    case "task":
      return {
        kind: "task",
        projectId: scope.projectId,
        taskId: scope.taskId,
        agentSessionId: null,
      };
    case "agent":
      return {
        kind: "agent",
        projectId: scope.projectId,
        taskId: null,
        agentSessionId: scope.agentSessionId,
      };
  }
}

function actorFromColumns(kind: Actor["kind"], agentSessionId: string | null): Actor {
  if (kind === "agent") {
    if (agentSessionId === null) throw new Error("Agent actor row lost its session reference.");
    return { kind, agentSessionId };
  }
  return { kind };
}

interface InstructionRow {
  id: string;
  scope_kind: InstructionScope["kind"];
  project_id: string | null;
  task_id: string | null;
  agent_session_id: string | null;
  author_kind: Actor["kind"];
  author_agent_session_id: string | null;
  channel: Instruction["channel"];
  origin_user_instruction_id: string | null;
  supersedes_id: string | null;
  verbatim: string | null;
  forgotten_at: string | null;
  created_at: string;
}

function instructionFromRow(row: InstructionRow): Instruction {
  let scope: InstructionScope;
  switch (row.scope_kind) {
    case "global":
      scope = { kind: "global" };
      break;
    case "project":
      scope = { kind: "project", projectId: row.project_id! };
      break;
    case "task":
      scope = { kind: "task", projectId: row.project_id!, taskId: row.task_id! };
      break;
    case "agent":
      scope = { kind: "agent", projectId: row.project_id, agentSessionId: row.agent_session_id! };
      break;
  }
  return {
    id: row.id,
    scope,
    // A forgotten agent author keeps the "agent" kind only while its session row exists.
    author:
      row.author_kind === "agent" && row.author_agent_session_id === null
        ? { kind: "system" }
        : actorFromColumns(row.author_kind, row.author_agent_session_id),
    channel: row.channel,
    originUserInstructionId: row.origin_user_instruction_id,
    supersedesId: row.supersedes_id,
    verbatim: row.verbatim,
    forgottenAt: row.forgotten_at,
    createdAt: row.created_at,
  };
}

interface IntentContractRow {
  id: string;
  project_id: string;
  version: number;
  status: IntentContract["status"];
  body_json: string;
  source_instruction_id: string;
  approved_by_handoff_id: string | null;
  created_at: string;
}

function intentContractFromRow(row: IntentContractRow): IntentContract {
  return {
    id: row.id,
    projectId: row.project_id,
    version: row.version,
    status: row.status,
    body: IntentContractBodySchema.parse(JSON.parse(row.body_json)),
    sourceInstructionId: row.source_instruction_id,
    approvedByHandoffId: row.approved_by_handoff_id,
    createdAt: row.created_at,
  };
}

interface PlanRow {
  id: string;
  project_id: string;
  version: number;
  status: Plan["status"];
  owner_agent_session_id: string | null;
  summary: string;
  intent_contract_id: string | null;
  created_at: string;
}

function planFromRow(row: PlanRow): Plan {
  return {
    id: row.id,
    projectId: row.project_id,
    version: row.version,
    status: row.status,
    ownerAgentSessionId: row.owner_agent_session_id,
    summary: row.summary,
    intentContractId: row.intent_contract_id,
    createdAt: row.created_at,
  };
}

interface TaskRow {
  id: string;
  project_id: string;
  plan_id: string | null;
  title: string;
  purpose: string;
  completion_criteria_json: string;
  status: AgentTask["status"];
  priority: number;
  assignee_agent_session_id: string | null;
  origin_instruction_id: string;
  intent_contract_id: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  task_id: string;
  agent_session_id: string | null;
  runtime: Run["runtime"];
  model: string | null;
  status: Run["status"];
  attempt: number;
  error_class: string | null;
  summary: string | null;
  started_at: string;
  finished_at: string | null;
}

function runFromRow(row: RunRow): Run {
  return {
    id: row.id,
    taskId: row.task_id,
    agentSessionId: row.agent_session_id,
    runtime: row.runtime,
    model: row.model,
    status: row.status,
    attempt: row.attempt,
    errorClass: row.error_class,
    summary: row.summary,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

interface AgentSessionRow {
  id: string;
  project_id: string | null;
  role: AgentSession["role"];
  runtime: AgentSession["runtime"];
  runtime_session_ref: string | null;
  parent_agent_session_id: string | null;
  native: number;
  observation: AgentSession["observation"];
  conversation_writer: AgentSession["conversationWriter"];
  human_hold_since: string | null;
  status: AgentSession["status"];
  pane_id: string | null;
  launch_mode: AgentSession["launchMode"];
  retired_at: string | null;
  task_id: string | null;
  work_project_id: string | null;
  name_word: string | null;
  role_line?: string | null;
  created_at: string;
  updated_at: string;
}

function agentSessionFromRow(row: AgentSessionRow): AgentSession {
  return {
    id: row.id,
    projectId: row.project_id,
    role: row.role,
    runtime: row.runtime,
    runtimeSessionRef: row.runtime_session_ref,
    parentAgentSessionId: row.parent_agent_session_id,
    native: row.native === 1,
    observation: row.observation,
    conversationWriter: row.conversation_writer,
    humanHoldSince: row.human_hold_since,
    status: row.status,
    paneId: row.pane_id,
    launchMode: row.launch_mode,
    retiredAt: row.retired_at,
    taskId: row.task_id,
    workProjectId: row.work_project_id,
    nameWord: row.name_word,
    ...(row.role_line === null || row.role_line === undefined ? {} : { roleLine: row.role_line }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface PaneConversationRow {
  pane_id: string;
  project_id: string;
  kind: "claude" | "codex";
  name_word: string;
  title: string;
  role_line: string | null;
  status: PaneConversation["status"];
  activity_state: PaneConversation["activity"];
  waiting: number;
  created_at: string;
  updated_at: string;
}

function paneConversationFromRow(row: PaneConversationRow): PaneConversation {
  return {
    paneId: row.pane_id,
    projectId: row.project_id,
    kind: row.kind,
    nameWord: row.name_word,
    title: row.title,
    roleLine: row.role_line,
    status: row.status,
    activity: row.activity_state,
    waitingMessages: row.waiting,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface PaneMessageRow {
  id: string;
  pane_id: string;
  from_name: string;
  from_agent_session_id: string | null;
  from_pane_id: string | null;
  text: string;
  status: PaneMessage["status"];
  created_at: string;
  decided_at: string | null;
}

function paneMessageFromRow(row: PaneMessageRow): PaneMessage {
  return {
    id: row.id,
    paneId: row.pane_id,
    fromName: row.from_name,
    fromAgentSessionId: row.from_agent_session_id,
    fromPaneId: row.from_pane_id,
    text: row.text,
    status: row.status,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}

interface HandoverRow {
  id: string;
  pane_id: string;
  kind: "ask" | "say";
  project_id: string | null;
  agent_session_id: string | null;
  text: string;
  status: "pending" | "sent" | "dropped";
  instruction_id: string | null;
  created_at: string;
  decided_at: string | null;
}

function handoverFromRow(row: HandoverRow): PaneHandover {
  return {
    id: row.id,
    paneId: row.pane_id,
    kind: row.kind,
    projectId: row.project_id,
    agentSessionId: row.agent_session_id,
    text: row.text,
    status: row.status,
    instructionId: row.instruction_id,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}

interface DraftRow {
  id: string;
  work_project_id: string;
  project_id: string;
  seq: number;
  ref: string;
  commit_sha: string;
  head_sha: string | null;
  picture: "taken" | "none";
  agent_session_id: string | null;
  starred_at: string | null;
  created_at: string;
  label: string | null;
}

function draftFromRow(row: DraftRow): WorkDraft {
  return {
    id: row.id,
    workProjectId: row.work_project_id,
    projectId: row.project_id,
    seq: row.seq,
    ref: row.ref,
    commit: row.commit_sha,
    head: row.head_sha,
    picture: row.picture,
    agentSessionId: row.agent_session_id,
    label: row.label,
    starredAt: row.starred_at,
    createdAt: row.created_at,
  };
}

interface PreviewRow {
  work_project_id: string;
  project_id: string;
  port: number;
  command: string;
  path: string;
  process_id: string | null;
  commit_sha: string | null;
  started_at: string | null;
  stopped_at: string | null;
  updated_at: string;
}

function previewFromRow(row: PreviewRow): WorkPreview {
  return {
    workProjectId: row.work_project_id,
    projectId: row.project_id,
    port: row.port,
    command: row.command,
    path: row.path,
    processId: row.process_id,
    commit: row.commit_sha,
    startedAt: row.started_at,
    stoppedAt: row.stopped_at,
    updatedAt: row.updated_at,
  };
}

interface JobMessageRow {
  id: string;
  goal_instruction_id: string;
  author_agent_session_id: string;
  text: string;
  created_at: string;
}

function jobMessageFromRow(row: JobMessageRow): JobMessage {
  return {
    id: row.id,
    goalId: row.goal_instruction_id,
    authorAgentSessionId: row.author_agent_session_id,
    text: row.text,
    createdAt: row.created_at,
  };
}

interface ReceiptRow {
  instruction_id: string;
  agent_session_id: string;
  delivered_at: string | null;
  read_at: string | null;
}

interface SharedProcessRow {
  id: string;
  project_id: string;
  task_id: string | null;
  run_id: string | null;
  agent_session_id: string | null;
  purpose: string;
  command: string;
  ports_json: string;
  keep: SharedProcess["keep"];
  pane_id: string | null;
  human_hold_since: string | null;
  status: SharedProcess["status"];
  exit_code: number | null;
  retired_at: string | null;
  created_at: string;
  updated_at: string;
}

function sharedProcessFromRow(row: SharedProcessRow): SharedProcess {
  return {
    id: row.id,
    projectId: row.project_id,
    taskId: row.task_id,
    runId: row.run_id,
    agentSessionId: row.agent_session_id,
    purpose: row.purpose,
    command: row.command,
    ports: z.array(z.number().int()).parse(JSON.parse(row.ports_json)),
    keep: row.keep,
    paneId: row.pane_id,
    humanHoldSince: row.human_hold_since,
    status: row.status,
    exitCode: row.exit_code,
    retiredAt: row.retired_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface HandoffRow {
  id: string;
  project_id: string | null;
  kind: Handoff["kind"];
  status: Handoff["status"];
  requested_by_kind: Actor["kind"];
  requested_by_agent_session_id: string | null;
  payload_json: string;
  resolution_json: string | null;
  job_goal_id: string | null;
  round: number;
  draft_id: string | null;
  created_at: string;
  updated_at: string | null;
  resolved_at: string | null;
}

function handoffFromRow(row: HandoffRow): Handoff {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    status: row.status,
    requestedBy:
      row.requested_by_kind === "agent" && row.requested_by_agent_session_id === null
        ? { kind: "system" }
        : actorFromColumns(row.requested_by_kind, row.requested_by_agent_session_id),
    payload: HandoffPayloadSchema.parse(JSON.parse(row.payload_json)),
    resolution:
      row.resolution_json === null
        ? null
        : HandoffResolutionSchema.parse(JSON.parse(row.resolution_json)),
    jobGoalId: row.job_goal_id,
    round: row.round,
    draftId: row.draft_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
  };
}

interface ReviewRow {
  id: string;
  task_id: string;
  run_id: string | null;
  reviewer_agent_session_id: string | null;
  kind: Review["kind"];
  verdict: Review["verdict"];
  findings: string;
  reviewed_commit: string | null;
  intent_version: string | null;
  created_at: string;
}

function reviewFromRow(row: ReviewRow): Review {
  return {
    id: row.id,
    taskId: row.task_id,
    runId: row.run_id,
    reviewerAgentSessionId: row.reviewer_agent_session_id,
    kind: row.kind,
    verdict: row.verdict,
    findings: row.findings,
    ...(row.reviewed_commit == null ? {} : { reviewedCommit: row.reviewed_commit }),
    ...(row.intent_version == null ? {} : { intentVersion: row.intent_version }),
    createdAt: row.created_at,
  };
}

/** A job the person completed or reopened (AP-D036); a job without one is open. */
export interface JobState {
  readonly goalId: string;
  readonly round: number;
  readonly completedAt: string | null;
  /** The agents its last completion cleaned up. */
  readonly retiredAgentSessionIds: readonly string[];
  readonly updatedAt: string;
}

interface JobRow {
  goal_instruction_id: string;
  round: number;
  completed_at: string | null;
  retired_json: string;
  updated_at: string;
}

function jobStateFromRow(row: JobRow): JobState {
  return {
    goalId: row.goal_instruction_id,
    round: row.round,
    completedAt: row.completed_at,
    retiredAgentSessionIds: JSON.parse(row.retired_json) as string[],
    updatedAt: row.updated_at,
  };
}

interface WorktreeRow {
  project_id: string;
  parent_project_id: string;
  task_id: string | null;
  branch: string;
  created_by_agent_session_id: string | null;
  created_at: string;
}

function worktreeFromRow(row: WorktreeRow): AgentWorktree {
  return {
    projectId: row.project_id,
    parentProjectId: row.parent_project_id,
    taskId: row.task_id,
    branch: row.branch,
    createdByAgentSessionId: row.created_by_agent_session_id,
    createdAt: row.created_at,
  };
}

interface ArtifactRow {
  id: string;
  task_id: string;
  run_id: string | null;
  kind: Artifact["kind"];
  reference: string;
  summary: string | null;
  exit_code: number | null;
  created_at: string;
}

function artifactFromRow(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    taskId: row.task_id,
    runId: row.run_id,
    kind: row.kind,
    reference: row.reference,
    summary: row.summary,
    exitCode: row.exit_code,
    createdAt: row.created_at,
  };
}

interface EventRow {
  seq: number;
  id: string;
  type: AgentEventType;
  project_id: string | null;
  actor_kind: Actor["kind"];
  actor_agent_session_id: string | null;
  subject_id: string;
  correlation_id: string | null;
  data_json: string;
  created_at: string;
}

const EventDataSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

function eventFromRow(row: EventRow): AgentEvent {
  return {
    seq: row.seq,
    id: row.id,
    type: row.type,
    projectId: row.project_id,
    actor:
      row.actor_kind === "agent" && row.actor_agent_session_id === null
        ? { kind: "system" }
        : actorFromColumns(row.actor_kind, row.actor_agent_session_id),
    subjectId: row.subject_id,
    correlationId: row.correlation_id,
    data: EventDataSchema.parse(JSON.parse(row.data_json)),
    createdAt: row.created_at,
  };
}
