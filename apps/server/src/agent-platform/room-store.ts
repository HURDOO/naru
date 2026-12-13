import type Database from "better-sqlite3";
import {
  TALK_PERSON,
  type MergeRequest,
  type MergeOverlap,
  type Room,
  type RoomDocument,
  type ProjectGuidance,
  type RoomLimitAsk,
  type RoomMember,
  type RoomStage,
  type Talk,
  type TalkKind,
} from "@naru/contracts/naru-agent/v1/room";

/** SQL for rooms (v35, AP-D087~D091). Policy lives in AgentPlatformCore. */
export class AgentRoomStore {
  readonly #database: Database.Database;

  constructor(database: Database.Database) {
    this.#database = database;
  }

  // Rooms ----------------------------------------------------------------------------------------

  guidance(projectId: string): ProjectGuidance | null {
    return (
      (this.#database
        .prepare(
          "SELECT revision,text,created_at AS createdAt FROM agent_project_guidance WHERE project_id=? ORDER BY revision DESC LIMIT 1",
        )
        .get(projectId) as ProjectGuidance | undefined) ?? null
    );
  }

  insertGuidance(projectId: string, id: string, guidance: ProjectGuidance): void {
    this.#database
      .prepare(
        "INSERT INTO agent_project_guidance (id,project_id,revision,text,created_at) VALUES (?,?,?,?,?)",
      )
      .run(id, projectId, guidance.revision, guidance.text, guidance.createdAt);
  }

  guidanceById(id: string): ProjectGuidance {
    return this.#database
      .prepare(
        "SELECT revision, text, created_at AS createdAt FROM agent_project_guidance WHERE id=?",
      )
      .get(id) as ProjectGuidance;
  }

  /** No screen limit. Older unanswered words count even after a room filled with new talk. */
  monitoredRoomIds(): string[] {
    return this.#database
      .prepare(
        `
      SELECT r.goal_instruction_id FROM agent_rooms r LEFT JOIN agent_jobs j USING(goal_instruction_id)
      WHERE r.stopped_at IS NULL AND j.completed_at IS NULL
    `,
      )
      .pluck()
      .all() as string[];
  }

  pendingWords(roomId: string): { id: string; agentSessionId: string; createdAt: string }[] {
    return this.#database
      .prepare(
        `
      SELECT t.id, r.agent_session_id AS agentSessionId,t.created_at AS createdAt
      FROM agent_talk t JOIN agent_talk_receipts r ON r.talk_id=t.id
      WHERE t.goal_instruction_id=? AND r.delivered_at IS NULL ORDER BY t.created_at,t.rowid
    `,
      )
      .all(roomId) as { id: string; agentSessionId: string; createdAt: string }[];
  }

  /** Only new human words or decisions change the room's human instruction version. */
  latestHumanInput(roomId: string): [string | null, string | null] {
    const say = this.#database
      .prepare(
        `
      SELECT id FROM agent_talk WHERE goal_instruction_id=? AND kind='say' AND author_agent_session_id IS NULL
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `,
      )
      .pluck()
      .get(roomId) as string | undefined;
    const decision = this.#database
      .prepare(
        `
      SELECT handoff.id FROM agent_handoffs handoff
      LEFT JOIN agent_events event ON event.subject_id=handoff.id AND event.type='handoff.resolved'
      WHERE handoff.job_goal_id=? AND handoff.status='resolved'
      ORDER BY event.seq DESC,handoff.resolved_at DESC,handoff.rowid DESC LIMIT 1
    `,
      )
      .pluck()
      .get(roomId) as string | undefined;
    return [say ?? null, decision ?? null];
  }

