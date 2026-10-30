import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

/**
 * Where the person opens a job's result (AP-D052): this computer's address on the internal network,
 * so a phone on the same network opens it too. Only private IPv4 addresses (RFC 1918) count; Naru
 * never opens anything on a public address.
 */
export function privateIPv4(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string | null {
  const candidates: { readonly name: string; readonly address: string }[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal || !isPrivateIPv4(entry.address)) continue;
      candidates.push({ name, address: entry.address });
    }
  }
  // Wired and Wi-Fi first; bridges for virtual machines and containers last.
  candidates.sort(
    (left, right) => rank(left.name) - rank(right.name) || left.name.localeCompare(right.name),
  );
  return candidates[0]?.address ?? null;
}

/**
 * This computer's tailnet address (AP-D053): Tailscale gives each device an IPv4 in 100.64.0.0/10.
 * Only when the orchestrator chose to open a result there.
 */
export function tailnetIPv4(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string | null {
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal && isTailnetIPv4(entry.address)) {
        return entry.address;
      }
    }
  }
  return null;
}

/** Who can open an address: the internal network, only this computer, the tailnet, or others. */
export function reachOf(hostname: string): "lan" | "local" | "tailnet" | "other" {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (host === "localhost" || host === "::1" || host.startsWith("127.")) return "local";
  if (isPrivateIPv4(host) || host.endsWith(".local")) return "lan";
  if (isTailnetIPv4(host) || host.endsWith(".ts.net")) return "tailnet";
  return "other";
}

export function isTailnetIPv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  const [first, second] = parts as [number, number, number, number];
  return first === 100 && second >= 64 && second <= 127;
}

export function isPrivateIPv4(address: string): boolean {
  const parts = address.split(".").map(Number);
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

/** Whether something answers HTTP at the address; any response counts, errors and silence not. */
export async function answersHttp(url: string, timeoutMs = 3_000): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

function rank(name: string): number {
  if (/^(en|eth|wlan|wl)\d/u.test(name)) return 0;
  if (/^(bridge|docker|vmnet|virbr|veth|utun|tun|tap)/u.test(name)) return 2;
  return 1;
}
