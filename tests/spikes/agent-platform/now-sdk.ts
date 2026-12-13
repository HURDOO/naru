/** Scripted, isolated AP-T40 example. Real worktree, task, merge request and role checks. */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { call as invoke, Options } from "./return-sdk.js";

const details = [
  "알림을 처음 켠 사람과 이미 켠 사람을 나눠 확인했어요. 알림을 껐다 켜도 같은 항목은 한 번만 보이고, 다음날에는 새 항목만 보여요.",
  "보관함에서 읽은 항목은 목록으로 돌아와도 다시 나타나지 않아요. 빈 목록과 날짜가 바뀌는 경우도 확인했어요.",
].join(" ");

export async function openBrief(
  call: typeof invoke,
  options: Options,
  room: { id: string; projectId: string },
  goal: string,
) {
  const archive = goal.includes("보관");
  const variant = goal.includes("색상");
  const title = archive ? "주간 알림" : variant ? "알림 색상 구분" : "하루 한 번만 알림";
  const project_id = room.projectId;
  const task = async (title: string) =>
    call<{ id: string; revision: number }>(options, "create_task", {
      project_id,
      title,
      purpose: title,
      completion_criteria: ["중복 없음"],
      origin_instruction_id: room.id,
    });
  const choice = archive ? null : await task("아침 알림 시간 설정");
  const work = await task(
    archive ? "주간 알림 묶음" : variant ? "읽지 않은 알림 색상 변경" : "읽은 알림 중복 표시 방지",
  );
  const current = await call<{ revision: number }>(options, "update_task", {
    task_id: work.id,
    expected_revision: work.revision,
    status: "running",
  });
  const place = await call<{ projectId: string; path: string }>(options, "create_worktree", {
    task_id: work.id,
    slug: archive ? "weekly" : variant ? "appearance" : "notifications",
  });
  await call(options, "name_room", { title, stage: "build" });
  const docs = [
    {
      path: "docs/summary.md",
      title: "알림 기준",
      text: "# 알림 기준\n\n같은 항목은 하루에 한 번만 알려요.",
    },
    {
      path: "docs/plans/quiet.md",
      title: "밤 시간 알림",
      text:
        "# 밤 시간 알림\n\n밤에 쌓인 알림은 아침에 한 번만 모아 보여줘요.\n\n## 동작\n\n" +
        details +
        "\n\n## 예외\n\n- 현지 시간으로 계산해요.\n- 휴일에는 다음 평일로 넘겨요.",
    },
  ];
  mkdirSync(join(place.path, "docs/plans"), { recursive: true });
  for (const doc of docs) {
    writeFileSync(join(place.path, doc.path), doc.text);
    await call(options, "share_document", {
      path: doc.path,
      title: doc.title,
      work_project_id: place.projectId,
    });
  }
  if (archive) writeFileSync(join(place.path, "weekly.json"), JSON.stringify({ period: 7 }) + "\n");
  const unique = (ids: number[]) => [...new Set(ids)];
  writeFileSync(
    join(place.path, "notifications.js"),
    "export const unique = " +
      unique.toString() +
      ";\n" +
      (variant ? "export const unread = 1;\n" : ""),
  );
  for (const name of ["morning", "day", "unread"])
    writeFileSync(
      join(place.path, name + ".json"),
      JSON.stringify({ input: [1, 1, 2], expected: [1, 2] }) + "\n",
    );
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, {
      cwd: place.path,
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.test",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.test",
      },
    });
  git("add", "--", "docs", "notifications.js", "morning.json", "day.json", "unread.json");
  if (archive) git("add", "weekly.json");
  git("commit", "--quiet", "-m", "Deduplicate notices");
  if (unique([1, 1, 2]).join() !== "1,2" || unique([]).length !== 0)
    throw new Error("Invalid fixture");
  await call(options, "publish_artifact", {
    task_id: work.id,
    kind: "test-result",
    reference: "notices.unique",
    exit_code: 0,
    summary: "중복과 빈 목록을 확인했어요.\n\n" + details + " 시험 기록 끝.",
  });
  if (choice)
    await call(options, "request_human_handoff", {
      kind: "product-decision",
      project_id,
      blocking_task_ids: [choice.id],
      independent_work_to_continue: ["읽은 알림 중복 표시 방지"],
      reason: "밤에 쌓인 알림을 몇 시에 보낼까요?\n\n" + details + " 질문의 마지막 문단.",
      observations: [
        { check: "같은 항목이 두 번 도착", result: "한 번만 표시", outcome: "pass" },
        { check: "휴일", result: "발송 시각 미정", outcome: "problem" },
      ],
      options: [
        { label: "오전 8시", description: "출근 전" },
        { label: "오전 10시", description: "업무 시간" },
      ],
      recommendation: "오전 10시",
      risks: ["휴일에는 다음 평일로 넘겨요."],
      prepared_environment: [],
      resume_condition: "선택한 시각에 반영해요.",
      attachments: [{ kind: "doc", path: docs[1]!.path, label: docs[1]!.title }],
    });
  if (goal.includes("여러 단계")) {
    for (const text of [
      "재현할 수 있는 항목을 찾았어요.",
      "같은 알림이 복제되는 조건을 확인했어요.",
      "이미 읽은 항목을 걸러냈어요.",
      "날짜가 바뀌는 경우를 확인했어요.",
      "빈 목록을 검사했어요.",
      "모든 검사를 마쳤어요.",
    ])
      await call(options, "say", { to: ["person"], text });
  }
  await call(options, "say", {
    to: ["person"],
    text: archive
      ? "주간 알림을 묶어 뒀어요."
      : variant
        ? "읽지 않은 알림을 다른 색으로 구분했어요."
        : "읽은 알림이 또 뜨는 문제를 고쳤어요. 아침에 몇 시에 보낼지만 정해주세요.\n\n" +
          details +
          " 보고 원문 끝.",
  });
  await call(options, "publish_artifact", {
    task_id: work.id,
    kind: "commit",
    reference: git("rev-parse", "HEAD").toString().trim(),
  });
  await call(options, "update_task", {
    task_id: work.id,
    expected_revision: current.revision,
    status: "review",
  });
  for (let i = 0; i < 100; i++) {
    const detail = await call<{ reviews: { verdict: string }[] }>(
      options,
      "get_task_detail",
      { task_id: work.id },
      true,
    );
    if (detail.reviews.filter((r) => r.verdict === "pass").length === 2) {
      const snapshot = await call<{
        goal: string;
        limits: { exchanges: number };
        exchanges: number;
        members: { name: string; role: string }[];
      }>(options, "read_room", {}, true);
      if (snapshot.goal.includes("순서")) {
        const reviewer = snapshot.members.find((member) => member.role === "reviewer")!;
        for (let i = snapshot.exchanges; i < snapshot.limits.exchanges; i++)
          await call(options, "say", { to: [reviewer.name], text: "알림 묶음 확인 " + (i + 1) });
        await call(options, "say", { to: ["person"], text: "중복 알림 검사를 마쳤어요." });
      }
      // Both reviews already finished this task. Leave the branch for a human selection.
      return;
    }
    await delay(150);
  }
  throw new Error("Review timed out");
}

