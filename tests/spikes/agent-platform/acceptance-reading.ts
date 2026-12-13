/** Real server and socket, hundreds of replies, one bookmark, multiple visits. */
import { expect } from "@playwright/test";
import type { checkNow } from "./acceptance-now.js";

export async function checkReading({
  page,
  open,
  fit,
  screenshot,
  home,
}: Omit<Parameters<typeof checkNow>[0], "project"> & { home: () => Promise<void> }) {
  let pages = 0;
  const writes: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.endsWith("/next") && path.includes("/talk/")) pages++;
    if (r.method() === "POST" && /\/(merge|resolve|answer|prepare)$/u.test(path))
      writes.push(r.method());
  });
  await open("거래 내역 이어 읽기");
  const row = page.locator(".d-recap").filter({ hasText: "거래 내역 계산" });
  await expect(row).toContainText("금액을 확인할 준비가 됐어요.", { timeout: 30000 });
  await row.click();
  const list = page.locator(".d-room .d-talk-scroll");
  const marker = list.locator(".d-catch");
  const body = list.locator("[data-read-talk]");
  const input = page.locator(".d-room .d-say-box textarea");
  const mark = async () =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith("naru.stream.read."));
      return key ? localStorage.getItem(key) : null;
    });
  await marker.getByRole("button", { name: /최신으로/ }).click();
  const initial = await mark();
  expect(initial).toBeTruthy();
  await fit(360, 780);
  await input.fill("모든 항목 확인 부탁해.");
  await input.press("Enter");
  await page.locator(".d-brief-trigger").click();
  await expect(page.locator(".d-brief")).toContainText("517건의 합계가 맞아요.", {
    timeout: 60000,
  });
  await expect(list).not.toContainText("순서대로 확인 중 · 1번");
  expect(await mark()).toBe(initial);
  await page.route(
    /\/api\/agent\/talk\/[^/]+\/next\?/u,
    (route) => route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } }),
    { times: 1 },
  );
  await page.keyboard.press("Escape");
  const gap = list.locator(".d-talk-gap");
  await expect(gap).toBeInViewport({ timeout: 15000 });
  await expect(gap).toContainText("앞선 대화를 읽지 못했어요.");
  await expect(marker).toHaveCount(0);
  await list.evaluate((e) => (e.scrollTop = e.scrollHeight));
  await page.waitForTimeout(1000);
  expect(await mark()).toBe(initial);
  await page.getByRole("button", { name: "안 읽은 시작점" }).click();
  await expect(gap).toBeFocused();
  await gap.getByRole("button", { name: "다시 시도" }).click();
  await expect(marker).toContainText("517건의 합계가 맞아요.", { timeout: 15000 });
  await expect(marker).toContainText("개 이상");
  await expect(marker.locator("xpath=following-sibling::*[1]")).toContainText(
    "순서대로 확인 중 · 1번",
  );
  await expect
    .poll(() =>
      marker.evaluate((e) =>
        Math.round(
          e.getBoundingClientRect().top - e.closest(".d-talk-scroll")!.getBoundingClientRect().top,
        ),
      ),
    )
    .toBeLessThanOrEqual(12);
  await expect(list.locator(".d-talk-gap")).toBeVisible();
  await screenshot("catch-long");
  await list.getByRole("button", { name: "이어서 보기" }).click();
  await expect(list.locator(".d-talk-gap")).toHaveCount(0);
  await expect(marker).toContainText("517개");
  await expect(body).toHaveCount(518);
  expect(
    new Set(
      await body.evaluateAll((elements) => elements.map((e) => e.getAttribute("data-read-talk"))),
    ).size,
  ).toBe(518);
  expect(pages).toBe(3);
  console.log(
    "PASS 517 real replies behind an overlay, first unread outside 400, paged continuation, no duplicates",
  );
  const links = page.locator(".d-room .d-read-links");
  await links.getByRole("button", { name: /최신으로/ }).click();
  await expect(marker).toHaveCount(0);
  await expect.poll(mark).not.toBe(initial);
  await list.evaluate((e) => (e.scrollTop -= 1600));
  await expect(links).toBeVisible();
  const scroll = () => list.evaluate((e) => e.scrollTop);
  const before = await scroll();
  await input.fill("추가 확인 한 번만.");
  await input.press("Enter");
  await expect(list).toContainText("마지막 금액도 일치해요.", { timeout: 20000 });
  expect(Math.abs((await scroll()) - before)).toBeLessThan(15);
  await expect(links.getByRole("button", { name: "안 읽은 시작점" })).toBeVisible();
  await fit(1440, 940);
  await home();
  await expect(row).toContainText("안 읽음 1", { timeout: 15000 });
  // Playwright normally forces every page to report focus, even with another tab active.
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const old = await mark();
  await row.click();
  await expect(marker).toContainText("안 읽음 · 1개");
  await expect(list.getByText("마지막 금액도 일치해요.", { exact: true })).toHaveCount(1);
  const page2 = await page.context().newPage();
  await page2.bringToFront();
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
  await page.waitForTimeout(1100);
  expect(await mark()).toBe(old);
  await page2.close();
  await page.bringToFront();
  await session.detach();
  await expect.poll(mark, { timeout: 5000 }).not.toBe(old);
  await home();
  await expect(row).toHaveCount(0);
  expect(writes).toEqual([]);
  console.log(
    "PASS new messages do not pull a reader down, background tab keeps bookmark, visible bottom advances it",
  );
}
