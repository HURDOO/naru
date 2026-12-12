import type { SeenWords } from "./next-model";

/**
 * Which screen this device uses: the old one, the new screen (시안 C), or the stream and rooms
 * (시안 D, AP-D092) while they are tried out.
 */
export type ScreenChoice = "old" | "next" | "d";

export const SCREEN_CHOICE_KEY = "naru.screen";

/**
 * `?ui=next` or `?ui=old` in the address chooses and is remembered on this device; otherwise the
 * remembered choice. Independent apps start on the stream and isolate their settings by base path. Storage may be missing (private windows): then the
 * choice lasts for this page only.
 */
export function readScreenChoice(
  search: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  basePath = "/",
): ScreenChoice {
  const key = basePath === "/" ? SCREEN_CHOICE_KEY : SCREEN_CHOICE_KEY + ":" + basePath;
  const initial = basePath === "/" ? "old" : "d";
  const asked = new URLSearchParams(search).get("ui");
  if (asked === "next" || asked === "old" || asked === "d") {
    try {
      storage?.setItem(key, asked);
    } catch {
      // The choice still holds for this page.
    }
    return asked;
  }
  try {
    const stored = storage?.getItem(key);
    return stored === "next" || stored === "d" || stored === "old" ? stored : initial;
  } catch {
    return initial;
  }
}

export function writeScreenChoice(
  choice: ScreenChoice,
  storage: Pick<Storage, "setItem"> | null,
  basePath = "/",
): void {
  try {
    storage?.setItem(
      basePath === "/" ? SCREEN_CHOICE_KEY : SCREEN_CHOICE_KEY + ":" + basePath,
      choice,
    );
  } catch {
    // Without storage the choice lasts for this page.
  }
}

/**
 * The job the new screen had open on this device, so a reload or a reopened window comes back to it
 * instead of another job the person then writes into by mistake. Naru apps under one origin share
 * storage, so the key carries the app's base path.
 */
export function readOpenJob(
  basePath: string,
  storage: Pick<Storage, "getItem"> | null,
): string | null {
  try {
    return storage?.getItem(`naru.next.job:${basePath}`) ?? null;
  } catch {
    return null;
  }
}

export function writeOpenJob(
  basePath: string,
  goalId: string,
  storage: Pick<Storage, "setItem"> | null,
): void {
  try {
    storage?.setItem(`naru.next.job:${basePath}`, goalId);
  } catch {
    // Without storage a reload opens the latest job.
  }
}

/**
 * What this device saw of the jobs' words (AP-D085), kept per Naru app as the open job is. Null
 * when nothing is kept yet or it cannot be read: the screen then starts from now.
 */
export function readSeenWords(
  basePath: string,
  storage: Pick<Storage, "getItem"> | null,
): SeenWords | null {
  try {
    const raw = storage?.getItem(`naru.next.seen:${basePath}`);
    if (raw === null || raw === undefined) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { since, jobs } = value as { since?: unknown; jobs?: unknown };
    if (typeof since !== "number" || typeof jobs !== "object" || jobs === null) return null;
    const kept = Object.entries(jobs).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    );
    return { since, jobs: Object.fromEntries(kept) };
  } catch {
    return null;
  }
}

export function writeSeenWords(
  basePath: string,
  seen: SeenWords,
  storage: Pick<Storage, "setItem"> | null,
): void {
  try {
    storage?.setItem(`naru.next.seen:${basePath}`, JSON.stringify(seen));
  } catch {
    // Without storage this page still knows what it saw until it reloads.
  }
}

export function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
