import { writeFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

interface Harness {
  readonly origin: string;
  readonly previewOrigins: readonly string[];
  readonly cookie: { readonly name: string; readonly value: string };
  readonly devUrl: string;
  readonly otherDevUrl: string;
  /** A server whose own policy refuses every frame (AP-D085). */
  readonly closedDevUrl: string;
  readonly labelFile: string;
}

interface SeenRequest {
  readonly url: string;
  readonly host: string;
  readonly cookie: string;
  readonly assertion: boolean;
}

const control = process.env.NARU_PREVIEW_E2E_CONTROL ?? "http://127.0.0.1:4886";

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

function previewFrame(page: Page) {
  return page.frameLocator(".browser-pane iframe.preview-frame");
}

test("a browser Pane shows a development server through the preview entrance", async ({
  page,
  request,
}) => {
  const info = await harness(request);
  await signIn(page, info);
  await page.setViewportSize({ width: 1440, height: 900 });
  const loaded = await page.goto(`${info.origin}/`);

  // The page may frame exactly its preview origins; API answers do not carry that list.
  const pagePolicy = loaded?.headers()["content-security-policy"] ?? "";
  expect(pagePolicy).toContain(`frame-src ${info.previewOrigins.join(" ")}`);
  expect(pagePolicy).toContain("frame-ancestors 'none'");
  const api = await page.evaluate(async () => {
    const response = await fetch("/api/session");
    return { status: response.status, policy: response.headers.get("content-security-policy") };
  });
  expect(api.status).toBe(200);
  expect(api.policy).toContain("script-src 'self'");
  expect(api.policy).not.toContain("frame-src");
  // A browser that kept the page takes the policy of the "not modified" answer. This browser
  // keeps nothing from a fixture certificate, so the answer is asked for by hand, with the
  // Cache-Control of a reload (a script's own conditional request would say no-cache).
  const validators: Record<string, string> = { "Cache-Control": "max-age=0" };
  const kept = loaded?.headers() ?? {};
  if (kept.etag !== undefined) validators["If-None-Match"] = kept.etag;
  if (kept["last-modified"] !== undefined) validators["If-Modified-Since"] = kept["last-modified"];
  const revalidated = await page.evaluate(async (headers) => {
    const response = await fetch("/", { cache: "no-store", headers });
    return { status: response.status, policy: response.headers.get("content-security-policy") };
  }, validators);
  expect(revalidated).toEqual({ status: 304, policy: pagePolicy });

  const pane = page.locator(".browser-pane");
  const frame = previewFrame(page);
  await expect(frame.locator("#label")).toHaveText("first");

  // Isolation: the frame is credentialless and sandboxed, on a preview origin.
  const attributes = await pane.locator("iframe.preview-frame").evaluate((element) => ({
    credentialless: (element as HTMLIFrameElement & { credentialless: boolean }).credentialless,
    sandbox: element.getAttribute("sandbox"),
    origin: new URL((element as HTMLIFrameElement).src).origin,
  }));
  expect(attributes.credentialless).toBe(true);
  expect(attributes.sandbox).toBe("allow-scripts allow-same-origin allow-forms");
  expect(info.previewOrigins).toContain(attributes.origin);

  // The previewed page keeps its own cookie, and Naru's page never sees it.
  await expect(frame.locator("#cookie")).toHaveText("preview_app=1");
  expect(await page.evaluate(() => document.cookie)).not.toContain("preview_app");

  // The development server saw its own address and nothing of the Gateway.
  const seen = (await (await request.get(`${control}/seen`)).json()) as SeenRequest[];
  expect(seen.length).toBeGreaterThan(2);
  for (const entry of seen) {
    expect(entry.host).toBe(new URL(info.devUrl).host);
    expect(entry.assertion).toBe(false);
    expect(entry.cookie).not.toContain(info.cookie.name);
    expect(entry.cookie).not.toContain(info.cookie.value);
  }

  // The previewed page asked the canonical entrance for the session; the Gateway refused it.
  await expect(frame.locator("#canonical")).not.toHaveText("");
  const log = (await (await request.get(`${control}/gateway-log`)).json()) as {
    event: string;
    code?: string;
  }[];
  expect(
    log.some((record) => record.event === "auth.request-denied" && record.code === "ORIGIN_DENIED"),
  ).toBe(true);

  // Hot module replacement arrives over the relayed WebSocket.
  await writeFile(info.labelFile, 'export const label = "second";\n');
  await expect(frame.locator("#label")).toHaveText("second");
  await expect(frame.locator("#hot")).toHaveText("hot");

  // A form of the previewed page posts with that server's own Origin.
  await frame.locator("#submit").click();
  await expect(frame.locator("#echo")).toHaveText(`posted from ${new URL(info.devUrl).origin}`);

  await page.screenshot({ path: "test-results/preview-1440.png" });
});

test("the address bar opens another server, keeps it, and refuses what is not local", async ({
  page,
  request,
}) => {
  const info = await harness(request);
  await signIn(page, info);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${info.origin}/`);
  const pane = page.locator(".browser-pane");
  const frame = previewFrame(page);
  await expect(frame.locator("#label")).toBeVisible();

  // Keyboard only: focus the address, type, Enter.
  const address = pane.getByLabel("Browser 주소");
  await address.focus();
  await expect(address).toBeFocused();
  await address.fill(new URL(info.otherDevUrl).host);
  await page.keyboard.press("Enter");
  await expect(frame.locator("#label")).toHaveText("second server");
  await expect(pane.getByRole("link", { name: "Browser 새 탭으로 열기" })).toHaveAttribute(
    "href",
    info.otherDevUrl,
  );

  // Reload enters again with a new ticket and stays on the address.
  await pane.getByRole("button", { name: "Browser 새로 고침" }).click();
  await expect(frame.locator("#label")).toHaveText("second server");

  // The address is the Pane's, so it is there after the page loads again.
  await page.reload();
  await expect(previewFrame(page).locator("#label")).toHaveText("second server");
  await expect(page.locator(".browser-pane").getByLabel("Browser 주소")).toHaveValue(
    new URL(info.otherDevUrl).host,
  );

  // An address that is not a server on this computer stays out of the Pane.
  const again = page.locator(".browser-pane");
  await again.getByLabel("Browser 주소").fill("https://example.test/docs");
  await again.getByRole("button", { name: "열기" }).click();
  await expect(again.getByText("HTTPS 주소는 브라우저 Pane에 넣지 않습니다")).toBeVisible();
  await expect(again.locator("iframe")).toHaveCount(0);
  await expect(again.getByRole("link", { name: "새 탭으로 열기", exact: true })).toHaveAttribute(
    "href",
    "https://example.test/docs",
  );

  // Back to the development server for the next test.
  await again.getByLabel("Browser 주소").fill(info.devUrl);
  await again.getByRole("button", { name: "열기" }).click();
  await expect(previewFrame(page).locator("#label")).toBeVisible();
});

test("a tab keeps writing after another tab of the same browser opens Naru", async ({
  page,
  request,
}) => {
  const info = await harness(request);
  await signIn(page, info);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${info.origin}/`);
  await expect(previewFrame(page).locator("#label")).toBeVisible();

  // Loading Naru reads the Gateway session, and that read rotates the session's one CSRF token.
  const other = await page.context().newPage();
  await other.goto(`${info.origin}/`);
  await expect(previewFrame(other).locator("#label")).toBeVisible();
  await other.close();

  const writes: { readonly path: string; readonly status: number }[] = [];
  page.on("response", (response) => {
    if (response.request().method() !== "POST") return;
    writes.push({ path: new URL(response.url()).pathname, status: response.status() });
  });
  // Opening the preview again writes twice: Naru's preview slot, then the Gateway entry ticket.
  await page.locator(".browser-pane").getByRole("button", { name: "Browser 새로 고침" }).click();
  await expect
    .poll(() => writes.filter((write) => write.path === "/_gateway/preview/tickets"))
    .toEqual([{ path: "/_gateway/preview/tickets", status: 200 }]);
  // The first write still carried the old token; the Gateway refused it before Naru saw it.
  expect(writes.slice(0, 2)).toEqual([
    { path: "/api/previews", status: 403 },
    { path: "/api/previews", status: 200 },
  ]);
  await expect(previewFrame(page).locator("#label")).toBeVisible();
  await expect(page.locator(".browser-pane").getByText("요청을 처리하지 못했습니다")).toHaveCount(
    0,
  );
});

