import type { PreviewApi } from "./PreviewFrame";
import { previewHref } from "./preview-address";

/**
 * Opens an address an agent attached in a new tab: a server on this computer through the Gateway's
 * preview entrance (AP-D054), so it opens wherever Naru does, not only on this computer's network;
 * anything the entrance refuses at its raw address.
 */
export async function openAddressInTab(api: PreviewApi, url: string): Promise<void> {
  // Opened during the press, before any answer comes back, so a popup blocker lets it through.
  const tab = window.open("about:blank", "_blank");
  if (tab === null) return;
  tab.opener = null;
  try {
    const preview = await api.openPreview(url);
    tab.location.replace(await api.previewEntryUrl(preview));
  } catch {
    const raw = previewHref(url);
    if (raw === null) tab.close();
    else tab.location.replace(raw);
  }
}

/** Whether an attached address should open through the preview entrance rather than directly. */
export function opensThroughEntrance(api: PreviewApi, url: string): boolean {
  return api.browserPreviewAvailable() && /^http:\/\//iu.test(url.trim());
}
