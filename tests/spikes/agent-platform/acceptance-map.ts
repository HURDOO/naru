/** AP-T41. Two real checkouts, real reviews and a single user-selected local merge. */
import { expect } from "@playwright/test";
import type { checkNow } from "./acceptance-now.js";

export async function checkMap({
  page,
  open,
  fit,
  screenshot,
  home,
  git,
}: Parameters<typeof checkNow>[0] & {
  home: () => Promise<void>;
  git: (...args: string[]) => string;
}) {
  const changes: string[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && /\/(prepare|merge|answer|resolve)$/u.test(path))
      changes.push(path.split("/").at(-1)!);
  });
  const main = git("rev-parse", "HEAD");
  const target = () => git("rev-parse", "refs/heads/main");
  const trigger = page.locator(".d-map-open");
  const map = page.getByRole("dialog", { name: "워크트리" });
  const tree = map.locator(".d-branches");
  const detail = map.locator(".d-branch-detail");
  const node = (label: string) => tree.getByRole("button", { name: new RegExp(label, "u") });
  const btn = (name: string) => detail.getByRole("button", { name, exact: true });
  const close = async () => {
    await page.keyboard.press("Escape");
    await expect(map).toHaveCount(0);
  };
  await trigger.click();
  await expect(map).toContainText("아직 방에서 만든 워크트리가 없어요");
  await close();
  await expect(trigger).toBeFocused();
  const first = page.locator(".d-recap").filter({ hasText: "하루 한 번만 알림" });
  const other = page.locator(".d-recap").filter({ hasText: "알림 색상 구분" });
  await open("중복 알림을 없애 줘. 여러 단계로 확인해 줘.");
  await expect(first).toContainText("완료", { timeout: 40000 });
  await open("읽지 않은 알림 색상을 바꿔 줘.");
  await expect(other).toContainText("완료", { timeout: 40000 });
  await expect(first).toContainText("안 읽음 7");
  await expect(first).toContainText("읽은 알림이 또 뜨는 문제를 고쳤어요.");
  await expect(first).not.toContainText("보고 원문 끝");
  await expect(page.locator(".d-return-count")).toContainText("내 차례 2건");
  await fit(1440, 940);
  await screenshot("catch-stream");
  const chat = page.locator(".d-room .d-talk-scroll");
  const marker = chat.getByRole("group", { name: "안 읽은 대화부터" });
  const links = page.locator(".d-room .d-read-links");
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(marker).toContainText("안 읽음 · 7개");
  await expect(marker).toContainText("시험 통과");
  await expect(marker).toContainText("내 차례 1건");
  await expect(marker).not.toContainText("보고 원문 끝");
  const atStart = async () => {
    await expect
      .poll(() =>
        marker.evaluate((e) =>
          Math.round(
            e.getBoundingClientRect().top -
              e.closest(".d-talk-scroll")!.getBoundingClientRect().top,
          ),
        ),
      )
      .toBeLessThanOrEqual(12);
    await expect.poll(() => chat.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
    await expect
      .poll(() => chat.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop))
      .toBeGreaterThan(80);
  };
  await atStart();
  console.log(
    "PASS unopened rooms summarize results, land at the first unread message and preserve open questions",
  );
  for (const [w, h] of [
    [1440, 940],
    [768, 960],
    [360, 780],
    [360, 530],
  ] as const) {
    await fit(w, h);
    await links.getByRole("button", { name: "안 읽은 시작점" }).click();
    await expect(marker).toBeFocused();
    await atStart();
    await screenshot("catch-" + w + "x" + h);
  }
  await marker.getByRole("button", { name: /중복 표시 방지/u }).click();
  await expect(detail.getByRole("heading")).toHaveText("읽은 알림 중복 표시 방지");
  await close();
  await atStart();
  await fit(1440, 940);
  await home();
  await expect(first).toContainText("안 읽음");
  await fit(1440, 610);
  await first.click();
  await atStart();
  await chat.evaluate((e) => (e.scrollTop += 130));
  await homeAfterPartialRead();
  await first.click();
  await expect(marker).not.toContainText("7개");
  await marker.getByRole("button", { name: /최신으로/u }).click();
  await expect(marker).toHaveCount(0);
  await expect
    .poll(() => chat.evaluate((e) => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight)))
    .toBeLessThan(12);
  await home();
  await fit(1440, 940);
  await page.reload();
  await expect(other).toContainText("안 읽음");
  await expect(first).toHaveCount(0);
  await expect(page.locator(".d-return-count")).toContainText("내 차례 2건");
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).some(
        (k) => k.startsWith("naru.stream.read.") && localStorage.getItem(k)?.includes("알림"),
      ),
    ),
  ).toBe(false);
  await page.getByRole("button", { name: "알림 색상 구분 소식 읽음" }).click();
  await expect(other).toHaveCount(0);
  await expect(page.locator(".d-return-count")).toContainText("내 차례 2건");
  await expect(page.locator(".d-card")).toHaveCount(2);
  async function homeAfterPartialRead() {
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(localStorage).some(
            (k) => k.startsWith("naru.stream.read.") && localStorage.getItem(k)?.includes("done"),
          ),
        ),
      )
      .toBe(true);
    await home();
    await expect(first).toContainText(/안 읽음 [1-6]/u);
  }
  console.log(
    "PASS keyboard, mobile and dynamic height, room-scoped reading after reload with no approval or stored text",
  );
  await trigger.click();
  const chosen = node("중복 표시 방지");
  const kept = node("알림 색상 변경");
  await expect(chosen).toContainText("완료 · 보관");
  await expect(kept).toContainText("완료 · 보관");
  await expect(tree).toContainText("2개 분기");
  const source = await chosen.locator("code").innerText();
  const sibling = await kept.locator("code").innerText();
  const selectedHead = git("rev-parse", "refs/heads/" + source);
  const siblingHead = git("rev-parse", "refs/heads/" + sibling);
  expect(selectedHead).not.toEqual(siblingHead);
  await chosen.focus();
  await page.keyboard.press("Space");
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  await expect(detail).toContainText("파일 6개 겹침");
  await detail.getByRole("button", { name: /파일 6개 겹침/u }).click();
  await expect(kept).toHaveAttribute("aria-pressed", "true");
  await chosen.click();
  await expect(detail).toContainText("정확성·의도 검토 통과");
  for (const [w, h] of [
    [1440, 940],
    [768, 960],
    [360, 780],
    [360, 530],
  ] as const) {
    await fit(w, h);
    await screenshot("map-" + w + "x" + h);
  }
  expect(changes).toEqual([]);
  expect(target()).toEqual(main);
  await chosen.click();
  await expect(detail).toBeFocused();
  await btn("합치기 준비").click();
  await expect(btn("합치기")).toBeEnabled({ timeout: 25000 });
  await expect(chosen).toContainText("총괄 허락");
  await expect(kept).toContainText("완료 · 보관");
  await btn("합치기").focus();
  await page.keyboard.press("Enter");
  await expect(btn("main에 합치기")).toBeVisible();
  await expect(btn("취소")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(btn("main에 합치기")).toHaveCount(0);
  await btn("합치기").click();
  await kept.click();
  await expect(btn("main에 합치기")).toHaveCount(0);
  await chosen.click();
  await expect(btn("합치기")).toBeVisible();
  await expect(btn("main에 합치기")).toHaveCount(0);
  await btn("변경 보기").click();
  const changesBox = page.getByRole("tabpanel", { name: "변경" }).locator(".d-change-box").first();
  await expect(changesBox).toContainText("중복 표시 방지");
  await changesBox.getByRole("button", { name: /워크트리 지도/u }).click();
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  expect(changes).toEqual(["prepare"]);
  expect(target()).toEqual(main);
  await fit(1440, 940);
  await btn("합치기").click();
  await screenshot("map-confirm");
  await btn("main에 합치기").focus();
  await page.keyboard.press("Enter");
  await expect(map.getByRole("status")).toContainText("선택한 커밋을 합쳤어요.");
  await expect(chosen).toContainText("합침");
  await expect(kept).toContainText("완료 · 보관");
  await expect(detail).toContainText("기준 브랜치에 합쳤어요.");
  expect(changes).toEqual(["prepare", "merge"]);
  expect(git("rev-parse", "HEAD^1")).toEqual(main);
  expect(git("rev-parse", "HEAD^2")).toEqual(selectedHead);
  expect(git("rev-parse", "refs/heads/" + sibling)).toEqual(siblingHead);
  expect(git("rev-list", "--count", "HEAD.." + siblingHead)).toBe("1");
  expect(git("status", "--porcelain")).toBe("");
  await kept.click();
  await expect(detail).toContainText("기준에 2커밋");
  await expect(detail).toContainText("같은 파일 6개가 바뀌었어요.");
  await screenshot("map-kept");
  await close();
  await home();
  await page.reload();
  await trigger.click();
  await expect(chosen).toContainText("합침");
  await expect(kept).toContainText("완료 · 보관");
  await close();
  console.log(
    "PASS real overlap, cancellation, lead OK without a merge, exact two parents, unselected checkout preserved after reload",
  );
  const endpoint = "**/api/agent/projects/*/branches";
  await page.route(endpoint, (r) => r.fulfill({ status: 503, json: { code: "UNAVAILABLE" } }), {
    times: 1,
  });
  await trigger.click();
  await expect(map.getByRole("alert")).toContainText("기준 브랜치를 확인하지 못했어요");
  await map.getByRole("button", { name: "새로고침" }).click();
  await expect(kept).toContainText("완료 · 보관");
  expect(changes).toEqual(["prepare", "merge"]);
  console.log("PASS retry after simulated read failure");
  await close();
  const afterFirst = target();
  await open("주간 알림 묶음을 따로 보관해 줘.");
  const weekly = page.locator(".d-recap").filter({ hasText: "주간 알림" });
  await expect(weekly).toContainText("완료", { timeout: 40000 });
  await weekly.click();
  await page.getByRole("button", { name: "끝내기", exact: true }).click();
  const end = page.getByRole("dialog", { name: "이 일 끝내기" });
  await expect(end).toContainText("별도 워크트리로 보관해요");
  await end.getByRole("button", { name: /^끝내기$|^끝내고 /u }).click();
  const finished = page.getByRole("dialog", { name: "끝냈어요" });
  await expect(finished).toContainText("워크트리에 보관했어요", { timeout: 30000 });
  await finished.getByRole("button", { name: "확인", exact: true }).click();
  await home();
  await trigger.click();
  const archived = node("주간 알림 묶음");
  await expect(archived).toContainText("방 종료 · 보관");
  await archived.click();
  const archiveHead = git(
    "rev-parse",
    "refs/heads/" + (await archived.locator("code").innerText()),
  );
  await expect(detail).toContainText("방을 다시 열지 않고");
  await screenshot("map-archived");
  await btn("합치기 준비").click();
  await expect(btn("합치기")).toBeVisible({ timeout: 20000 });
  expect(target()).toBe(afterFirst);
  await btn("합치기").click();
  await btn("main에 합치기").click();
  await expect(archived).toContainText("합침");
  expect(git("rev-parse", "HEAD^2")).toBe(archiveHead);
  expect(git("rev-list", "--count", "HEAD.." + siblingHead)).toBe("1");
  expect(changes).toEqual(["prepare", "merge", "prepare", "merge"]);
  console.log(
    "PASS room completion preserves the checkout, archived selection merges only on confirmation",
  );
  await close();
  // Stack a second fixture tip on the already integrated archive without touching its parent.
  const archiveDir = git("worktree", "list", "--porcelain")
    .split("\n\n")
    .find((entry) => entry.includes("HEAD " + archiveHead))
    ?.split("\n")[0]
    ?.slice("worktree ".length);
  if (!archiveDir) throw new Error("Missing archived checkout");
  const afterArchive = target();
  git("-C", archiveDir, "merge", "--no-ff", "--no-edit", "--quiet", "-X", "theirs", siblingHead);
  await trigger.click();
  await archived.click();
  await expect(archived).toContainText("다른 분기 1개 포함");
  await expect(kept).toContainText("선택한 분기에 포함");
  await expect(detail).toContainText("함께 반영돼요");
  await expect(btn("합치기 준비")).toHaveCount(0);
  await screenshot("map-included");
  await detail.locator(".d-included button").click();
  await expect(kept).toHaveAttribute("aria-pressed", "true");
  expect(target()).toBe(afterArchive);
  await close();
  console.log("PASS another branch tip in the selected history is called out, no stale approval");
  const long = "긴이름" + "verylongname".repeat(10);
  await page.route(
    "**/api/agent/room-worktrees",
    async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { branches: object[] };
      await route.fulfill({
        response: res,
        json: {
          branches: body.branches.map((b) => ({
            ...b,
            title: long,
            branch: long,
            roomTitle: long,
          })),
        },
      });
    },
    { times: 1 },
  );
  await trigger.click();
  await expect(detail.getByRole("heading")).toHaveText(long);
  for (const [width, height] of [
    [768, 760],
    [360, 530],
  ] as const) {
    await fit(width, height);
    for (const area of [map, tree, detail]) {
      await expect.poll(() => area.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThan(2);
    }
  }
  await close();
  console.log("PASS double Enter cancels, changing branches clears confirmation, long names wrap");
}
