import { describe, expect, it } from "vitest";
import {
  readOpenJob,
  readScreenChoice,
  readSeenWords,
  SCREEN_CHOICE_KEY,
  writeOpenJob,
  writeScreenChoice,
  writeSeenWords,
} from "./next-choice";

function memory(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe("screen choice", () => {
  it("starts on the old screen", () => {
    expect(readScreenChoice("", memory())).toBe("old");
  });

  it("starts a separate app on the stream without inheriting or overwriting a sibling", () => {
    const storage = memory({ [SCREEN_CHOICE_KEY]: "next" });
    expect(readScreenChoice("", storage, "/other")).toBe("d");
    writeScreenChoice("old", storage, "/other");
    expect(readScreenChoice("", storage, "/other")).toBe("old");
    expect(readScreenChoice("", storage, "/second")).toBe("d");
    expect(readScreenChoice("", storage)).toBe("next");
  });

  it("remembers what the address asks for", () => {
    const storage = memory();
    expect(readScreenChoice("?ui=next", storage)).toBe("next");
    expect(storage.values.get(SCREEN_CHOICE_KEY)).toBe("next");
    expect(readScreenChoice("", storage)).toBe("next");
    expect(readScreenChoice("?ui=old", storage)).toBe("old");
    expect(readScreenChoice("", storage)).toBe("old");
  });

  it("chooses the stream and rooms (시안 D) the same way", () => {
    const storage = memory();
    expect(readScreenChoice("?ui=d", storage)).toBe("d");
    expect(readScreenChoice("", storage)).toBe("d");
    expect(readScreenChoice("?ui=other", storage)).toBe("d");
    expect(readScreenChoice("?ui=old", storage)).toBe("old");
  });

  it("works without storage", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readScreenChoice("?ui=next", broken)).toBe("next");
    expect(readScreenChoice("", broken)).toBe("old");
    expect(() => writeScreenChoice("next", broken)).not.toThrow();
    expect(readScreenChoice("", null)).toBe("old");
  });
});

describe("open job", () => {
  it("remembers the job per Naru app on the same origin", () => {
    const storage = memory();
    writeOpenJob("/naru-a", "job-a", storage);
    writeOpenJob("/naru-b", "job-b", storage);
    expect(readOpenJob("/naru-a", storage)).toBe("job-a");
    expect(readOpenJob("/naru-b", storage)).toBe("job-b");
    expect(readOpenJob("/naru-c", storage)).toBeNull();
  });

  it("works without storage", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => writeOpenJob("/", "job", broken)).not.toThrow();
    expect(readOpenJob("/", broken)).toBeNull();
    expect(readOpenJob("/", null)).toBeNull();
  });
});

describe("seen words (AP-D085)", () => {
  it("keeps what this device saw per Naru app, and starts over from what it cannot read", () => {
    const storage = memory({ "naru.next.seen:/broken": "{not json" });
    writeSeenWords("/naru-a", { since: 40, jobs: { "job-a": 52 } }, storage);
    expect(readSeenWords("/naru-a", storage)).toEqual({ since: 40, jobs: { "job-a": 52 } });
    expect(readSeenWords("/naru-b", storage)).toBeNull();
    expect(readSeenWords("/broken", storage)).toBeNull();
    storage.values.set("naru.next.seen:/odd", JSON.stringify({ since: 3, jobs: { a: 4, b: "x" } }));
    expect(readSeenWords("/odd", storage)).toEqual({ since: 3, jobs: { a: 4 } });
    storage.values.set("naru.next.seen:/odd", JSON.stringify({ jobs: {} }));
    expect(readSeenWords("/odd", storage)).toBeNull();
  });

  it("works without storage", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => writeSeenWords("/", { since: 0, jobs: {} }, broken)).not.toThrow();
    expect(readSeenWords("/", broken)).toBeNull();
    expect(readSeenWords("/", null)).toBeNull();
  });
});
