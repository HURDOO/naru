import { afterEach, describe, expect, it, vi } from "vitest";
import { isolatedFramesSupported, previewHref } from "./preview-address";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("preview address", () => {
  it("turns what a person types into a link a new tab can open", () => {
    expect(previewHref("5173")).toBe("http://localhost:5173/");
    expect(previewHref(" localhost:5173/app ")).toBe("http://localhost:5173/app");
    expect(previewHref("http://192.168.20.5:8080/x?y=1")).toBe("http://192.168.20.5:8080/x?y=1");
    expect(previewHref("https://example.test/docs")).toBe("https://example.test/docs");
  });

  it("offers no link for something that is not a web address", () => {
    for (const address of [
      "",
      "   ",
      "javascript://x/%0aalert(1)",
      "file:///etc/hosts",
      "http://",
    ]) {
      expect(previewHref(address), address).toBeNull();
    }
  });

  it("knows whether the browser can isolate a frame", () => {
    expect(isolatedFramesSupported()).toBe(false);
    vi.stubGlobal("HTMLIFrameElement", { prototype: {} });
    expect(isolatedFramesSupported()).toBe(false);
    vi.stubGlobal("HTMLIFrameElement", { prototype: { credentialless: false } });
    expect(isolatedFramesSupported()).toBe(true);
  });
});
