import { describe, expect, it } from "vitest";
import {
  readOpenJob,
  readScreenChoice,
  SCREEN_CHOICE_KEY,
  writeOpenJob,
  writeScreenChoice,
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

  it("remembers what the address asks for", () => {
    const storage = memory();
    expect(readScreenChoice("?ui=next", storage)).toBe("next");
    expect(storage.values.get(SCREEN_CHOICE_KEY)).toBe("next");
    expect(readScreenChoice("", storage)).toBe("next");
    expect(readScreenChoice("?ui=old", storage)).toBe("old");
    expect(readScreenChoice("", storage)).toBe("old");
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
