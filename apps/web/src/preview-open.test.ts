// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { openAddressInTab, opensThroughEntrance } from "./preview-open";
import type { PreviewApi } from "./PreviewFrame";

function api(overrides: Partial<PreviewApi> = {}): PreviewApi {
  return {
    browserPreviewAvailable: () => true,
    openPreview: vi.fn().mockResolvedValue({ origin: "https://naru.example.test:8441" }),
    previewEntryUrl: vi.fn().mockResolvedValue("https://naru.example.test:8441/_entry?ticket=t"),
    ...overrides,
  };
}

function fakeTab() {
  const tab = { opener: {} as unknown, close: vi.fn(), location: { replace: vi.fn() } };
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
    expect(tab.location.replace).toHaveBeenCalledWith(
      "https://naru.example.test:8441/_entry?ticket=t",
    );
  });

  it("falls back to the raw address when the entrance refuses it", async () => {
    const tab = fakeTab();
    const client = api({ openPreview: vi.fn().mockRejectedValue(new Error("refused")) });
    await openAddressInTab(client, "http://10.0.0.5:43101/");
    expect(tab.location.replace).toHaveBeenCalledWith("http://10.0.0.5:43101/");
  });

  it("leaves HTTPS addresses and installs without an entrance to the plain link", () => {
    expect(opensThroughEntrance(api(), "https://example.test/")).toBe(false);
    expect(
      opensThroughEntrance(api({ browserPreviewAvailable: () => false }), "http://10.0.0.5:1/"),
    ).toBe(false);
  });
});
