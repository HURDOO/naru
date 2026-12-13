import type { DatabaseMigration } from "../database.js";
import { pickAgentNameWord } from "./agent-names.js";

/** Bind a room merge to one worktree and target. Older approvals have no such authority. */
export const AGENT_BRANCH_MIGRATION: DatabaseMigration = {
  version: 42,
  migrate(database) {
    database.exec(`
      ALTER TABLE agent_merge_requests ADD COLUMN work_project_id TEXT;
      ALTER TABLE agent_merge_requests ADD COLUMN target_branch TEXT;
      ALTER TABLE agent_merge_requests ADD COLUMN target_commit TEXT;
      ALTER TABLE agent_merge_requests ADD COLUMN merge_commit TEXT;
      ALTER TABLE agent_merge_requests ADD COLUMN room_completed_at TEXT;
      CREATE INDEX agent_worktrees_task ON agent_worktrees(task_id,created_at);
    `);
  },
};

/** v41 belongs to the independent v4 app. v39/40 are the incompatible v3 experiment. */
export const AGENT_RETURN_MIGRATION: DatabaseMigration = {
  version: 41,
  migrate(database) {
    if (database.prepare("SELECT 1 FROM schema_migrations WHERE version IN (39,40)").get()) {
      throw new Error(
        "The v3 experiment needs its own database. Install v4 in a separate instance.",
      );
    }
    database.exec(`
      CREATE TABLE agent_project_guidance (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK(revision>0),
        text TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(project_id, revision)
      );
      ALTER TABLE agent_reviews ADD COLUMN reviewed_commit TEXT;
      ALTER TABLE agent_reviews ADD COLUMN intent_version TEXT;
      ALTER TABLE agent_merge_requests ADD COLUMN intent_version TEXT;
      CREATE TABLE agent_merge_paths (
        request_id TEXT NOT NULL REFERENCES agent_merge_requests(id) ON DELETE CASCADE,
        digest TEXT NOT NULL CHECK(length(digest)=64),
        PRIMARY KEY(request_id,digest)
      ) WITHOUT ROWID;
      CREATE INDEX agent_merge_paths_digest ON agent_merge_paths(digest);
      CREATE INDEX agent_handoffs_job_time ON agent_handoffs(job_goal_id,status,resolved_at);
      CREATE INDEX agent_events_subject ON agent_events(subject_id,type,seq);
      CREATE INDEX agent_events_correlated ON agent_events(correlation_id, type, seq);
      CREATE INDEX agent_reviews_task_time ON agent_reviews(task_id,created_at);
      CREATE INDEX agent_artifacts_task_time ON agent_artifacts(task_id,created_at);
    `);
  },
};

/**
 * v38 (AP-D095): when each agent took the person's words in. A busy agent takes them only with its
 * next turn (AP-D011), so the room shows them as waiting until then and places them where they
 * were taken. A row per recipient is written with the words (`delivered_at` empty) and filled when
 * a turn carrying them is accepted. New table only; earlier words have no rows and stay as shown.
 */