  insertRoom(room: Room): void {
    this.#database
      .prepare(
        `INSERT INTO agent_rooms (
           goal_instruction_id, project_id, title, stage, worker_limit, limit_ask_json, stopped_at,
           created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        room.id,
        room.projectId,
        room.title,
        room.stage,
        room.workerLimit,
        room.limitAsk === null ? null : JSON.stringify(room.limitAsk),
        room.stoppedAt,
        room.createdAt,
      );
  }

  updateRoom(room: Room): void {
    this.#database
      .prepare(
        `UPDATE agent_rooms SET title = ?, stage = ?, worker_limit = ?, limit_ask_json = ?,
           stopped_at = ?
         WHERE goal_instruction_id = ?`,
      )
      .run(
        room.title,
        room.stage,
        room.workerLimit,
        room.limitAsk === null ? null : JSON.stringify(room.limitAsk),
        room.stoppedAt,
        room.id,
      );
  }

  getRoom(goalId: string): Room | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_rooms WHERE goal_instruction_id = ?")
      .get(goalId) as RoomRow | undefined;
    return row === undefined ? null : roomFromRow(row);
  }

  isRoom(goalId: string): boolean {
    return (
      this.#database
        .prepare("SELECT 1 FROM agent_rooms WHERE goal_instruction_id = ?")
        .get(goalId) !== undefined
    );
  }

  /** Rooms newest first: all, or those of a project and those its agents joined. */
  listRooms(projectId: string | null, limit = 200): Room[] {
    const rows =
      projectId === null
        ? this.#database
            .prepare("SELECT * FROM agent_rooms ORDER BY created_at DESC, rowid DESC LIMIT ?")
            .all(limit)
        : this.#database
            .prepare(
              `SELECT * FROM agent_rooms AS r
               WHERE r.project_id = @projectId OR EXISTS (
                 SELECT 1 FROM agent_room_members AS m
                 JOIN agent_sessions AS s ON s.id = m.agent_session_id
                 WHERE m.goal_instruction_id = r.goal_instruction_id AND s.project_id = @projectId
               )
               ORDER BY r.created_at DESC, r.rowid DESC LIMIT @limit`,
            )
            .all({ projectId, limit });
    return (rows as RoomRow[]).map(roomFromRow);
  }

  // Members --------------------------------------------------------------------------------------

  insertMember(goalId: string, member: RoomMember): void {
    this.#database
      .prepare(
        `INSERT OR IGNORE INTO agent_room_members (
           goal_instruction_id, agent_session_id, called_by, joined_at
         ) VALUES (?, ?, ?, ?)`,
      )
      .run(goalId, member.agentSessionId, member.calledBy, member.joinedAt);
  }

  listMembers(goalId: string): RoomMember[] {
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_room_members WHERE goal_instruction_id = ?
           ORDER BY joined_at, rowid`,
        )
        .all(goalId) as MemberRow[]
    ).map((row) => ({
      agentSessionId: row.agent_session_id,
      calledBy: row.called_by,
      joinedAt: row.joined_at,
    }));
  }

  /** The rooms an agent is in, newest first. */
  roomsOfAgent(agentSessionId: string): string[] {
    return (
      this.#database
        .prepare(
          `SELECT m.goal_instruction_id AS id FROM agent_room_members AS m
           JOIN agent_rooms AS r ON r.goal_instruction_id = m.goal_instruction_id
           WHERE m.agent_session_id = ? ORDER BY m.joined_at DESC, m.rowid DESC`,
        )
        .all(agentSessionId) as { id: string }[]
    ).map((row) => row.id);
  }

  // Talk -----------------------------------------------------------------------------------------

  insertTalk(talk: Talk): void {
    this.#database
      .prepare(
        `INSERT INTO agent_talk (
           id, project_id, goal_instruction_id, author_agent_session_id, to_json, kind, text,
           opens_from, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        talk.id,
        talk.projectId,
        talk.roomId,
        talk.authorAgentSessionId,
        JSON.stringify(talk.to),
        talk.kind,
        talk.text,
        talk.opensFrom,
        talk.createdAt,
      );
  }

  /** The person's words wait for these agents until a turn carries them (v38, AP-D095). */
  insertTalkReceipts(talkId: string, agentSessionIds: readonly string[]): void {
    const insert = this.#database.prepare(
      `INSERT OR IGNORE INTO agent_talk_receipts (talk_id, agent_session_id, delivered_at)
       VALUES (?, ?, NULL)`,
    );
    for (const id of new Set(agentSessionIds)) insert.run(talkId, id);
  }

  /** An accepted turn carried these words to the agent; the first time counts. */
  markTalkDelivered(agentSessionId: string, talkIds: readonly string[], at: string): void {
    if (talkIds.length === 0) return;
    this.#database
      .prepare(
        `UPDATE agent_talk_receipts SET delivered_at = ?
         WHERE agent_session_id = ? AND delivered_at IS NULL
           AND talk_id IN (SELECT value FROM json_each(?))`,
      )
      .run(at, agentSessionId, JSON.stringify(talkIds));
  }

  /** The receipts of these words, by words; words without rows are absent. */
  talkReceipts(
    talkIds: readonly string[],
  ): Map<string, { agentSessionId: string; deliveredAt: string | null }[]> {
    const receipts = new Map<string, { agentSessionId: string; deliveredAt: string | null }[]>();
    if (talkIds.length === 0) return receipts;
    const rows = this.#database
      .prepare(
        `SELECT talk_id, agent_session_id, delivered_at FROM agent_talk_receipts
         WHERE talk_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
      )
      .all(JSON.stringify(talkIds)) as {
      talk_id: string;
      agent_session_id: string;
      delivered_at: string | null;
    }[];
    for (const row of rows) {
      const list = receipts.get(row.talk_id) ?? [];
      list.push({ agentSessionId: row.agent_session_id, deliveredAt: row.delivered_at });
      receipts.set(row.talk_id, list);
    }
    return receipts;
  }

  getTalk(id: string): Talk | null {
    const row = this.#database.prepare("SELECT * FROM agent_talk WHERE id = ?").get(id) as
      TalkRow | undefined;
    return row === undefined ? null : talkFromRow(row);
  }

  /** Resume at the exact persisted row, even when many messages share a timestamp (AP-D107). */
  talkFrom(anchor: Talk, limit: number): Talk[] {
    const rows = this.#database
      .prepare(
        `
      SELECT * FROM agent_talk
      WHERE goal_instruction_id IS ? AND project_id = ?
        AND (created_at, rowid) >= (SELECT created_at, rowid FROM agent_talk WHERE id = ?)
      ORDER BY created_at, rowid LIMIT ?
    `,
      )
      .all(anchor.roomId, anchor.projectId, anchor.id, limit) as TalkRow[];
    return rows.map(talkFromRow);
  }

  /** A room's words oldest first; with a limit, only the last ones and whether more came before. */
  listRoomTalk(
    goalId: string,
    limit?: number,
  ): { readonly talk: Talk[]; readonly earlier: boolean } {
    const take = limit === undefined ? -1 : limit + 1;
    const rows = this.#database
      .prepare(
        `SELECT * FROM agent_talk WHERE goal_instruction_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(goalId, take) as TalkRow[];
    const earlier = limit !== undefined && rows.length > limit;
    const kept = earlier ? rows.slice(0, limit) : rows;
    return { talk: kept.reverse().map(talkFromRow), earlier };
  }

  /** The person and a project's orchestrator in its place, oldest first. */
  listPlaceTalk(projectId: string, limit: number): Talk[] {
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_talk WHERE project_id = ? AND goal_instruction_id IS NULL
           ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        )
        .all(projectId, limit) as TalkRow[]
    )
      .reverse()
      .map(talkFromRow);
  }

  /** What an orchestrator said in rooms it watches, newest first. */
  listInterventions(authorAgentSessionIds: readonly string[], limit: number): Talk[] {
    if (authorAgentSessionIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_talk WHERE kind = 'watch'
           AND author_agent_session_id IN (SELECT value FROM json_each(?))
           ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        )
        .all(JSON.stringify(authorAgentSessionIds), limit) as TalkRow[]
    ).map(talkFromRow);
  }

  /** Agents' words to agents (not to the person) after the person's last word in a room. */
  countExchanges(goalId: string): number {
    const row = this.#database
      .prepare(
        `SELECT COUNT(*) AS count FROM agent_talk
         WHERE goal_instruction_id = @goalId AND kind = 'say'
           AND author_agent_session_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM json_each(to_json) WHERE value = @person)
           AND rowid > COALESCE((
             SELECT MAX(rowid) FROM agent_talk
             WHERE goal_instruction_id = @goalId AND kind = 'say'
               AND author_agent_session_id IS NULL
           ), 0)`,
      )
      .get({ goalId, person: TALK_PERSON }) as { count: number };
    return row.count;
  }

  // Documents ------------------------------------------------------------------------------------

  /** Shares a document, or renames it and marks it changed when the same path was shared. */
  upsertDocument(document: RoomDocument): RoomDocument {
    this.#database
      .prepare(
        `INSERT INTO agent_room_documents (
           id, goal_instruction_id, work_project_id, path, title, by_agent_session_id,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (goal_instruction_id, work_project_id, path) DO UPDATE SET
           title = excluded.title, by_agent_session_id = excluded.by_agent_session_id,
           updated_at = excluded.updated_at`,
      )
      .run(
        document.id,
        document.roomId,
        document.workProjectId,
        document.path,
        document.title,
        document.byAgentSessionId,
        document.createdAt,
        document.updatedAt,
      );
    const row = this.#database
      .prepare(
        `SELECT * FROM agent_room_documents
         WHERE goal_instruction_id = ? AND work_project_id = ? AND path = ?`,
      )
      .get(document.roomId, document.workProjectId, document.path) as DocumentRow;
    return documentFromRow(row);
  }

  getDocument(id: string): RoomDocument | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_room_documents WHERE id = ?")
      .get(id) as DocumentRow | undefined;
    return row === undefined ? null : documentFromRow(row);
  }

  listDocuments(goalIds: readonly string[]): RoomDocument[] {
    if (goalIds.length === 0) return [];
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_room_documents
           WHERE goal_instruction_id IN (SELECT value FROM json_each(?))
           ORDER BY updated_at DESC, rowid DESC`,
        )
        .all(JSON.stringify(goalIds)) as DocumentRow[]
    ).map(documentFromRow);
  }

  // Merge requests -------------------------------------------------------------------------------

  insertMergeRequest(request: MergeRequest): void {
    this.#database
      .prepare(
        `INSERT INTO agent_merge_requests (
           id, task_id, goal_instruction_id, requested_by, head_commit, note, person, person_at,
           lead, lead_by, lead_note, lead_at, status, created_at, closed_at, intent_version,
           work_project_id, target_branch, target_commit, room_completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        request.id,
        request.taskId,
        request.roomId,
        request.requestedBy,
        request.headCommit,
        request.note,
        request.person,
        request.personAt,
        request.lead,
        request.leadBy,
        request.leadNote,
        request.leadAt,
        request.status,
        request.createdAt,
        request.closedAt,
        request.intentVersion ?? null,
        request.workProjectId ?? null,
        request.targetBranch ?? null,
        request.targetCommit ?? null,
        request.roomCompletedAt ?? null,
      );
  }

  recordMergePaths(requestId: string, digests: readonly string[]): void {
    const insert = this.#database.prepare(
      "INSERT INTO agent_merge_paths(request_id,digest) VALUES(?,?)",
    );
    for (const digest of new Set(digests)) insert.run(requestId, digest);
  }

  overlappingMerges(requestId: string): MergeOverlap[] {
    // Compare committed Git paths only. A room may have workers from more than one project.
    return this.#database
      .prepare(
        `
      SELECT other.id AS requestId, other.goal_instruction_id AS roomId,
             count(*) AS files, other.lead AS lead
      FROM agent_merge_requests mine
      JOIN agent_tasks task ON task.id=mine.task_id
      JOIN agent_merge_paths own ON own.request_id=mine.id
      JOIN agent_merge_paths shared ON shared.digest=own.digest
      JOIN agent_merge_requests other ON other.id=shared.request_id
      JOIN agent_tasks their_task ON their_task.id=other.task_id
      JOIN agent_rooms room ON room.goal_instruction_id=other.goal_instruction_id
      LEFT JOIN agent_jobs job ON job.goal_instruction_id=room.goal_instruction_id
      WHERE mine.id=? AND task.project_id=their_task.project_id
        AND other.goal_instruction_id<>mine.goal_instruction_id
        AND other.status='open' AND other.person IS NOT 'declined'
        AND other.work_project_id IS NOT NULL AND other.target_commit IS NOT NULL
        AND other.target_branch IS NOT NULL
        AND room.stopped_at IS NULL AND job.completed_at IS other.room_completed_at
      GROUP BY other.id ORDER BY other.created_at,other.rowid
    `,
      )
      .all(requestId) as unknown as MergeOverlap[];
  }

  updateMergeRequest(request: MergeRequest): void {
    this.#database
      .prepare(
        `UPDATE agent_merge_requests SET person = ?, person_at = ?, lead = ?, lead_by = ?,
           lead_note = ?, lead_at = ?, status = ?, closed_at = ?, merge_commit = ?
         WHERE id = ?`,
      )
      .run(
        request.person,
        request.personAt,
        request.lead,
        request.leadBy,
        request.leadNote,
        request.leadAt,
        request.status,
        request.closedAt,
        request.mergeCommit ?? null,
        request.id,
      );
  }

  getMergeRequest(id: string): MergeRequest | null {
    const row = this.#database
      .prepare("SELECT * FROM agent_merge_requests WHERE id = ?")
      .get(id) as MergeRow | undefined;
    return row === undefined ? null : mergeFromRow(row);
  }

  /** The task's open request, if any. */
  openMergeRequest(taskId: string): MergeRequest | null {
    const row = this.#database
      .prepare(
        `SELECT * FROM agent_merge_requests WHERE task_id = ? AND status = 'open'
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(taskId) as MergeRow | undefined;
    return row === undefined ? null : mergeFromRow(row);
  }

  listMergeRequests(goalId: string): MergeRequest[] {
    return (
      this.#database
        .prepare(
          `SELECT * FROM agent_merge_requests WHERE goal_instruction_id = ?
           ORDER BY created_at, rowid`,
        )
        .all(goalId) as MergeRow[]
    ).map(mergeFromRow);
  }
}

