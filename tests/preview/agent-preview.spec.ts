import { writeFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

interface Harness {
  readonly origin: string;
  readonly cookie: { readonly name: string; readonly value: string };
  readonly devUrl: string;
}

const control = process.env.NARU_PREVIEW_E2E_AGENT_CONTROL ?? "http://127.0.0.1:4896";

test.describe.configure({ mode: "serial" });

async function harness(request: APIRequestContext): Promise<Harness> {
  return (await (await request.get(`${control}/ready`)).json()) as Harness;
}

async function signIn(page: Page, info: Harness): Promise<void> {
  await page.context().addCookies([
    {
      name: info.cookie.name,
      value: info.cookie.value,
      url: info.origin,
      secure: true,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
}

test("the result screen shows the place to check right there", async ({ page, request }) => {
  const info = await harness(request);
  await signIn(page, info);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${info.origin}/`);
  await page.getByRole("button", { name: "결과 확인" }).first().click();

  const check = page.locator(".ag-result-check");
  await expect(check.getByRole("link", { name: info.devUrl })).toBeVisible();
  const here = check.getByRole("button", { name: "여기서 보기" });
  await here.focus();
  await page.keyboard.press("Enter");
  const frame = page.frameLocator(".ag-result-preview iframe.preview-frame");
  await expect(frame.locator("#label")).toBeVisible();
  await expect(check.getByRole("button", { name: "미리보기 닫기" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.screenshot({ path: "test-results/agent-result-1440.png" });

  await page.setViewportSize({ width: 360, height: 740 });
  await expect(frame.locator("#label")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: "test-results/agent-result-360.png" });

  await page.setViewportSize({ width: 1440, height: 900 });
  await check.getByRole("button", { name: "미리보기 닫기" }).click();
  await expect(page.locator(".ag-result-preview")).toHaveCount(0);
});

test("the check arrangement shows an attached address in its attachment place", async ({
  page,
  request,
}) => {
  const info = await harness(request);
  await signIn(page, info);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${info.origin}/`);
  await page.getByRole("button", { name: "작업공간", exact: true }).click();
  await page.getByRole("button", { name: /검색 화면을 만들어 줘/ }).click();

  const attachments = page.locator(".ws-check-attachments");
  await expect(attachments.getByRole("link", { name: /미리보기/ })).toHaveAttribute(
    "href",
    info.devUrl,
  );
  const here = attachments.getByRole("button", { name: "여기서 보기" });
  await here.focus();
  await page.keyboard.press("Enter");
  const frame = page.frameLocator(".ws-check-attachment-preview iframe.preview-frame");
  await expect(frame.locator("#label")).toBeVisible();
  await expect(attachments.getByRole("button", { name: "닫기" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.screenshot({ path: "test-results/agent-check-1440.png" });

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(frame.locator("#label")).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/agent-check-768.png" });
  // A phone shows one place at a time: the attachment place is a chip beside the agent's chat.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByRole("button", { name: "첨부", exact: true }).click();
  const phone = page.locator(".ws-check-attachments");
  const open = phone.getByRole("button", { name: "여기서 보기" });
  if (await open.isVisible()) await open.click();
  await expect(frame.locator("#label")).toBeVisible();
  await page.screenshot({ path: "test-results/agent-check-360.png" });
  await writeFile("test-results/agent-check-360.html", await page.content());
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
});