let reviewed = false;
let checking: string | null = null;
export async function reviewBrief(call: typeof invoke, options: Options, text: string) {
  type Snapshot = {
    goal: string;
    tasks: { id: string; intentVersion: string; status: string }[];
    mergeRequests: { id: string; headCommit: string; taskId: string; lead: string | null }[];
  };
  if (options.systemPrompt?.append?.includes("Naru-managed reviewer agent")) {
    if (reviewed) return;
    const snapshot = await call<Snapshot>(options, "read_room", {}, true);
    if (!snapshot.goal.includes("알림")) return;
    const task = snapshot.tasks.find((t) => t.status === "review")!;
    const detail = await call<{ artifacts: { kind: string; reference: string }[] }>(
      options,
      "get_task_detail",
      { task_id: task.id },
      true,
    );
    const headCommit = detail.artifacts.find((a) => a.kind === "commit")!.reference;
    for (const kind of ["correctness", "intent"]) {
      await call(options, "submit_review", {
        kind,
        task_id: task.id,
        verdict: "pass",
        findings: details + "\n\n" + (kind === "intent" ? "의도" : "정확성") + " 검토 끝.",
        reviewed_commit: headCommit,
        intent_version: task.intentVersion,
      });
    }
    reviewed = true;
    return;
  }
  if (checking && text.includes("your project's place")) {
    const ok = text.includes("선행 작업이 끝났어");
    await call(options, "answer_merge", {
      request_id: checking,
      ok,
      note: ok ? "선행 작업 완료" : "설정 화면을 먼저 반영해야 해요.",
    });
    if (ok) checking = null;
    return;
  }
  for (const match of text.matchAll(/room "[^"]*" \(job ([0-9a-f-]{36})\):\nMerge request /gu)) {
    const snapshot = await call<Snapshot>(options, "read_room", { room_id: match[1] }, true);
    if (!snapshot.goal.includes("알림")) continue;
    for (const request of snapshot.mergeRequests) {
      if (snapshot.goal.includes("순서")) {
        checking = request.id;
        await call(options, "say", { to: ["person"], text: "알림 작업 순서를 확인하고 있어요." });
        continue;
      }
      if (request.lead === null)
        await call(options, "answer_merge", {
          request_id: request.id,
          ok: true,
          note: "겹치는 방이 없어요.\n\n" + details + " 총괄 기록 끝.",
        });
    }
  }
}

let checkedWeekend = false;

/** Keep an independent check in flight until the browser defers the other task's stale merge. */
export async function weekendCheck(
  call: typeof invoke,
  options: Options,
  room: { id: string; projectId: string },
) {
  if (checkedWeekend) return;
  checkedWeekend = true;
  const work = await call<{ id: string; revision: number }>(options, "create_task", {
    project_id: room.projectId,
    title: "주말 알림 누락 확인",
    purpose: "주말에도 알림 보내기",
    completion_criteria: ["주말 발송"],
    origin_instruction_id: room.id,
  });
  await call(options, "update_task", {
    task_id: work.id,
    expected_revision: work.revision,
    status: "running",
  });
  await call(options, "say", {
    to: ["person"],
    text: "아침 알림이 주말에도 나가는지 확인하고 있어요.",
  });
  for (let i = 0; i < 60; i++) {
    const snapshot = await call<{ mergeRequests: { person: string | null }[] }>(
      options,
      "read_room",
      {},
      true,
    );
    if (snapshot.mergeRequests.some((m) => m.person === "declined")) break;
    await delay(400);
  }
  const sends = (day: number) => day >= 1 && day <= 5;
  const skipped = [6, 0].filter((day) => !sends(day));
  await call(options, "publish_artifact", {
    task_id: work.id,
    kind: "test-result",
    reference: "notices.weekend",
    exit_code: skipped.length > 0 ? 1 : 0,
    summary: "토요일과 일요일에 알림이 빠졌어요.\n\n주말 발송의 세부 기록.",
  });
  await call(options, "say", { to: ["person"], text: "주말 알림이 빠지는 조건을 찾았어요." });
}
