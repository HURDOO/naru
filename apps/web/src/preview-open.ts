import type { PreviewApi } from "./PreviewFrame";
import { previewHref } from "./preview-address";

/**
 * Opens an address an agent attached in a new tab: a server on this computer through the Gateway's
 * preview entrance (AP-D054), so it opens wherever Naru does, not only on this computer's network.
 * An address of this computer's own network that the entrance refuses (a container's address
 * written down on another container, 2026-12-11) is tried again on loopback, where the same server
 * answers; when nothing works the tab says so instead of staying blank.
 */
export async function openAddressInTab(api: PreviewApi, url: string): Promise<void> {
  // Opened during the press, before any answer comes back, so a popup blocker lets it through.
  const tab = window.open("about:blank", "_blank");
  if (tab === null) return;
  tab.opener = null;
  for (const candidate of [url, loopbackOf(url)]) {
    if (candidate === null) continue;
    try {
      const preview = await api.openPreview(candidate);
      tab.location.replace(await api.previewEntryUrl(preview));
      return;
    } catch {
      // The next candidate, or the notice below.
    }
  }
  try {
    tab.document.title = "미리보기를 열지 못했어요";
    tab.document.body.textContent =
      "미리보기를 열지 못했어요. 작업자가 미리보기를 끈 것 같아요. 방에서 다시 켜 달라고 해 주세요.";
  } catch {
    tab.close();
  }
}

/** Whether an attached address should open through the preview entrance rather than directly. */
export function opensThroughEntrance(api: PreviewApi, url: string): boolean {
  return api.browserPreviewAvailable() && /^http:\/\//iu.test(url.trim());
}

/** The same address on loopback when it names a private IPv4 address; null otherwise. */
export function loopbackOf(url: string): string | null {
  const href = previewHref(url);
  if (href === null) return null;
  const parsed = new URL(href);
  if (!isPrivateIPv4(parsed.hostname)) return null;
  parsed.hostname = "localhost";
  return parsed.href;
}

function isPrivateIPv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  const [first, second] = parts as [number, number, number, number];
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}
