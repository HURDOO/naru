import { sign, verify } from "node:crypto";
import {
  GatewayPreviewPrincipalV1Schema,
  type GatewayPreviewPrincipalV1,
} from "@naru/contracts/workstation-gateway/preview/v1";
import {
  GATEWAY_ASSERTION_LIMITS,
  GATEWAY_ASSERTION_PREFIX,
  GatewayAssertionError,
  gatewayAssertionSigningInput,
  type GatewayAssertionReplayStore,
  type GatewayVerificationKey,
  type GatewayVerificationKeyResolver,
} from "./verifier.js";

/**
 * Assertions of the Gateway's preview entrances (PI-D021). They use the wire format, the header
 * and the signing key of every Gateway assertion, and carry a preview principal: `origin` is a
 * preview origin and `previewBinding` names the slot.
 *
 * The base verifier is not changed and cannot read these: its principal schema is strict, so a
 * preview assertion is malformed to it. That keeps an app that only verifies canonical requests
 * from ever accepting a preview request, and keeps its build byte for byte what it was.
 */

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export interface GatewayPreviewAssertionParts {
  readonly keyId: string;
  readonly encodedPayload: string;
  readonly signature: Buffer;
  readonly principal: GatewayPreviewPrincipalV1;
}

export interface GatewayPreviewAssertionVerifierOptions {
  readonly expectedIssuer: string;
  readonly expectedAudience: string;
  /** The app's exact preview origins; the principal's `origin` must be one of them. */
  readonly expectedOrigins: ReadonlySet<string>;
  readonly resolveKey: GatewayVerificationKeyResolver;
  readonly replayStore: GatewayAssertionReplayStore;
  readonly now?: () => number;
  readonly clockSkewSeconds?: number;
  readonly maxPrincipalTtlSeconds?: number;
}

export interface GatewayPreviewAssertionVerification {
  readonly keyId: string;
  readonly principal: GatewayPreviewPrincipalV1;
}

export function createGatewayPreviewAssertion(
  principalInput: GatewayPreviewPrincipalV1,
  keyId: string,
  privateKey: GatewayVerificationKey,
): string {
  const principal = GatewayPreviewPrincipalV1Schema.parse(principalInput);
  const encodedPayload = Buffer.from(JSON.stringify(principal), "utf8").toString("base64url");
  const signature = sign(null, gatewayAssertionSigningInput(keyId, encodedPayload), privateKey);
  if (signature.byteLength !== GATEWAY_ASSERTION_LIMITS.signatureBytes) {
    throw new Error("Gateway assertion signing key must be Ed25519.");
  }
  return [
    GATEWAY_ASSERTION_PREFIX,
    Buffer.from(keyId, "utf8").toString("base64url"),
    encodedPayload,
    signature.toString("base64url"),
  ].join(".");
}

export function parseGatewayPreviewAssertion(assertion: string): GatewayPreviewAssertionParts {
  try {
    if (assertion.length < 1 || assertion.length > GATEWAY_ASSERTION_LIMITS.assertionCharacters) {
      throw malformed();
    }
    const segments = assertion.split(".");
    if (segments.length !== 4 || segments[0] !== GATEWAY_ASSERTION_PREFIX) throw malformed();
    const [, encodedKeyId = "", encodedPayload = "", encodedSignature = ""] = segments;
    const keyIdBytes = decodeBase64Url(encodedKeyId, GATEWAY_ASSERTION_LIMITS.keyIdCharacters);
    const keyId = keyIdBytes.toString("utf8");
    if (Buffer.from(keyId, "utf8").compare(keyIdBytes) !== 0) throw malformed();
    // Rejects a key ID outside the published pattern.
    gatewayAssertionSigningInput(keyId, encodedPayload);
    const payloadBytes = decodeBase64Url(encodedPayload, GATEWAY_ASSERTION_LIMITS.payloadBytes);
    const signature = decodeBase64Url(
      encodedSignature,
      GATEWAY_ASSERTION_LIMITS.signatureBytes,
      GATEWAY_ASSERTION_LIMITS.signatureBytes,
    );
    const principal = GatewayPreviewPrincipalV1Schema.parse(
      JSON.parse(payloadBytes.toString("utf8")) as unknown,
    );
    return { keyId, encodedPayload, signature, principal };
  } catch (error) {
    if (error instanceof GatewayAssertionError) throw error;
    throw malformed();
  }
}

