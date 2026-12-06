import { describe, expect, it } from "vitest";
import { WorkstationGatewayV1 } from "../../index.js";
import {
  ExactHttpsOriginSchema,
  GATEWAY_V1_TEST_VECTORS,
  GatewayBrowserFailureResponseV1Schema,
  GatewayPreviewTicketRequestV1Schema,
  GatewayPreviewTicketResponseV1Schema,
  GatewayPrincipalV1Schema,
  WORKSTATION_GATEWAY_BROWSER_ROUTE_PREFIX,
  WORKSTATION_GATEWAY_LOGIN_PATH,
  WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH,
  WORKSTATION_GATEWAY_PREVIEW_TICKETS_PATH,
  WORKSTATION_GATEWAY_PREVIEW_UPSTREAM_PREFIX,
  VersionedIngressProfileSchema,
  isWorkstationGatewayBrowserPath,
} from "./index.js";

describe("Workstation Gateway v1 contracts", () => {
  it("accepts the public principal and ingress profile fixtures", () => {
    expect(GatewayPrincipalV1Schema.parse(GATEWAY_V1_TEST_VECTORS.principal)).toEqual(
      GATEWAY_V1_TEST_VECTORS.principal,
    );
    expect(VersionedIngressProfileSchema.parse(GATEWAY_V1_TEST_VECTORS.ingressProfile)).toEqual(
      GATEWAY_V1_TEST_VECTORS.ingressProfile,
    );
    expect(
      GatewayBrowserFailureResponseV1Schema.parse(GATEWAY_V1_TEST_VECTORS.authenticationRequired),
    ).toEqual(GATEWAY_V1_TEST_VECTORS.authenticationRequired);
    expect(WorkstationGatewayV1.GatewayPrincipalV1Schema).toBe(GatewayPrincipalV1Schema);
  });

  it("publishes the browser-owned route and exact failure envelope", () => {
    expect(WORKSTATION_GATEWAY_BROWSER_ROUTE_PREFIX).toBe("/_gateway");
    expect(WORKSTATION_GATEWAY_LOGIN_PATH).toBe("/_gateway/login");
    expect(isWorkstationGatewayBrowserPath("/_gateway")).toBe(true);
    expect(isWorkstationGatewayBrowserPath("/_gateway/login")).toBe(true);
    expect(isWorkstationGatewayBrowserPath("/_gateway-not-reserved")).toBe(false);
    expect(
      GatewayBrowserFailureResponseV1Schema.safeParse({
        ...GATEWAY_V1_TEST_VECTORS.authenticationRequired,
        error: { code: "AUTH_REQUIRED", message: "App-owned code must not be accepted." },
      }).success,
    ).toBe(false);
  });

  it("requires an exact credential-free HTTPS Origin", () => {
    expect(ExactHttpsOriginSchema.safeParse("https://fixture.invalid").success).toBe(true);
    for (const origin of [
      "http://fixture.invalid",
      "https://fixture.invalid/extra",
      "https://fixture.invalid?query=yes",
      ["https://user", "password@fixture.invalid"].join(":"),
      "https://fixture.invalid/",
    ]) {
      expect(ExactHttpsOriginSchema.safeParse(origin).success).toBe(false);
    }
  });

  it("carries a preview binding only as an optional, bounded principal field", () => {
    const principal = GATEWAY_V1_TEST_VECTORS.principal;
    expect("previewBinding" in GatewayPrincipalV1Schema.parse(principal)).toBe(false);
    expect(
      GatewayPrincipalV1Schema.parse({
        ...principal,
        origin: "https://fixture.invalid:9443",
        previewBinding: "binding_A-1",
      }).previewBinding,
    ).toBe("binding_A-1");
    for (const previewBinding of ["", "has space", "a".repeat(129), 7]) {
      expect(GatewayPrincipalV1Schema.safeParse({ ...principal, previewBinding }).success).toBe(
        false,
      );
    }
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

  it("rejects unsupported versions, extra credential material, and invalid time ordering", () => {
    const principal = GATEWAY_V1_TEST_VECTORS.principal;

    expect(GatewayPrincipalV1Schema.safeParse({ ...principal, version: 2 }).success).toBe(false);
    expect(
      GatewayPrincipalV1Schema.safeParse({ ...principal, rawCredential: "inline" }).success,
    ).toBe(false);
    expect(
      GatewayPrincipalV1Schema.safeParse({ ...principal, authTime: principal.issuedAt + 1 })
        .success,
    ).toBe(false);
    expect(
      GatewayPrincipalV1Schema.safeParse({ ...principal, expiresAt: principal.issuedAt }).success,
    ).toBe(false);
    expect(
      VersionedIngressProfileSchema.safeParse({
        ...GATEWAY_V1_TEST_VECTORS.ingressProfile,
        profile: { ...GATEWAY_V1_TEST_VECTORS.ingressProfile.profile, bearerToken: "inline" },
      }).success,
    ).toBe(false);
  });
});
