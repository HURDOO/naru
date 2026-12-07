/** Which screen this device uses: the old one, or the new screen (시안 C) while it is tried out. */
export type ScreenChoice = "old" | "next";

export const SCREEN_CHOICE_KEY = "naru.screen";

/**
 * `?ui=next` or `?ui=old` in the address chooses and is remembered on this device; otherwise the
 * remembered choice, else the old screen. Storage may be missing (private windows): then the
 * choice lasts for this page only.
 */
export function readScreenChoice(
  search: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
): ScreenChoice {
  const asked = new URLSearchParams(search).get("ui");
  if (asked === "next" || asked === "old") {
    try {
      storage?.setItem(SCREEN_CHOICE_KEY, asked);
    } catch {
      // The choice still holds for this page.
    }
    return asked;
  }
  try {
    return storage?.getItem(SCREEN_CHOICE_KEY) === "next" ? "next" : "old";
  } catch {
    return "old";
  }
}

export function writeScreenChoice(
  choice: ScreenChoice,
  storage: Pick<Storage, "setItem"> | null,
): void {
  try {
    storage?.setItem(SCREEN_CHOICE_KEY, choice);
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

export function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