export const AGENT_TALK_RECEIPTS_MIGRATION: DatabaseMigration = {
  version: 38,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_talk_receipts (
        talk_id TEXT NOT NULL REFERENCES agent_talk(id) ON DELETE CASCADE,
        agent_session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        delivered_at TEXT,
        PRIMARY KEY (talk_id, agent_session_id)
      );
      CREATE INDEX agent_talk_receipts_agent ON agent_talk_receipts(agent_session_id, delivered_at);
    `);
  },
};

/**
 * v35 (AP-D087~D091): rooms. A job the person opened with a button (`agent_rooms`), who is in it
 * (`agent_room_members`), every word in rooms and project places verbatim with whom it is for
 * (`agent_talk`), the documents workers shared there and the merges they asked for. New tables
 * only; no existing value changes, and jobs opened before stay as they are.
 */
export const AGENT_ROOMS_MIGRATION: DatabaseMigration = {
  version: 35,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_rooms (
        goal_instruction_id TEXT PRIMARY KEY REFERENCES agent_instructions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL,
        title TEXT,
        stage TEXT CHECK (stage IN ('talk', 'doc', 'build')),
        worker_limit INTEGER NOT NULL CHECK (worker_limit > 0),
        limit_ask_json TEXT,
        stopped_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX agent_rooms_project ON agent_rooms(project_id, created_at);

      CREATE TABLE agent_room_members (
        goal_instruction_id TEXT NOT NULL
          REFERENCES agent_rooms(goal_instruction_id) ON DELETE CASCADE,
        agent_session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        called_by TEXT,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (goal_instruction_id, agent_session_id)
      );
      CREATE INDEX agent_room_members_agent ON agent_room_members(agent_session_id);

      CREATE TABLE agent_talk (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        goal_instruction_id TEXT REFERENCES agent_rooms(goal_instruction_id) ON DELETE CASCADE,
        author_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        to_json TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('say', 'watch', 'joined', 'note')),
        text TEXT NOT NULL,
        opens_from TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX agent_talk_room ON agent_talk(goal_instruction_id, created_at);
      CREATE INDEX agent_talk_project ON agent_talk(project_id, created_at);

      CREATE TABLE agent_room_documents (
        id TEXT PRIMARY KEY,
        goal_instruction_id TEXT NOT NULL
          REFERENCES agent_rooms(goal_instruction_id) ON DELETE CASCADE,
        work_project_id TEXT NOT NULL,
        path TEXT NOT NULL,
        title TEXT NOT NULL,
        by_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (goal_instruction_id, work_project_id, path)
      );

      CREATE TABLE agent_merge_requests (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        goal_instruction_id TEXT NOT NULL
          REFERENCES agent_rooms(goal_instruction_id) ON DELETE CASCADE,
        requested_by TEXT NOT NULL,
        head_commit TEXT NOT NULL,
        note TEXT NOT NULL,
        person TEXT CHECK (person IN ('approved', 'declined')),
        person_at TEXT,
        lead TEXT CHECK (lead IN ('ok', 'wait')),
        lead_by TEXT,
        lead_note TEXT,
        lead_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('open', 'merged', 'closed')),
        created_at TEXT NOT NULL,
        closed_at TEXT
      );
      CREATE INDEX agent_merge_requests_task ON agent_merge_requests(task_id, created_at);
    `);
  },
};

/**
 * v34 (AP-D080): the conversation map. A conversation the person opened in a Pane gets a name
 * word (unique with the agents' words), and what other conversations said to it waits over that
 * Pane; a managed agent's role line. New tables and a nullable column; no existing value changes.
 */
export const AGENT_CONVERSATION_MAP_MIGRATION: DatabaseMigration = {
  version: 34,
  migrate(database) {
    database.exec(`
      ALTER TABLE agent_sessions ADD COLUMN role_line TEXT;

      CREATE TABLE agent_pane_conversations (
        pane_id TEXT PRIMARY KEY REFERENCES panes(id) ON DELETE CASCADE,
        name_word TEXT NOT NULL UNIQUE,
        role_line TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE agent_pane_messages (
        id TEXT PRIMARY KEY,
        pane_id TEXT NOT NULL REFERENCES panes(id) ON DELETE CASCADE,
        from_name TEXT NOT NULL,
        from_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        from_pane_id TEXT REFERENCES panes(id) ON DELETE SET NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'put', 'dropped')),
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX agent_pane_messages_pending ON agent_pane_messages(pane_id, status);
    `);
  },
};

/**
 * v33 (AP-D079): the draft a request asks the person to check, and an agent's name for a draft.
 * Two nullable columns; no existing value changes.
 */
export const AGENT_DRAFT_VERSIONS_MIGRATION: DatabaseMigration = {
  version: 33,
  migrate(database) {
    database.exec(`
      ALTER TABLE agent_handoffs ADD COLUMN draft_id TEXT REFERENCES agent_drafts(id) ON DELETE SET NULL;
      ALTER TABLE agent_drafts ADD COLUMN label TEXT;
    `);
  },
};

/**
 * v32 (AP-D075): Naru tools in the person's own Panes. A credential bound to a Pane (only its
 * digest), and what the Pane's agent proposed to hand over until the person sends or drops it. New
 * tables; no row changes.
 */
