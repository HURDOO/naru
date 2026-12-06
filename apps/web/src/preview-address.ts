/** Whether this browser can keep a preview apart from Naru's own cookies (AP-D054). */
export function isolatedFramesSupported(): boolean {
  return (
    typeof HTMLIFrameElement !== "undefined" && "credentialless" in HTMLIFrameElement.prototype
  );
}

/** The address as a link a new tab can open, or null when it is not a web address. */
export function previewHref(address: string): string | null {
  const trimmed = address.trim();
  if (trimmed === "") return null;
  const candidate = /^\d{1,5}$/.test(trimmed)
    ? `http://localhost:${trimmed}`
    : /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}
