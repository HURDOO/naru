/** AP-T40. Run with acceptance-return.ts --now. No mock browser responses on the normal path. */
import { expect, type Page } from "@playwright/test";

export async function checkNow({
  page,
  open,
  project,
  fit,
  screenshot,
}: {
  page: Page;
  open: (text: string) => Promise<void>;
  project: () => Promise<void>;
  fit: (width: number, height: number) => Promise<void>;
  screenshot: (name: string) => Promise<void>;
}) {
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const brief = page.locator(".d-brief");
  const map = page.getByRole("dialog", { name: "워크트리" });
  const merge = map.locator(".d-branch-detail");
  const ask = page.locator(".d-card").filter({ hasText: "밤에 쌓인 알림을" });
  const work = page.locator(".d-work");
  const count = { documents: 0, diffs: 0, answer: 0 };
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes("/documents/")) count.documents++;
    if (path.endsWith("/diff")) count.diffs++;
    if (path.endsWith("/answer") || path.endsWith("/resolve")) count.answer++;
  });
  await open("읽은 알림이 다시 뜨지 않게 해 줘. 밤에 온 건 아침에 모아서 한 번만 알려 줘.");
  await expect(page.locator(".d-recap")).toContainText("읽은 알림이 또 뜨는 문제", {
    timeout: 30000,
  });
  await expect(page.locator(".d-recap")).toContainText("완료", { timeout: 30000 });
  await expect(page.locator(".d-card")).toHaveCount(1);
  await expect(page.getByText("합칠까요?", { exact: false })).toHaveCount(0);
  await expect(page.locator(".d-return-count")).toContainText("내 차례 1건");
  await expect(ask).toContainText("발송 시각 미정");
  await expect(ask).not.toContainText("질문의 마지막 문단");
  const openMap = page.locator(".d-map-open");
  await openMap.focus();
  await page.keyboard.press("Enter");
  await expect(map).toContainText("완료 · 보관");
  await expect(map).toContainText("정확성·의도 검토 통과");
  await expect(map).not.toContainText("총괄 확인 중");
  await expect(map).toContainText("읽은 알림 중복 표시 방지");
  await merge.getByRole("button", { name: "합치기 준비" }).click();
  await expect(merge).toContainText("정확성·의도 통과 · 총괄 허락", { timeout: 30000 });
  for (const [w, h] of [
    [1440, 940],
    [768, 960],
    [360, 780],
    [360, 530],
  ] as const) {
    await fit(w, h);
    await expect(map).toBeVisible();
    await screenshot("merge-" + w + "x" + h);
  }
  const more = merge.getByRole("button", { name: "근거 보기" });
  await more.focus();
  await page.keyboard.press("Enter");
  const body = merge.locator(".d-merge-detail");
  for (const phrase of ["의도 검토 끝", "정확성 검토 끝", "총괄 기록 끝", "시험 기록 끝"])
    await expect(body).toContainText(phrase);
  await expect(body.locator("code").first()).toHaveText(/^[a-f0-9]{40,64}$/u);
  await expect(merge.getByRole("button", { name: "접기", exact: true })).toBeFocused();
  await fit(360, 530);
  await page.keyboard.press("Space");
  await expect(body).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(map).toHaveCount(0);
  await ask.getByRole("button", { name: "자세히" }).click();
  await expect(ask.locator(".d-req-more")).toContainText("질문의 마지막 문단");
  await expect(ask.locator(".d-req-more")).toContainText("한 번만 표시");
  await expect(ask.getByRole("button", { name: "밤 시간 알림 열기" })).toBeVisible();
  await fit(360, 530);
  await ask.getByRole("button", { name: "접기", exact: true }).click();
  await fit(1440, 940);
  await ask.locator(".d-ch-title").click();
  await expect(tab("지금")).toHaveAttribute("aria-selected", "true");
  await expect(brief).toContainText("내 차례 1건");
  await expect(brief).toContainText("읽은 알림이 또 뜨는 문제를 고쳤어요");
  await expect(brief).toContainText("바뀐 파일 6개");
  await expect(brief).toContainText("1/2 완료");
  await expect(brief).toContainText("최근 시험 · 통과");
  await expect(brief.locator(".d-brief-row")).toHaveCount(1);
  await expect(brief).not.toContainText("보고 원문 끝");
  expect(count).toEqual({ documents: 0, diffs: 0, answer: 0 });
  await screenshot("room-1440");
  await brief.getByRole("button", { name: "보고 전체 보기", exact: true }).click();
  await expect(brief).toContainText("보고 원문 끝");
  await tab("지금").focus();
  await page.keyboard.press("End");
  await expect(tab("변경")).toBeFocused();
  await expect(work).toContainText("바뀐 파일 6개 보기");
  await expect(work).not.toContainText("notifications.js");
  await expect(work).not.toContainText("작업자 기록 끝");
  await screenshot("changes-1440");
  await work.getByRole("button", { name: "작업 설명 보기" }).click();
  await expect(work).toContainText("시험 기록 끝");
  await work.getByRole("button", { name: "접기", exact: true }).click();
  await work.getByRole("button", { name: /바뀐 파일 6개 보기/ }).click();
  await expect(page.locator(".d-file")).toHaveCount(6);
  expect(count.diffs).toBe(0);
  await work.getByRole("button", { name: /notifications\.js/ }).click();
  await expect(page.locator(".d-diff")).toContainText("export const unique");
  expect(count.diffs).toBe(1);
  await tab("변경").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tab("문서")).toBeFocused();
  const doc = work.locator(".d-doc");
  const chooser = doc.getByRole("combobox", { name: "문서 선택" });
  await chooser.selectOption({ label: "알림 기준" });
  await expect(doc).toContainText("같은 항목은 하루에 한 번만 알려요.");
  await expect(doc.locator(".d-brief-ask")).toHaveCount(0);
  await chooser.selectOption({ label: "밤 시간 알림" });
  await expect(doc.locator(".d-brief-ask")).toHaveCount(1);
  await expect(doc).toContainText("아침에 한 번만 모아 보여줘요");
  await expect(doc).not.toContainText("현지 시간으로 계산");
  await screenshot("document-1440");
  await doc.getByRole("button", { name: "문서 전체 보기" }).click();
  await expect(doc).toContainText("현지 시간으로 계산");
  await tab("문서").focus();
  await page.keyboard.press("Home");
  await expect(tab("지금")).toBeFocused();
  await project();
  await page.locator(".d-job").filter({ hasText: "밤 시간 알림" }).click();
  await expect(chooser.locator("option:checked")).toHaveText("밤 시간 알림");
  await expect(doc).toContainText("아침에 한 번만 모아 보여줘요");
  await tab("지금").click();
  console.log("PASS exact review, report, document, task and diff disclosures");
  for (const [w, h] of [
    [768, 960],
    [360, 780],
    [360, 530],
  ] as const) {
    await fit(w, h);
    const trigger = page.locator(".d-brief-trigger");
    if (!(await work.isVisible())) await trigger.click();
    await expect(tab("지금")).toBeFocused();
    await expect(brief).toContainText("진행 상황");
    await fit(w, h);
    await screenshot("room-" + w + "x" + h);
    const primaryBottom = await brief
      .getByRole("heading", { name: /진행 상황/ })
      .evaluate((e) => e.getBoundingClientRect().bottom);
    expect(primaryBottom).toBeLessThan(h);
    const readingHeight = await brief.evaluate((e) => e.getBoundingClientRect().height);
    console.log(
      "PASS visible progress",
      w,
      h,
      Math.round(primaryBottom),
      "brief",
      Math.ceil(readingHeight),
    );
    if (h >= 780) expect(readingHeight).toBeLessThan(h - 50);
    await page.keyboard.press("Tab");
    await expect(work.getByRole("button", { name: "작업 칸 닫기" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(brief.locator(".d-brief-ask").first()).toBeFocused();
    expect(
      await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle),
    ).not.toBe("none");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(tab("지금")).toBeFocused();
    await brief.getByRole("button", { name: /밤에 쌓인/ }).click();
    await expect(page.getByRole("group", { name: "답할 요청" })).toBeFocused();
    await expect(page.getByRole("button", { name: "합쳐도 돼요" })).toHaveCount(0);
    await fit(w, h);
    await screenshot("focus-" + w + "x" + h);
    await trigger.click();
    await tab("문서").click();
    await expect(doc).toContainText("아침에 한 번만 모아 보여줘요");
    await fit(w, h);
    if (h === 780) await screenshot("document-360");
    await tab("변경").click();
    await expect(work).toContainText("바뀐 파일 6개 보기");
    await fit(w, h);
    if (h === 780) await screenshot("changes-360");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
  expect(count.answer).toBe(0);
  console.log("PASS keyboard, dynamic viewport, no approvals on read");
  await fit(1440, 940);
  await tab("지금").click();
  const compose = page.locator(".d-room .d-say-box textarea");
  await compose.fill("아침 알림은 주말에도 보내 줘.");
  await compose.press("Enter");
  await expect(brief).toContainText("아침 알림은 주말에도 보내 줘.");
  await page.locator(".d-room-map").click();
  await expect(merge).toContainText("다시 검토");
  await expect(merge.getByRole("button", { name: "합치기", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(brief).toContainText("내 차례 1건");
  await expect(brief).toContainText("완료");
  await expect(brief.getByRole("button", { name: /합치기/ })).toHaveCount(0);
  await expect(page.locator(".d-stream-head")).toContainText("내 차례 1");
  await expect(page.locator(".d-card").filter({ hasText: "합치기 대기" })).toHaveCount(0);
  await expect(brief).toContainText("아침 알림이 주말에도 나가는지 확인하고 있어요.");
  await expect(brief.locator(".d-brief-live")).toBeVisible();
  await expect(
    brief.locator(".d-brief-row").filter({ hasText: "주말 알림 누락 확인" }),
  ).toContainText("작업 중");
  await screenshot("changed");
  await fit(360, 780);
  await page.locator(".d-brief-trigger").click();
  await expect(brief).toContainText("내 차례 1건");
  await expect(brief).toContainText("작업 중");
  await screenshot("working");
  await fit(1440, 940);
  expect(count.answer).toBe(0);
  console.log("PASS new instruction refreshes room and blocks outdated approval");
  await page.locator(".d-room-map").click();
  await merge.getByRole("button", { name: "따로 두기" }).click();
  await expect(map.getByRole("status")).toContainText("따로 남겼어요");
  await page.keyboard.press("Escape");
  await expect(brief).toContainText("아직 합치지 말아요");
  await expect(brief).toContainText("내 차례 1건");
  expect(count.answer).toBe(1);
  await expect(brief).toContainText("시험 실패");
  await expect(brief).toContainText("토요일과 일요일에 알림이 빠졌어요.");
  await expect(brief.locator(".d-brief-live")).toHaveCount(0);
  await expect(brief).not.toContainText("주말 발송의 세부 기록");
  await screenshot("failed-test");
  await brief.getByRole("button", { name: /작업 .*개 상세 보기/ }).click();
  await expect(brief).toContainText("주말 발송의 세부 기록");
  console.log("PASS explicit deferral, live independent work, then a failure in the summary");
  // Only the error/empty cases below substitute GET responses, after all real interactions.
  const docs = "**/api/agent/rooms/*/documents/*";
  await page.route(docs, (r) => r.fulfill({ status: 503, json: { code: "UNAVAILABLE" } }), {
    times: 1,
  });
  await tab("문서").click();
  await expect(doc.getByRole("alert")).toContainText("문서를 읽지 못했어요");
  await doc.getByRole("button", { name: "다시 읽기" }).click();
  await expect(doc).toContainText("아침에 한 번만 모아 보여줘요");
  await page.route(docs, (r) => r.fulfill({ json: { text: "" } }), { times: 1 });
  await chooser.selectOption({ label: "알림 기준" });
  await expect(doc).toContainText("빈 문서예요");
  await expect(doc.locator(".d-brief-ask")).toHaveCount(0);
  const changes = "**/api/agent/rooms/*/changes";
  const reopen = async () => {
    await project();
    await page.locator(".d-job").filter({ hasText: "하루 한 번만 알림" }).first().click();
    await tab("변경").click();
  };
  await page.route(changes, (r) => r.fulfill({ json: { places: [] } }), { times: 1 });
  await reopen();
  await expect(work).toContainText("아직 비교할 작업 자리가 없어요.");
  await page.route(changes, (r) => r.fulfill({ status: 503, json: { code: "UNAVAILABLE" } }), {
    times: 1,
  });
  await reopen();
  await expect(work.getByRole("alert")).toContainText("변경을 읽지 못했어요");
  await expect(work).toContainText("바뀐 파일 6개 보기", { timeout: 16000 });
  expect(count.answer).toBe(1);
  console.log("PASS empty files, missing document and retry after simulated read errors");
}

/** Real lead answers, with the worker message allowance exhausted. */
export async function checkHolds(
  { page, open, project, fit, screenshot }: Parameters<typeof checkNow>[0],
  home: () => Promise<void>,
) {
  const brief = page.locator(".d-brief");
  const map = page.getByRole("dialog", { name: "워크트리" });
  const status = map.locator(".d-branch-detail");
  const nodes = map.locator(".d-branches");
  const choice = page.locator(".d-card").filter({ hasText: "밤에 쌓인 알림을" });
  const trigger = page.locator(".d-brief-trigger");
  const input = page.locator(".d-place .d-say-box textarea");
  const answers: string[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (
      path.endsWith("/answer") ||
      path.endsWith("/resolve") ||
      path.endsWith("/merge") ||
      /\/rooms\/[^/]+\/say$/u.test(path)
    )
      answers.push(req.method());
  });
  const noPrompt = async () => {
    await expect(
      page.getByRole("button", { name: /합쳐도 돼요|총괄 대신 허락|^합치기$/ }),
    ).toHaveCount(0);
    await expect(page.getByText(/합칠까요\?|한마디 하면|대화하고 멈췄어요/u)).toHaveCount(0);
    await expect(page.getByRole("group", { name: "합치기 요청" })).toHaveCount(0);
  };
  const tellLead = async (text: string) => {
    await project();
    await expect(page.locator(".d-place .d-talk")).toContainText(
      "알림 작업 순서를 확인하고 있어요.",
      { timeout: 20000 },
    );
    await input.fill(text);
    await input.press("Enter");
    await expect(page.locator(".d-place .d-bub").filter({ hasText: text })).toBeVisible();
    await home();
  };
  await open("알림 중복을 없애고, 합칠 순서도 확인해 줘.");
  await expect(page.locator(".d-recap")).toContainText("중복 알림 검사를 마쳤어요.", {
    timeout: 40000,
  });
  await choice.locator(".d-ch-title").click();
  await expect(brief).toContainText("작업자 간 메시지 한도 도달");
  await expect(brief).toContainText("중복 알림 검사를 마쳤어요.");
  await expect(brief).toContainText("내 차례 1건");
  await noPrompt();
  await page.locator(".d-room-map").click();
  await expect(nodes).toContainText("완료 · 보관");
  await status.getByRole("button", { name: "합치기 준비" }).click();
  await expect(status).toContainText("총괄 확인 중", { timeout: 30000 });
  const fallback = status.getByRole("button", { name: "총괄 응답이 없을 때" });
  await fallback.focus();
  await page.keyboard.press("Enter");
  await expect(status.getByRole("button", { name: "총괄 대신 허락" })).toBeEnabled();
  await page.keyboard.press("Space");
  await noPrompt();
  await page.keyboard.press("Escape");
  console.log("PASS lead pending and worker message quota never produce a merge or reset prompt");
  await tellLead("겹치는 작업을 확인해 줘.");
  await page.locator(".d-map-open").click();
  await expect(status).toContainText("총괄 보류 · 설정 화면을 먼저 반영해야 해요.", {
    timeout: 20000,
  });
  await expect(nodes).toContainText("총괄 보류");
  await expect(fallback).toHaveCount(0);
  await noPrompt();
  await status.getByRole("button", { name: "근거 보기" }).click();
  await expect(status.locator(".d-merge-detail")).toContainText("총괄 의견");
  await status.getByRole("button", { name: "접기", exact: true }).click();
  await screenshot("held-1440");
  for (const [w, h] of [
    [768, 960],
    [360, 780],
    [360, 530],
  ] as const) {
    await fit(w, h);
    await status.scrollIntoViewIfNeeded();
    await expect(status).toContainText("총괄 보류");
    await noPrompt();
    if (h === 780) await screenshot("held-room-360");
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(".d-return-count")).toHaveText("내 차례 1건");
  await expect(page.locator(".d-card")).toHaveCount(1);
  await fit(360, 780);
  await screenshot("held-stream-360");
  await choice.locator(".d-ch-title").click();
  await expect(page.locator(".d-catch")).toContainText("중복 알림 검사를 마쳤어요.");
  await screenshot("held-unread-360");
  await trigger.click();
  await expect(brief).toContainText("내 차례 1건");
  await expect(brief.getByRole("button", { name: /합치기/ })).toHaveCount(0);
  const about = brief.getByRole("button", { name: "한도 안내" });
  await about.focus();
  await expect(about).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(brief).toContainText("12개");
  await expect(brief).toContainText("새 지시");
  await fit(360, 530);
  await screenshot("held-limit-360");
  await page.keyboard.press("Space");
  await expect(about).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await noPrompt();
  await fit(1440, 940);
  console.log(
    "PASS held merge off stream, no override, independent question preserved across viewports",
  );
  await tellLead("선행 작업이 끝났어. 다시 확인해 줘.");
  await page.locator(".d-map-open").click();
  await expect(status.getByRole("button", { name: "합치기", exact: true })).toBeEnabled({
    timeout: 20000,
  });
  await expect(nodes).toContainText("총괄 허락");
  await page.keyboard.press("Escape");
  await expect(page.locator(".d-card")).toHaveCount(1);
  await expect(page.locator(".d-return-count")).toHaveText("내 차례 1건");
  await choice.locator(".d-ch-title").click();
  await expect(brief).toContainText("내 차례 1건");
  await expect(brief).toContainText("작업자 간 메시지 한도 도달");
  expect(answers).toEqual([]);
  const composer = page.locator(".d-room .d-say-box textarea");
  await composer.fill("알림은 평일에만 모아서 보내 줘.");
  await composer.press("Enter");
  await expect(brief).not.toContainText("작업자 간 메시지 한도 도달");
  await page.locator(".d-room-map").click();
  await expect(status).toContainText("다시 검토");
  await noPrompt();
  expect(answers).toEqual(["POST"]);
  console.log(
    "PASS release is only a map option, no automatic approval, new words reset quota and invalidate reviews",
  );
}