export const AGENT_PANE_HANDOVERS_MIGRATION: DatabaseMigration = {
  version: 32,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_pane_capabilities (
        digest TEXT PRIMARY KEY,
        pane_id TEXT NOT NULL REFERENCES panes(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE INDEX agent_pane_capabilities_pane ON agent_pane_capabilities(pane_id);

      CREATE TABLE agent_pane_handovers (
        id TEXT PRIMARY KEY,
        pane_id TEXT NOT NULL REFERENCES panes(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('ask', 'say')),
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'dropped')),
        instruction_id TEXT REFERENCES agent_instructions(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX agent_pane_handovers_pending ON agent_pane_handovers(status, created_at);
    `);
  },
};

/**
 * v31 (AP-D078): each work place's drafts, at hidden git refs with a picture. A new table; no row
 * changes.
 */
export const AGENT_DRAFTS_MIGRATION: DatabaseMigration = {
  version: 31,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_drafts (
        id TEXT PRIMARY KEY,
        work_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        ref TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        tree_sha TEXT NOT NULL,
        head_sha TEXT,
        picture TEXT NOT NULL CHECK (picture IN ('taken', 'none')),
        agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        starred_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (work_project_id, seq)
      );
    `);
  },
};

/**
 * v30 (AP-D074): when the person's answer to a request reached the requesting agent and when it read
 * it. A new table; no row changes.
 */
export const AGENT_HANDOFF_RECEIPTS_MIGRATION: DatabaseMigration = {
  version: 30,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_handoff_receipts (
        handoff_id TEXT NOT NULL REFERENCES agent_handoffs(id) ON DELETE CASCADE,
        agent_session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        delivered_at TEXT,
        read_at TEXT,
        PRIMARY KEY (handoff_id, agent_session_id)
      );
    `);
  },
};

/**
 * v29 (AP-D073): each work place's preview on a port Naru fixed for it. A new table; no row changes.
 */
export const AGENT_PREVIEWS_MIGRATION: DatabaseMigration = {
  version: 29,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_previews (
        work_project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        port INTEGER NOT NULL UNIQUE,
        command TEXT NOT NULL,
        path TEXT NOT NULL,
        process_id TEXT REFERENCES agent_shared_processes(id) ON DELETE SET NULL,
        commit_sha TEXT,
        started_at TEXT,
        stopped_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX agent_previews_project ON agent_previews(project_id);
    `);
  },
};

/**
 * v28 (AP-D069, AP-D070): a job's conversation and agent names.
 * - `agent_sessions.name_word`: the word of the name `project-word`, unique among agents not cleaned
 *   up. Existing agents get one here, oldest first; cleaned-up ones keep theirs out of the count.
 * - `agent_job_messages`: what agents said to the person in a job's conversation.
 * - `agent_instruction_receipts`: when an instruction reached an agent's turn and when it read it.
 * New columns and tables; no existing value changes.
 */
export const AGENT_JOB_CONVERSATION_MIGRATION: DatabaseMigration = {
  version: 28,
  migrate(database) {
    database.exec("ALTER TABLE agent_sessions ADD COLUMN name_word TEXT;");
    const sessions = database
      .prepare("SELECT id, retired_at FROM agent_sessions ORDER BY created_at, id")
      .all() as { id: string; retired_at: string | null }[];
    const taken = new Set<string>();
    const name = database.prepare("UPDATE agent_sessions SET name_word = ? WHERE id = ?");
    for (const session of sessions) {
      const word = pickAgentNameWord(session.id, session.retired_at === null ? taken : new Set());
      if (session.retired_at === null) taken.add(word);
      name.run(word, session.id);
    }
    database.exec(`
      CREATE UNIQUE INDEX agent_sessions_live_name_word ON agent_sessions(name_word)
        WHERE retired_at IS NULL AND name_word IS NOT NULL;

      CREATE TABLE agent_job_messages (
        id TEXT PRIMARY KEY,
        goal_instruction_id TEXT NOT NULL REFERENCES agent_instructions(id) ON DELETE CASCADE,
        author_agent_session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX agent_job_messages_goal ON agent_job_messages(goal_instruction_id, created_at);

      CREATE TABLE agent_instruction_receipts (
        instruction_id TEXT NOT NULL REFERENCES agent_instructions(id) ON DELETE CASCADE,
        agent_session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        delivered_at TEXT,
        read_at TEXT,
        PRIMARY KEY (instruction_id, agent_session_id)
      );
    `);
  },
};