interface RoomRow {
  goal_instruction_id: string;
  project_id: string;
  title: string | null;
  stage: RoomStage | null;
  worker_limit: number;
  limit_ask_json: string | null;
  stopped_at: string | null;
  created_at: string;
}

function roomFromRow(row: RoomRow): Room {
  return {
    id: row.goal_instruction_id,
    projectId: row.project_id,
    title: row.title,
    stage: row.stage,
    workerLimit: row.worker_limit,
    limitAsk: row.limit_ask_json === null ? null : (JSON.parse(row.limit_ask_json) as RoomLimitAsk),
    stoppedAt: row.stopped_at,
    createdAt: row.created_at,
  };
}

interface MemberRow {
  agent_session_id: string;
  called_by: string | null;
  joined_at: string;
}

interface TalkRow {
  id: string;
  project_id: string;
  goal_instruction_id: string | null;
  author_agent_session_id: string | null;
  to_json: string;
  kind: TalkKind;
  text: string;
  opens_from: string | null;
  created_at: string;
}

function talkFromRow(row: TalkRow): Talk {
  return {
    id: row.id,
    projectId: row.project_id,
    roomId: row.goal_instruction_id,
    authorAgentSessionId: row.author_agent_session_id,
    to: JSON.parse(row.to_json) as string[],
    kind: row.kind,
    text: row.text,
    opensFrom: row.opens_from,
    createdAt: row.created_at,
  };
}

