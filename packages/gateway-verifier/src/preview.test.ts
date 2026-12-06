import { generateKeyPairSync } from "node:crypto";
import type { GatewayPreviewPrincipalV1 } from "@naru/contracts/workstation-gateway/preview/v1";
import { GATEWAY_V1_TEST_VECTORS } from "@naru/contracts/workstation-gateway/v1";
import { describe, expect, it } from "vitest";
import {
  createGatewayPreviewAssertion,
  parseGatewayPreviewAssertion,
  verifyGatewayPreviewAssertion,
} from "./preview.js";
import {
  GatewayAssertionError,
  InMemoryGatewayReplayStore,
  createGatewayAssertion,
  parseGatewayAssertion,
  verifyGatewayAssertion,
} from "./verifier.js";

const KEY_ID = "fixture-key";
const CANONICAL = GATEWAY_V1_TEST_VECTORS.principal.origin;
const PREVIEW = "https://fixture.invalid:9443";
const OTHER_PREVIEW = "https://fixture.invalid:9444";
const keys = generateKeyPairSync("ed25519");
const base = { ...GATEWAY_V1_TEST_VECTORS.principal, methods: ["passkey"] as ["passkey"] };
const principal: GatewayPreviewPrincipalV1 = {
  ...base,
  origin: PREVIEW,
  previewBinding: "binding-a",
};

function options(overrides: Partial<Parameters<typeof verifyGatewayPreviewAssertion>[1]> = {}) {
  return {
    expectedIssuer: principal.iss,
    expectedAudience: principal.aud,
    expectedOrigins: new Set([PREVIEW, OTHER_PREVIEW]),
    resolveKey: (keyId: string) => (keyId === KEY_ID ? keys.publicKey : undefined),
    replayStore: new InMemoryGatewayReplayStore(),
    now: () => principal.issuedAt + 1,
    ...overrides,
  };
}

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof GatewayAssertionError ? error.code : String(error);
  }
  return undefined;
}

describe("Gateway preview assertions", () => {
  it("signs and verifies a preview principal for one of the app's preview origins", () => {
    const assertion = createGatewayPreviewAssertion(principal, KEY_ID, keys.privateKey);
    expect(parseGatewayPreviewAssertion(assertion).principal).toEqual(principal);
    expect(verifyGatewayPreviewAssertion(assertion, options())).toEqual({
      keyId: KEY_ID,
      principal,
    });
  });

  it("is unreadable to the base verifier, and the base assertion to this one", () => {
    const preview = createGatewayPreviewAssertion(principal, KEY_ID, keys.privateKey);
    expect(code(() => parseGatewayAssertion(preview))).toBe("ASSERTION_MALFORMED");
    for (const expectedOrigin of [CANONICAL, PREVIEW]) {
      expect(
        code(() =>
          verifyGatewayAssertion(preview, {
            expectedIssuer: principal.iss,
            expectedAudience: principal.aud,
            expectedOrigin,
            resolveKey: () => keys.publicKey,
            replayStore: new InMemoryGatewayReplayStore(),
            now: () => principal.issuedAt + 1,
          }),
        ),
      ).toBe("ASSERTION_MALFORMED");
    }
    // A base principal that names a preview origin is still not a preview principal.
    const canonical = createGatewayAssertion({ ...base, origin: PREVIEW }, KEY_ID, keys.privateKey);
    expect(code(() => verifyGatewayPreviewAssertion(canonical, options()))).toBe(
      "ASSERTION_MALFORMED",
    );
  });

  it("refuses the wrong origin, issuer, audience, key, signature and time", () => {
    const assertion = createGatewayPreviewAssertion(principal, KEY_ID, keys.privateKey);
    const refused = (overrides: Parameters<typeof options>[0]) =>
      code(() => verifyGatewayPreviewAssertion(assertion, options(overrides)));
    expect(refused({ expectedOrigins: new Set([OTHER_PREVIEW, CANONICAL]) })).toBe(
      "ASSERTION_ORIGIN_MISMATCH",
    );
    expect(refused({ expectedOrigins: new Set() })).toBe("ASSERTION_ORIGIN_MISMATCH");
    expect(refused({ expectedIssuer: "other-gateway" })).toBe("ASSERTION_ISSUER_MISMATCH");
    expect(refused({ expectedAudience: "other-app" })).toBe("ASSERTION_AUDIENCE_MISMATCH");
    expect(refused({ resolveKey: () => undefined })).toBe("ASSERTION_KEY_UNKNOWN");
    expect(refused({ resolveKey: () => generateKeyPairSync("ed25519").publicKey })).toBe(
      "ASSERTION_SIGNATURE_INVALID",
    );
    expect(refused({ now: () => principal.issuedAt - 6 })).toBe("ASSERTION_NOT_YET_VALID");
    expect(refused({ now: () => principal.expiresAt + 5 })).toBe("ASSERTION_EXPIRED");
    expect(refused({ maxPrincipalTtlSeconds: 30 })).toBe("ASSERTION_TTL_INVALID");

    const [prefix, keyId, payload, signature] = assertion.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...principal, previewBinding: "binding-b" }),
      "utf8",
    ).toString("base64url");
    expect(
      code(() =>
        verifyGatewayPreviewAssertion([prefix, keyId, forged, signature].join("."), options()),
      ),
    ).toBe("ASSERTION_SIGNATURE_INVALID");
    for (const malformed of [
      "",
      "naru-gw-v1.only.three",
      ["other-prefix", keyId, payload, signature].join("."),
      [prefix, keyId, "not base64!", signature].join("."),
      [prefix, keyId, payload, "AAAA"].join("."),
    ]) {
      expect(code(() => verifyGatewayPreviewAssertion(malformed, options()))).toBe(
        "ASSERTION_MALFORMED",
      );
    }
  });

  it("accepts each assertion once", () => {
    const assertion = createGatewayPreviewAssertion(principal, KEY_ID, keys.privateKey);
    const shared = options();
    expect(verifyGatewayPreviewAssertion(assertion, shared).principal.previewBinding).toBe(
      "binding-a",
    );
    expect(code(() => verifyGatewayPreviewAssertion(assertion, shared))).toBe("ASSERTION_REPLAYED");
    expect(
      code(() =>
        verifyGatewayPreviewAssertion(
          createGatewayPreviewAssertion(
            { ...principal, assertionId: "other-assertion" },
            KEY_ID,
            keys.privateKey,
          ),
          options({ replayStore: { claim: () => "capacity-exceeded" } }),
        ),
      ),
    ).toBe("ASSERTION_REPLAY_CACHE_FULL");
  });

  it("does not sign a principal without a binding or with a base-only shape", () => {
    expect(() =>
      createGatewayPreviewAssertion(
        { ...base, origin: PREVIEW } as GatewayPreviewPrincipalV1,
        KEY_ID,
        keys.privateKey,
      ),
    ).toThrow();
    expect(() => createGatewayAssertion(principal, KEY_ID, keys.privateKey)).toThrow();
  });
});