export function verifyGatewayPreviewAssertion(
  assertion: string,
  options: GatewayPreviewAssertionVerifierOptions,
): GatewayPreviewAssertionVerification {
  const parts = parseGatewayPreviewAssertion(assertion);
  const key = options.resolveKey(parts.keyId);
  if (key === undefined) throw new GatewayAssertionError("ASSERTION_KEY_UNKNOWN");

  let signatureValid: boolean;
  try {
    signatureValid = verify(
      null,
      gatewayAssertionSigningInput(parts.keyId, parts.encodedPayload),
      key,
      parts.signature,
    );
  } catch {
    throw new GatewayAssertionError("ASSERTION_SIGNATURE_INVALID");
  }
  if (!signatureValid) throw new GatewayAssertionError("ASSERTION_SIGNATURE_INVALID");

  const principal = parts.principal;
  if (principal.iss !== options.expectedIssuer) {
    throw new GatewayAssertionError("ASSERTION_ISSUER_MISMATCH");
  }
  if (principal.aud !== options.expectedAudience) {
    throw new GatewayAssertionError("ASSERTION_AUDIENCE_MISMATCH");
  }
  if (!options.expectedOrigins.has(principal.origin)) {
    throw new GatewayAssertionError("ASSERTION_ORIGIN_MISMATCH");
  }

  const now = (options.now ?? epochSeconds)();
  const clockSkewSeconds = options.clockSkewSeconds ?? GATEWAY_ASSERTION_LIMITS.clockSkewSeconds;
  const maxPrincipalTtlSeconds =
    options.maxPrincipalTtlSeconds ?? GATEWAY_ASSERTION_LIMITS.principalTtlSeconds;
  assertSeconds(now, 0, Number.MAX_SAFE_INTEGER);
  assertSeconds(clockSkewSeconds, 0, 24 * 60 * 60);
  assertSeconds(maxPrincipalTtlSeconds, 1, 24 * 60 * 60);
  if (principal.issuedAt > now + clockSkewSeconds) {
    throw new GatewayAssertionError("ASSERTION_NOT_YET_VALID");
  }
  if (principal.expiresAt <= now - clockSkewSeconds) {
    throw new GatewayAssertionError("ASSERTION_EXPIRED");
  }
  if (principal.expiresAt - principal.issuedAt > maxPrincipalTtlSeconds) {
    throw new GatewayAssertionError("ASSERTION_TTL_INVALID");
  }

  const replay = options.replayStore.claim(
    [principal.iss, principal.aud, principal.assertionId].join("\0"),
    principal.expiresAt + clockSkewSeconds,
    now,
  );
  if (replay === "replayed") throw new GatewayAssertionError("ASSERTION_REPLAYED");
  if (replay === "capacity-exceeded") {
    throw new GatewayAssertionError("ASSERTION_REPLAY_CACHE_FULL");
  }
  return { keyId: parts.keyId, principal };
}

function decodeBase64Url(encoded: string, maxBytes: number, exactBytes?: number): Buffer {
  if (!BASE64URL_PATTERN.test(encoded)) throw malformed();
  const decoded = Buffer.from(encoded, "base64url");
  if (decoded.toString("base64url") !== encoded) throw malformed();
  if (decoded.byteLength < 1 || decoded.byteLength > maxBytes) throw malformed();
  if (exactBytes !== undefined && decoded.byteLength !== exactBytes) throw malformed();
  return decoded;
}

function malformed(): GatewayAssertionError {
  return new GatewayAssertionError("ASSERTION_MALFORMED");
}

function epochSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}

function assertSeconds(value: number, minimum: number, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error("Gateway preview verifier time settings must be bounded whole seconds.");
  }
}