interface DocumentRow {
  id: string;
  goal_instruction_id: string;
  work_project_id: string;
  path: string;
  title: string;
  by_agent_session_id: string | null;
  created_at: string;
  updated_at: string;
}

function documentFromRow(row: DocumentRow): RoomDocument {
  return {
    id: row.id,
    roomId: row.goal_instruction_id,
    workProjectId: row.work_project_id,
    path: row.path,
    title: row.title,
    byAgentSessionId: row.by_agent_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface MergeRow {
  work_project_id: string | null;
  target_branch: string | null;
  target_commit: string | null;
  merge_commit: string | null;
  room_completed_at: string | null;
  id: string;
  task_id: string;
  goal_instruction_id: string;
  requested_by: string;
  head_commit: string;
  intent_version: string | null;
  note: string;
  person: MergeRequest["person"];
  person_at: string | null;
  lead: MergeRequest["lead"];
  lead_by: string | null;
  lead_note: string | null;
  lead_at: string | null;
  status: MergeRequest["status"];
  created_at: string;
  closed_at: string | null;
}

function mergeFromRow(row: MergeRow): MergeRequest {
  return {
    id: row.id,
    taskId: row.task_id,
    roomId: row.goal_instruction_id,
    requestedBy: row.requested_by,
    headCommit: row.head_commit,
    ...(row.work_project_id == null ? {} : { workProjectId: row.work_project_id }),
    ...(row.target_branch == null ? {} : { targetBranch: row.target_branch }),
    ...(row.target_commit == null ? {} : { targetCommit: row.target_commit }),
    ...(row.merge_commit == null ? {} : { mergeCommit: row.merge_commit }),
    ...(row.room_completed_at == null ? {} : { roomCompletedAt: row.room_completed_at }),
    ...(row.intent_version == null ? {} : { intentVersion: row.intent_version }),
    note: row.note,
    person: row.person,
    personAt: row.person_at,
    lead: row.lead,
    leadBy: row.lead_by,
    leadNote: row.lead_note,
    leadAt: row.lead_at,
    status: row.status,
    createdAt: row.created_at,
    closedAt: row.closed_at,
  };
}
