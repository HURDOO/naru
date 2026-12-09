import { describe, expect, it } from "vitest";
import { DRAFT_KEEP_MS, DRAFT_PREFIX, readDraft, writeDraft } from "./draft-storage";

function memoryStore() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe("input drafts kept on this device", () => {
  it("keeps what was typed per place and clears it when sent", () => {
    const store = memoryStore();
    writeDraft("room:a", "Go연세랑도 연결되겠다", store, 1_000);
    writeDraft("room:b", "다른 방", store, 1_000);
    expect(readDraft("room:a", store, 2_000)).toBe("Go연세랑도 연결되겠다");
    expect(readDraft("room:b", store, 2_000)).toBe("다른 방");
    expect(readDraft("place:p", store, 2_000)).toBe("");

    // Sent (or erased): the draft goes.
    writeDraft("room:a", "  ", store, 3_000);
    expect(store.values.has(`${DRAFT_PREFIX}room:a`)).toBe(false);
    expect(readDraft("room:a", store, 3_000)).toBe("");
  });

  it("drops a draft left for two weeks and anything unreadable", () => {
    const store = memoryStore();
    writeDraft("new-room", "예전에 쓰던 말", store, 0);
    expect(readDraft("new-room", store, DRAFT_KEEP_MS + 1)).toBe("");
    expect(store.values.size).toBe(0);
    store.setItem(`${DRAFT_PREFIX}room:x`, "not json");
    expect(readDraft("room:x", store, 0)).toBe("");
  });

  it("works without storage and when storage refuses", () => {
    expect(readDraft("room:a", null)).toBe("");
    expect(() => writeDraft("room:a", "text", null)).not.toThrow();
    const full = {
      ...memoryStore(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => writeDraft("room:a", "text", full)).not.toThrow();
  });
});
