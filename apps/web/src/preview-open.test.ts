// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { loopbackOf, openAddressInTab, opensThroughEntrance } from "./preview-open";
import type { PreviewApi } from "./PreviewFrame";

const ENTRY = "https://naru.example.test:8441/_entry?ticket=t";

function api(overrides: Partial<PreviewApi> = {}): PreviewApi {
  return {
    browserPreviewAvailable: () => true,
    openPreview: vi.fn().mockResolvedValue({ origin: "https://naru.example.test:8441" }),
    previewEntryUrl: vi.fn().mockResolvedValue(ENTRY),
    ...overrides,
  };
}

function fakeTab() {
  const tab = {
    opener: {} as unknown,
    close: vi.fn(),
    location: { replace: vi.fn() },
    document: { title: "", body: { textContent: "" } },
  };
  vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  return tab;
}

afterEach(() => vi.restoreAllMocks());

describe("an attached address on Naru's computer (2026-12-11: a container address)", () => {
  it("opens through the preview entrance when the install has one", async () => {
    const tab = fakeTab();
    const client = api();
    expect(opensThroughEntrance(client, "http://10.0.0.5:43101/?preview=1")).toBe(true);
    await openAddressInTab(client, "http://10.0.0.5:43101/?preview=1");
    expect(client.openPreview).toHaveBeenCalledWith("http://10.0.0.5:43101/?preview=1");
    expect(tab.opener).toBeNull();
    expect(tab.location.replace).toHaveBeenCalledWith(ENTRY);
  });

  it("tries loopback when another container's address is refused", async () => {
    const tab = fakeTab();
    const openPreview = vi
      .fn()
      .mockRejectedValueOnce(new Error("PREVIEW_TARGET_INVALID"))
      .mockResolvedValue({ origin: "https://naru.example.test:8441" });
    await openAddressInTab(api({ openPreview }), "http://172.17.0.2:43101/?preview=1");
    expect(openPreview).toHaveBeenLastCalledWith("http://localhost:43101/?preview=1");
    expect(tab.location.replace).toHaveBeenCalledWith(ENTRY);
  });

  it("says so in the tab when nothing opens, instead of a blank page", async () => {
    const tab = fakeTab();
    await openAddressInTab(
      api({ openPreview: vi.fn().mockRejectedValue(new Error("refused")) }),
      "http://172.17.0.2:43101/",
    );
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(tab.document.body.textContent).toContain("미리보기를 열지 못했어요");
  });

  it("leaves HTTPS addresses and installs without an entrance to the plain link", () => {
    expect(opensThroughEntrance(api(), "https://example.test/")).toBe(false);
    expect(
      opensThroughEntrance(api({ browserPreviewAvailable: () => false }), "http://10.0.0.5:1/"),
    ).toBe(false);
    expect(loopbackOf("http://example.test:3000/")).toBeNull();
  });
});
