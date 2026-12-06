import { describe, expect, it } from "vitest";
import {
  GATEWAY_V1_TEST_VECTORS,
  GatewayPrincipalV1Schema,
  isWorkstationGatewayBrowserPath,
} from "../../v1/index.js";
import {
  GatewayPreviewPrincipalV1Schema,
  GatewayPreviewTicketRequestV1Schema,
  GatewayPreviewTicketResponseV1Schema,
  WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH,
  WORKSTATION_GATEWAY_PREVIEW_LIMITS,
  WORKSTATION_GATEWAY_PREVIEW_TICKETS_PATH,
  WORKSTATION_GATEWAY_PREVIEW_UPSTREAM_PREFIX,
} from "./index.js";

describe("Workstation Gateway preview contracts", () => {
  const principal = GATEWAY_V1_TEST_VECTORS.principal;
  const preview = {
    ...principal,
    origin: "https://fixture.invalid:9443",
    previewBinding: "binding_A-1",
  };

  it("keeps the preview principal apart from the base principal", () => {
    expect(GatewayPreviewPrincipalV1Schema.parse(preview)).toEqual(preview);
    // The base contract does not know the field: an app without previews rejects the principal.
    expect(GatewayPrincipalV1Schema.safeParse(preview).success).toBe(false);
    // And a base principal is not a preview principal.
    expect(GatewayPreviewPrincipalV1Schema.safeParse(principal).success).toBe(false);
    for (const previewBinding of ["", "has space", "a".repeat(129), 7]) {
      expect(
        GatewayPreviewPrincipalV1Schema.safeParse({ ...preview, previewBinding }).success,
      ).toBe(false);
    }
  });

  it("keeps the base principal's strictness and time ordering", () => {
    expect(
      GatewayPreviewPrincipalV1Schema.safeParse({ ...preview, rawCredential: "inline" }).success,
    ).toBe(false);
    expect(
      GatewayPreviewPrincipalV1Schema.safeParse({ ...preview, expiresAt: preview.issuedAt })
        .success,
    ).toBe(false);
    expect(
      GatewayPreviewPrincipalV1Schema.safeParse({ ...preview, authTime: preview.issuedAt + 1 })
        .success,
    ).toBe(false);
  });

  it("publishes the preview paths and a strict ticket exchange", () => {
    expect(WORKSTATION_GATEWAY_PREVIEW_TICKETS_PATH).toBe("/_gateway/preview/tickets");
    expect(WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH).toBe("/_gateway/preview/enter");
    expect(WORKSTATION_GATEWAY_PREVIEW_UPSTREAM_PREFIX).toBe("/_gateway/preview");
    expect(isWorkstationGatewayBrowserPath(WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH)).toBe(true);
    const request = { origin: "https://fixture.invalid:9443", binding: "binding-a" };
    expect(GatewayPreviewTicketRequestV1Schema.parse(request)).toEqual(request);
    for (const invalid of [
      { ...request, origin: "http://fixture.invalid:9443" },
      { ...request, origin: "https://fixture.invalid:9443/path" },
      { ...request, binding: "" },
      { ...request, target: "http://localhost:5173" },
      { origin: request.origin },
    ]) {
      expect(GatewayPreviewTicketRequestV1Schema.safeParse(invalid).success).toBe(false);
    }
    const response = { version: 1, ok: true, ticket: "t".repeat(43), expiresAt: 1_780_000_030_000 };
    expect(GatewayPreviewTicketResponseV1Schema.parse(response)).toEqual(response);
    expect(
      GatewayPreviewTicketResponseV1Schema.safeParse({ ...response, ticket: "short" }).success,
    ).toBe(false);
  });

  it("leaves room for about fifty addresses in one app", () => {
    expect(WORKSTATION_GATEWAY_PREVIEW_LIMITS.portsPerApp).toBeGreaterThanOrEqual(50);
    expect(WORKSTATION_GATEWAY_PREVIEW_LIMITS.portsPerGateway).toBeGreaterThan(
      WORKSTATION_GATEWAY_PREVIEW_LIMITS.portsPerApp,
    );
  });
});