/**
 * v26 (AP-D052): an orchestrator's result report for a round of a job, for the person to check.
 * A new table; no row changes.
 */
export const AGENT_JOB_REPORTS_MIGRATION: DatabaseMigration = {
  version: 26,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_job_reports (
        id TEXT PRIMARY KEY,
        goal_instruction_id TEXT NOT NULL REFERENCES agent_instructions(id) ON DELETE CASCADE,
        round INTEGER NOT NULL CHECK (round > 0),
        reported_by TEXT NOT NULL,
        report_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX agent_job_reports_goal ON agent_job_reports(goal_instruction_id, created_at);
    `);
  },
};

/**
 * v25 (AP-D050): the job a handoff belongs to, its round and when its agent last updated it.
 * Existing handoffs are round 1 of no job.
 */
export const AGENT_HANDOFF_ROUNDS_MIGRATION: DatabaseMigration = {
  version: 25,
  migrate(database) {
    database.exec(`
      ALTER TABLE agent_handoffs ADD COLUMN job_goal_id TEXT;
      ALTER TABLE agent_handoffs ADD COLUMN round INTEGER NOT NULL DEFAULT 1 CHECK (round > 0);
      ALTER TABLE agent_handoffs ADD COLUMN updated_at TEXT;
    `);
  },
};

/**
 * v24 (AP-D049): the task an agent was started for and the worktree it works in, and the job a
 * workspace belongs to with the Panes Naru already placed in it. All nullable; no row changes.
 */
export const AGENT_JOB_WORKSPACES_MIGRATION: DatabaseMigration = {
  version: 24,
  migrate(database) {
    database.exec(`
      ALTER TABLE agent_sessions ADD COLUMN task_id TEXT REFERENCES agent_tasks(id) ON DELETE SET NULL;
      ALTER TABLE agent_sessions ADD COLUMN work_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
      ALTER TABLE workspace_views ADD COLUMN job_goal_id TEXT;
      ALTER TABLE workspace_views ADD COLUMN job_members_json TEXT;
      CREATE UNIQUE INDEX workspace_views_job ON workspace_views(project_id, job_goal_id)
        WHERE job_goal_id IS NOT NULL;
    `);
  },
};

/**
 * v23 (AP-D036): a job the person completed or reopened, keyed by the goal it serves. A job without
 * a row is open. `retired_json` lists the agents its completion cleaned up, so reopening resumes
 * exactly those.
 */
export const AGENT_JOBS_MIGRATION: DatabaseMigration = {
  version: 23,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_jobs (
        goal_instruction_id TEXT PRIMARY KEY REFERENCES agent_instructions(id) ON DELETE CASCADE,
        round INTEGER NOT NULL CHECK (round > 0),
        completed_at TEXT,
        retired_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  },
};

/**
 * v22 (AP-D033): when the person cleaned up an agent or shared process that no longer runs. Rows,
 * events and instructions stay; lists leave cleaned-up ones out.
 */
export const AGENT_CLEANUP_MIGRATION: DatabaseMigration = {
  version: 22,
  migrate(database) {
    database.exec(`
      ALTER TABLE agent_sessions ADD COLUMN retired_at TEXT;
      ALTER TABLE agent_shared_processes ADD COLUMN retired_at TEXT;
    `);
  },
};

/**
 * v20: Agent Platform domain tables (docs/agent-platform-v0/ARCHITECTURE.md §2). Additive only; no
 * existing Project, Pane or Session row changes. Verbatim text lives only in agent_instructions and
 * handoff resolutions (AP-D002); events carry references and enums.
 */
export const AGENT_PLATFORM_MIGRATION: DatabaseMigration = {
  version: 20,
  migrate(database) {
    database.exec(`
      CREATE TABLE agent_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (
          role IN ('main-orchestrator', 'project-orchestrator', 'worker', 'reviewer', 'specialist')
        ),
        runtime TEXT NOT NULL CHECK (runtime IN ('codex', 'claude', 'opencode')),
        runtime_session_ref TEXT,
        parent_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        native INTEGER NOT NULL CHECK (native IN (0, 1)),
        observation TEXT NOT NULL CHECK (observation IN ('none', 'lifecycle', 'transcript', 'pty')),
        conversation_writer TEXT NOT NULL CHECK (
          conversation_writer IN ('none', 'gui', 'tui', 'orchestrator')
        ),
        human_hold_since TEXT,
        status TEXT NOT NULL CHECK (
          status IN ('starting', 'active', 'idle', 'stopped', 'failed', 'unknown')
        ),
        pane_id TEXT UNIQUE REFERENCES panes(id) ON DELETE SET NULL,
        launch_mode TEXT NOT NULL DEFAULT 'runner' CHECK (launch_mode IN ('runner', 'tui')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (role = 'main-orchestrator' OR project_id IS NOT NULL)
      );

      CREATE TABLE agent_instructions (
        id TEXT PRIMARY KEY,
        scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'project', 'task', 'agent')),
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT REFERENCES agent_tasks(id) ON DELETE CASCADE,
        agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE CASCADE,
        author_kind TEXT NOT NULL CHECK (author_kind IN ('human', 'agent', 'system')),
        author_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        channel TEXT NOT NULL CHECK (channel IN ('naru-ui', 'tui', 'mcp', 'native-message')),
        origin_user_instruction_id TEXT REFERENCES agent_instructions(id),
        supersedes_id TEXT REFERENCES agent_instructions(id),
        verbatim TEXT,
        forgotten_at TEXT,
        created_at TEXT NOT NULL,
        CHECK ((verbatim IS NULL) = (forgotten_at IS NOT NULL)),
        CHECK (author_kind <> 'agent' OR origin_user_instruction_id IS NOT NULL),
        CHECK (scope_kind <> 'global' OR project_id IS NULL),
        CHECK (scope_kind NOT IN ('project', 'task') OR project_id IS NOT NULL),
        CHECK ((scope_kind = 'task') = (task_id IS NOT NULL)),
        CHECK ((scope_kind = 'agent') = (agent_session_id IS NOT NULL))
      );
      CREATE INDEX agent_instructions_scope
        ON agent_instructions(project_id, scope_kind, created_at);

      CREATE TABLE agent_intent_contracts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version > 0),
        status TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'superseded')),
        body_json TEXT NOT NULL,
        source_instruction_id TEXT NOT NULL REFERENCES agent_instructions(id),
        approved_by_handoff_id TEXT REFERENCES agent_handoffs(id),
        created_at TEXT NOT NULL,
        UNIQUE (project_id, version)
      );
      CREATE UNIQUE INDEX agent_intent_contracts_one_approved
        ON agent_intent_contracts(project_id) WHERE status = 'approved';

      CREATE TABLE agent_plans (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version > 0),
        status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'superseded')),
        owner_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        summary TEXT NOT NULL,
        intent_contract_id TEXT REFERENCES agent_intent_contracts(id),
        created_at TEXT NOT NULL,
        UNIQUE (project_id, version)
      );
      CREATE UNIQUE INDEX agent_plans_one_active ON agent_plans(project_id) WHERE status = 'active';

      CREATE TABLE agent_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        plan_id TEXT REFERENCES agent_plans(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        purpose TEXT NOT NULL,
        completion_criteria_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('pending', 'ready', 'running', 'blocked', 'review', 'done', 'failed', 'cancelled')
        ),
        priority INTEGER NOT NULL CHECK (priority BETWEEN 0 AND 1000),
        assignee_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        origin_instruction_id TEXT NOT NULL REFERENCES agent_instructions(id),
        intent_contract_id TEXT REFERENCES agent_intent_contracts(id),
        revision INTEGER NOT NULL CHECK (revision > 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX agent_tasks_project ON agent_tasks(project_id, status);

      CREATE TABLE agent_task_dependencies (
        task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        depends_on_task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        PRIMARY KEY (task_id, depends_on_task_id),
        CHECK (task_id <> depends_on_task_id)
      );

      CREATE TABLE agent_runs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        runtime TEXT NOT NULL CHECK (runtime IN ('codex', 'claude', 'opencode')),
        model TEXT,
        status TEXT NOT NULL CHECK (
          status IN ('starting', 'running', 'succeeded', 'failed', 'cancelled', 'unknown')
        ),
        attempt INTEGER NOT NULL CHECK (attempt > 0),
        error_class TEXT,
        summary TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        UNIQUE (task_id, attempt)
      );

      CREATE TABLE agent_handoffs (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (
          kind IN (
            'design-deviation', 'product-decision', 'manual-test', 'terminal-control',
            'security-or-external'
          )
        ),
        status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'cancelled')),
        requested_by_kind TEXT NOT NULL CHECK (requested_by_kind IN ('human', 'agent', 'system')),
        requested_by_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        payload_json TEXT NOT NULL,
        resolution_json TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        CHECK ((status = 'resolved') = (resolution_json IS NOT NULL)),
        CHECK ((status = 'open') = (resolved_at IS NULL))
      );
      CREATE INDEX agent_handoffs_open ON agent_handoffs(project_id, status);

      CREATE TABLE agent_reviews (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        reviewer_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (kind IN ('correctness', 'intent')),
        verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'needs-changes', 'fail')),
        findings TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE agent_artifacts (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (
          kind IN ('commit', 'branch', 'file', 'test-result', 'document', 'url', 'report')
        ),
        reference TEXT NOT NULL,
        summary TEXT,
        exit_code INTEGER,
        created_at TEXT NOT NULL
      );

      CREATE TABLE agent_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        actor_kind TEXT NOT NULL CHECK (actor_kind IN ('human', 'agent', 'system')),
        actor_agent_session_id TEXT,
        subject_id TEXT NOT NULL,
        correlation_id TEXT,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX agent_events_project ON agent_events(project_id, seq);

      CREATE TABLE agent_event_cursors (
        consumer_id TEXT PRIMARY KEY,
        last_seq INTEGER NOT NULL CHECK (last_seq >= 0)
      );

      CREATE TABLE agent_capabilities (
        digest TEXT PRIMARY KEY,
        agent_session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE INDEX agent_capabilities_session ON agent_capabilities(agent_session_id);

      CREATE TABLE agent_native_messages (
        instruction_id TEXT PRIMARY KEY REFERENCES agent_instructions(id) ON DELETE CASCADE,
        sender_agent_session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        recipient_agent_session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        body_digest TEXT NOT NULL,
        sender_pids_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('authorized', 'delivered')),
        created_at TEXT NOT NULL,
        delivered_at TEXT
      );
      CREATE INDEX agent_native_messages_pending
        ON agent_native_messages(recipient_agent_session_id, status);

      CREATE TABLE agent_runtime_launches (
        agent_session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id) ON DELETE CASCADE,
        token_digest TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE agent_shared_processes (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT REFERENCES agent_tasks(id) ON DELETE SET NULL,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        purpose TEXT NOT NULL,
        command TEXT NOT NULL,
        ports_json TEXT NOT NULL,
        keep TEXT NOT NULL CHECK (keep IN ('run', 'keep')),
        pane_id TEXT UNIQUE REFERENCES panes(id) ON DELETE SET NULL,
        human_hold_since TEXT,
        status TEXT NOT NULL CHECK (
          status IN ('starting', 'running', 'exited', 'failed', 'stopped', 'unknown')
        ),
        exit_code INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX agent_shared_processes_project ON agent_shared_processes(project_id, status);

      -- Input an agent sent to a shared process, verbatim (AP-D003). Human keys are never stored.
      CREATE TABLE agent_shared_process_inputs (
        id TEXT PRIMARY KEY,
        process_id TEXT NOT NULL REFERENCES agent_shared_processes(id) ON DELETE CASCADE,
        agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        verbatim TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX agent_shared_process_inputs_process
        ON agent_shared_process_inputs(process_id, created_at);

      -- A git worktree Naru made for a task and connected as its own project (AP-D016).
      CREATE TABLE agent_worktrees (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        parent_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT REFERENCES agent_tasks(id) ON DELETE SET NULL,
        branch TEXT NOT NULL,
        created_by_agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX agent_worktrees_parent ON agent_worktrees(parent_project_id);

      CREATE TABLE agent_commands (
        actor_key TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        result_type TEXT NOT NULL,
        result_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (actor_key, idempotency_key)
      );
    `);
  },
};
