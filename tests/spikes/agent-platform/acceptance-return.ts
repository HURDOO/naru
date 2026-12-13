/**
 * AP-T39. After NARU_APP_BASE_PATH=/ pnpm build, run with Node 24:
 * node --import tsx tests/spikes/agent-platform/acceptance-return.ts
 * Use --now for the AP-T40 room summary, document, changes and detailed evidence.
 * Use --reading for the real, paged long conversation and tab changes.
 * Use --map for the AP-T41 unread boundary and human-selected merge of overlapping branches.
 * Use --holds for a lead hold alongside an exhausted agent message allowance.
 * Disposable Host, server, browser profile and Git repository. No real model or public listener.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { startNaruStack } from "./naru-stack.js";

const out = join(process.cwd(), ".local", "validation");
mkdirSync(out, { recursive: true });
const recovery = process.argv.includes("--recovery");
const holds = process.argv.includes("--holds");
const map = process.argv.includes("--map");
const reading = process.argv.includes("--reading");
const now = reading || holds || map || process.argv.includes("--now");
const stack = await startNaruStack({
  stallMinutes: recovery ? 1 : 10,
  sdkSource:
    "export * from " + JSON.stringify(new URL("./return-sdk.ts", import.meta.url).href) + ";",
});
const browser = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch(async (error) => {
    await stack.stop();
    throw error;
  });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(12_000);
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.name));
const screenshot = async (name: string) => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await page.screenshot({
    path: join(out, (now ? "now-" : "return-") + name + ".png"),
    animations: "disabled",
  });
};
const rail = page.locator(".d-rail");
const home = async () => rail.getByRole("button", { name: /줄기/ }).click();
const projectName = now ? "알림 센터" : "점심 투표";
const project = async () => rail.getByRole("button", { name: projectName }).click();
const byName = (name: string) => page.getByRole("button", { name, exact: true });
const open = async (text: string) => {
  const composer = page.locator("#newroom-page");
  await composer.fill(text);
  await composer.press("Enter");
  await expect(page.locator(".d-room-layout")).toBeVisible({ timeout: 20000 });
  await home();
};
const getText = async () =>
  page
    .locator(".d-stream")
    .innerText()
    .catch(() => "");
async function fit(width: number, height: number) {
  await page.setViewportSize({ width, height });
  if (await page.locator(".d-room-layout").count()) {
    await expect(page.locator(".d[data-view=room]")).toHaveCount(1);
    await expect
      .poll(() => page.locator(".d[data-view=room]").getAttribute("data-phone"))
      .toBe(width <= 760 ? "true" : null);
  } else
    await expect(page.locator(".d-stream")).toHaveAttribute(
      "data-mode",
      width <= 760 ? "phone" : "page",
    );
  await expect
    .poll(() =>
      page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll<HTMLElement>(
            ".d-stream-list,.d-card,.d-sheet,.d-new-box,.d-return,.d-work-body,.d-brief,.d-room-head,.d-tabs,.d-doc,.d-change-box,.d-merge,.d-req-more,.d-map,.d-map-grid,.d-branches,.d-branch-detail,.d-recap,.d-catch,.d-read-links,.d-branch-name",
          ),
        ]
          .filter((node) => node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.className),
      ),
    )
    .toEqual([]);
}
try {
  const cwd = join(realpathSync(stack.projectRoot), "votes");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "README.md"), "# Votes\n");
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, {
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
    });
  git("init", "--quiet", "--initial-branch=main");
  git("add", "README.md");
  git("commit", "--quiet", "-m", "initial");
  await page.goto(stack.origin + "/?ui=d");
  await byName("비밀번호로 로그인").click();
  await page.getByLabel("Naru 비밀번호").fill(stack.password);
  await byName("작업공간 열기").click();
  await page.getByLabel("서버 절대 경로").fill(cwd);
  await page.getByLabel(/표시 이름/).fill(projectName);
  await byName("연결하기").click();
  await expect(page.locator(".d-return")).toContainText("기다리는 요청 없음", { timeout: 15000 });
  if (now) {
    const { checkNow, checkHolds } = await import("./acceptance-now.js");
    if (reading) {
      const { checkReading } = await import("./acceptance-reading.js");
      await checkReading({ page, open, fit, screenshot, home });
    } else if (map) {
      const { checkMap } = await import("./acceptance-map.js");
      await checkMap({
        page,
        open,
        project,
        fit,
        screenshot,
        home,
        git: (...args) =>
          git(...args)
            .toString()
            .trim(),
      });
    } else if (holds) await checkHolds({ page, open, project, fit, screenshot }, home);
    else await checkNow({ page, open, project, fit, screenshot });
    expect(errors).toEqual([]);
  } else await checkReturn();
} catch (error) {
  await recordFailure();
  throw error;
} finally {
  await browser.close();
  await stack.stop();
}

async function checkReturn() {
  await screenshot("empty");
  await project();
  await byName("기준 정하기").click();
  await page.locator("#project-guidance").fill("설치 예시는 pnpm");
  await byName("저장").click();
  await expect(page.locator(".d-guide")).toContainText("1판");
  await screenshot("guidance");
  await home();
  console.log("PASS onboarding and project preference");
  await open("같은 사람이 여러 번 투표하지 못하게 해 줘.");
  await expect(page.locator(".d-card")).toHaveCount(2, { timeout: 30000 });
  const hot = page.locator(".d-card").first();
  await expect(hot).toContainText("긴급");
  await expect(page.locator(".d-history")).toContainText("예시 12표가 모두 집계됐어요.");
  await screenshot("urgent");
  await hot.getByRole("button", { name: "이전 버전으로 복구했어요" }).click();
  await expect(page.locator(".d-card")).toHaveCount(1);
  console.log("PASS urgent intervention remains individually actionable");
  await open("결과 그래프는 두 안을 보고 고를게.");
  await expect(page.locator(".d-dr")).toHaveCount(2, { timeout: 45000 });
  await expect
    .poll(
      () =>
        page
          .locator(".d-pv")
          .evaluateAll((nodes) => nodes.map((node) => (node as HTMLImageElement).naturalWidth > 0)),
      { timeout: 10000 },
    )
    .toEqual([true, true]);
  await expect(page.locator(".d-card")).toHaveCount(2);
  for (const [width, height] of [
    [1440, 940],
    [768, 960],
    [360, 780],
    [360, 530],
  ] as const) {
    await fit(width, height);
    await screenshot(width + "x" + height);
  }
  if (recovery) {
    const preview = async () =>
      (
        (await page.request.get(stack.origin + "/api/agent/previews").then((r) => r.json())) as {
          previews: {
            processId: string;
            port: number;
            state: string;
            autoRestart?: { samePort: boolean };
          }[];
        }
      ).previews[0]!;
    const original = await preview();
    expect(original.state).toBe("running");
    const addr = "http://127.0.0.1:" + original.port;
    const before = await page.request.get(addr).then((r) => r.text());
    expect(before).toContain("오늘의 점심");
    const stopped = await page.request.post(addr + "/fixture-close");
    expect(await stopped.text()).toBe("ok");
    await expect
      .poll(
        async () => {
          const current = await preview();
          return (
            current.processId !== original.processId &&
            current.autoRestart?.samePort &&
            current.state === "running"
          );
        },
        { timeout: 65000, intervals: [500, 1500, 3000] },
      )
      .toBe(true);
    expect((await preview()).port).toBe(original.port);
    expect(await page.request.get(addr).then((r) => r.text())).toBe(before);
    await expect(page.locator(".d-history")).toContainText("기존 포트", { timeout: 15000 });
    await screenshot("restored");
    console.log(
      "PASS the preview process actually exited, resumed on the same port, and served the same page",
    );
    await fit(1440, 940);
    await expect(page.locator(".d-history")).toContainText("빈 투표와 동점까지 확인했어요.", {
      timeout: 135000,
    });
    const show = page.getByRole("button", { name: /기록 .*건 모두 보기/ });
    if (await show.isVisible()) await show.click();
    await expect(page.locator(".d-history")).toContainText("진행 재개");
    await expect(page.locator(".d-card")).toHaveCount(2);
    await screenshot("resumed");
    console.log(
      "PASS a real timer woke the idle worker and new test evidence arrived with two open decisions",
    );
  }
  await fit(360, 780);
  const second = page.locator(".d-dr").nth(1);
  await second.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  expect(
    await second.evaluate((el) => {
      const s = getComputedStyle(el);
      return (
        (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none"
      );
    }),
  ).toBe(true);
  await screenshot("keyboard");
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button", { name: "메뉴판 순서 선택" })).toBeVisible();
  await screenshot("sheet");
  await sheet.getByRole("button", { name: "득표순 보기" }).click();
  await fit(360, 530);
  await sheet.getByRole("textbox").fill("공동 1위는 같은 순위로 보여 줘.");
  await sheet.getByRole("button", { name: "득표순 선택" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".d-dr")).toHaveCount(0);
  console.log("PASS 1440, 768, 360, reduced height and earlier picture selection");
  await fit(1440, 900);
  const questions = async () =>
    (await page.request.get(stack.origin + "/api/agent/rooms").then((r) => r.json())) as {
      rooms: {
        handoffs: {
          status: string;
          kind: string;
          payload: { options: { draftId?: string }[] };
          resolution: {
            decision: string;
            seenDraftId: string;
            chosenDraftId: string;
            seenRound: number;
          } | null;
        }[];
      }[];
    };
  const resolved = (await questions()).rooms
    .flatMap((r) => r.handoffs)
    .find((h) => h.kind === "product-decision")!;
  expect(resolved.resolution?.chosenDraftId).toBe(resolved.payload.options[0]?.draftId);
  expect(resolved.resolution?.seenDraftId).toBe(resolved.payload.options[1]?.draftId);
  expect(resolved.resolution?.decision).toContain("공동 1위");
  expect(resolved.resolution?.seenRound).toBe(1);
  await expect(page.locator(".d-history")).toContainText("답변 확인", { timeout: 25000 });
  await expect(page.locator(".d-history")).toContainText("공동 1위");
  await expect(page.locator(".d-stream")).toContainText("3판을 만들었어요.", { timeout: 35000 });
  const work = (await page.request
    .get(stack.origin + "/api/agent/previews")
    .then((r) => r.json())) as { previews: { port: number }[] };
  const resultPage = await context.newPage();
  await resultPage.goto("http://127.0.0.1:" + work.previews[0]!.port);
  const contents = await resultPage.locator("body").innerText();
  expect(contents).toContain("공동 1위");
  expect(contents).toContain("6표");
  expect(contents).not.toContain("50%");
  expect(contents.indexOf("김치찌개")).toBeLessThan(contents.indexOf("돈가스"));
  await resultPage.screenshot({ path: join(out, "return-picked.png") });
  await resultPage.close();
  await screenshot("receipt");
  const showAll = page.getByRole("button", { name: /기록 .*건 모두 보기/ });
  if (await showAll.isVisible()) await showAll.click();
  await byName("기록만 읽음").click();
  await expect(page.locator(".d-proof")).toContainText("2표로 집계됨");
  console.log("PASS actual worker status lookup, saved answer and explicit reading");
  const review = page.locator(".d-card").filter({ hasText: "2표로 집계됨" });
  await review.locator(".d-inp").fill("예전 선택에 덧붙일 말");
  const next = await context.newPage();
  await next.goto(stack.origin + "/?ui=d");
  await expect(next.locator(".app-shell")).toHaveAttribute("data-surface-role", "observer");
  await next.locator(".d-ch-title").filter({ hasText: "한 사람 한 표" }).first().click();
  const words = next.locator(".d-say-box textarea");
  await words.fill("선택지 수정");
  await words.press("Enter");
  await expect(next.locator(".app-shell")).toHaveAttribute("data-surface-role", "controller");
  await expect(page.locator(".app-shell")).toHaveAttribute("data-surface-role", "observer");
  await expect(review.locator(".d-recheck")).toContainText("팀 계정과 초대 코드 모두 확인", {
    timeout: 30000,
  });
  await expect(review.locator(".d-recheck")).toContainText("브라우저당 한 표 제외");
  await expect(review.locator(".d-inp")).toHaveCount(0);
  await screenshot("changed");
  await review.getByText("바뀐 내용 확인하고 답하기").click();
  await expect(review.locator(".d-inp")).toHaveValue("");
  await expect(review.getByRole("button", { name: "팀 계정으로 확인", exact: true })).toBeVisible();
  expect(
    (await questions()).rooms.flatMap((r) => r.handoffs).find((h) => h.kind === "design-deviation")
      ?.status,
  ).toBe("open");
  await next.close();
  console.log("PASS single-controller handoff, changed question and isolation of the old draft");
  await stack.restartServer();
  await page.reload();
  await page
    .locator(".d-return")
    .or(byName("비밀번호로 로그인"))
    .first()
    .waitFor({ timeout: 15000 });
  if (await byName("비밀번호로 로그인").isVisible()) {
    await byName("비밀번호로 로그인").click();
    await page.getByLabel("Naru 비밀번호").fill(stack.password);
    await byName("작업공간 열기").click();
    console.log("Reauthenticated after standalone server restart");
  }
  await expect(page.locator(".d-proof")).toContainText("2표로 집계됨", { timeout: 20000 });
  await expect(page.locator(".d-dr")).toHaveCount(0);
  await screenshot("reconnected");
  await project();
  await byName("수정").click();
  await byName("기준 철회").click();
  await expect(byName("기준 정하기")).toBeVisible();
  expect(errors).toEqual([]);
  console.log("PASS persisted decision, comment, restart and preference withdrawal");
}
async function recordFailure() {
  const body = await getText();
  console.log("stage", {
    loggedIn: await rail.count(),
    cards: await page.locator(".d-card").count(),
    notice: await page.locator(".d-notice").count(),
    refusal: body.match(/fixture: [\w ]+/u)?.[0],
    errors,
  });
  if ((await rail.count()) || (await byName("비밀번호로 로그인").isVisible()))
    await screenshot("failure");
  console.log(
    "headings",
    await page
      .getByRole("heading")
      .allInnerTexts()
      .then((all) => all.map((t) => t.slice(0, 55)).slice(0, 4)),
  );
}