test("a preview origin lets nobody in without a ticket", async ({ page, request }) => {
  const info = await harness(request);
  await signIn(page, info);
  const previewOrigin = info.previewOrigins[0]!;

  // A tab on the preview origin carries the Gateway session cookie (ports share cookies), and
  // still gets nothing: that cookie is not a way in.
  const response = await page.goto(`${previewOrigin}/`);
  expect(response?.status()).toBe(401);
  await expect(page.getByText("미리보기 연결이 끝났습니다")).toBeVisible();
  expect((await page.goto(`${previewOrigin}/_gateway/session`))?.status()).toBe(404);
  expect(
    (await page.goto(`${previewOrigin}/_gateway/preview/enter?ticket=${"x".repeat(43)}`))?.status(),
  ).toBe(401);
});

test("a browser without isolated frames gets a reason and a new-tab link", async ({
  page,
  request,
}) => {
  const info = await harness(request);
  await signIn(page, info);
  await page.addInitScript(() => {
    delete (HTMLIFrameElement.prototype as { credentialless?: boolean }).credentialless;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${info.origin}/`);
  const pane = page.locator(".browser-pane");
  await expect(
    pane.getByText("이 브라우저는 미리보기를 Naru와 분리해 여는 기능이 없어"),
  ).toBeVisible();
  await expect(pane.locator("iframe")).toHaveCount(0);
  await expect(pane.getByRole("link", { name: "새 탭으로 열기", exact: true })).toHaveAttribute(
    "href",
    info.devUrl,
  );
});

test("a server that refuses frames gets a reason, and its slot opens in a new tab", async ({
  page,
  request,
}) => {
  const info = await harness(request);
  await signIn(page, info);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${info.origin}/`);
  const pane = page.locator(".browser-pane");
  await expect(previewFrame(page).locator("#label")).toBeVisible();

  // Opening it looks at its headers once: no frame showing the browser's "blocked" page.
  await pane.getByLabel("Browser 주소").fill(info.closedDevUrl);
  await pane.getByRole("button", { name: "열기", exact: true }).click();
  await expect(pane.getByText("다른 화면 안에 넣지 못하게 막아 두었습니다")).toBeVisible();
  await expect(pane.locator("iframe")).toHaveCount(0);

  // The new tab enters the same preview origin with a fresh ticket, at the top level, and has
  // no way back to Naru's page.
  const opened = page.context().waitForEvent("page");
  await pane.getByRole("button", { name: "새 탭으로 열기", exact: true }).click();
  const tab = await opened;
  await expect(tab.locator("#label")).toHaveText("closed server");
  expect(info.previewOrigins).toContain(new URL(tab.url()).origin);
  expect(await tab.evaluate(() => window.opener === null)).toBe(true);
  await tab.close();

  // Back to the development server for the next test.
  await pane.getByLabel("Browser 주소").fill(info.devUrl);
  await pane.getByRole("button", { name: "열기", exact: true }).click();
  await expect(previewFrame(page).locator("#label")).toBeVisible();
});

for (const viewport of [
  { width: 768, height: 1024 },
  { width: 360, height: 740 },
]) {
  test(`the browser Pane fits a ${viewport.width}px screen`, async ({ page, request }) => {
    const info = await harness(request);
    await signIn(page, info);
    await page.setViewportSize(viewport);
    await page.goto(`${info.origin}/`);
    const tab = page.getByRole("tab", { name: /Browser/ });
    if (await tab.isVisible()) await tab.click();
    const pane = page.locator(".browser-pane");
    await expect(previewFrame(page).locator("#label")).toBeVisible();
    await page.screenshot({ path: `test-results/preview-${viewport.width}.png` });

    const box = await pane.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    // Nothing of the page scrolls sideways, and the address stays usable.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    const address = await pane.getByLabel("Browser 주소").boundingBox();
    expect(address!.width).toBeGreaterThan(120);
  });
}
