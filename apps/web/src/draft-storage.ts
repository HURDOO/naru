import { useCallback, useState } from "react";

/**
 * What the person was typing, kept on this device so leaving a room or the app does not lose it.
 * One draft per place (a room, a request, a project's place, a new room). Storage may be missing
 * or full (private windows): the input then works as before, without keeping anything.
 */
export const DRAFT_PREFIX = "naru.draft.";
/** A draft not touched for two weeks is dropped when next read. */
export const DRAFT_KEEP_MS = 14 * 24 * 3_600_000;
const DRAFT_MAX_CHARS = 20_000;

type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function deviceStore(): DraftStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readDraft(
  key: string,
  store: DraftStore | null = deviceStore(),
  now = Date.now(),
): string {
  try {
    const raw = store?.getItem(DRAFT_PREFIX + key);
    if (raw === null || raw === undefined) return "";
    const saved = JSON.parse(raw) as { text?: unknown; at?: unknown };
    if (
      typeof saved.text !== "string" ||
      typeof saved.at !== "number" ||
      now - saved.at > DRAFT_KEEP_MS
    ) {
      store?.removeItem(DRAFT_PREFIX + key);
      return "";
    }
    return saved.text;
  } catch {
    return "";
  }
}

/** Keeps the text; an empty one (sent, or erased) removes the draft. */
export function writeDraft(
  key: string,
  text: string,
  store: DraftStore | null = deviceStore(),
  now = Date.now(),
): void {
  try {
    if (text.trim() === "") store?.removeItem(DRAFT_PREFIX + key);
    else
      store?.setItem(
        DRAFT_PREFIX + key,
        JSON.stringify({ text: text.slice(0, DRAFT_MAX_CHARS), at: now }),
      );
  } catch {
    // Not kept on this device; the input still works.
  }
}

/**
 * An input's text that survives leaving the screen: `[text, setText]` like `useState`, read from
 * and written to this device per `key`. Setting "" after sending clears the draft. Another key
 * (moving to another room) reads that one's draft.
 */
export function useDraft(key: string): readonly [string, (text: string) => void] {
  const [state, setState] = useState(() => ({ key, text: readDraft(key) }));
  let current = state;
  if (state.key !== key) {
    current = { key, text: readDraft(key) };
    setState(current);
  }
  const set = useCallback(
    (text: string) => {
      setState({ key, text });
      writeDraft(key, text);
    },
    [key],
  );
  return [current.text, set] as const;
}
