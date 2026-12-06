import { createHmac, randomUUID } from "node:crypto";
import type { GatewayPreviewPrincipalV1 } from "@naru/contracts/workstation-gateway/preview/v1";
import type { GatewayPrincipalV1 } from "@naru/contracts/workstation-gateway/v1";
import { createGatewayAssertion } from "@naru/gateway-verifier";
import { createGatewayPreviewAssertion } from "@naru/gateway-verifier/preview";
import type { GatewayManagedAppRegistration, WorkstationGatewayConfig } from "./config.js";
import type { GatewayKeys } from "./keys.js";
import type { AuthenticatedGatewaySession, GatewayClock } from "./sessions.js";
import { SystemGatewayClock } from "./sessions.js";

export interface IssuedGatewayAssertion {
  readonly assertion: string;
  readonly principal: GatewayPrincipalV1;
}

export interface IssuedGatewayPreviewAssertion {
  readonly assertion: string;
  readonly principal: GatewayPreviewPrincipalV1;
}

export class GatewayAssertionIssuer {
  constructor(
    private readonly config: WorkstationGatewayConfig,
    private readonly keys: GatewayKeys,
    private readonly clock: GatewayClock = new SystemGatewayClock(),
  ) {}

  issue(
    app: GatewayManagedAppRegistration,
    session: AuthenticatedGatewaySession,
  ): IssuedGatewayAssertion {
    const principal = this.#principal(app, session, this.config.browserOrigin);
    return {
      assertion: createGatewayAssertion(
        principal,
        this.keys.signingKeyId,
        this.keys.signingPrivateKey,
      ),
      principal,
    };
  }

  /**
   * A preview-entrance principal (PI-D021): its `origin` is the preview origin and it carries
   * the slot binding. The base verifier cannot read it, so an app that only expects canonical
   * requests never accepts one.
   */
  issuePreview(
    app: GatewayManagedAppRegistration,
    session: AuthenticatedGatewaySession,
    preview: { readonly origin: string; readonly binding: string },
  ): IssuedGatewayPreviewAssertion {
    const principal: GatewayPreviewPrincipalV1 = {
      ...this.#principal(app, session, preview.origin),
      previewBinding: preview.binding,
    };
    return {
      assertion: createGatewayPreviewAssertion(
        principal,
        this.keys.signingKeyId,
        this.keys.signingPrivateKey,
      ),
      principal,
    };
  }

  #principal(
    app: GatewayManagedAppRegistration,
    session: AuthenticatedGatewaySession,
    origin: string,
  ): GatewayPrincipalV1 {
    const issuedAt = Math.floor(this.clock.nowMs() / 1_000);
    return {
      version: 1,
      iss: this.config.instanceId,
      aud: app.appId,
      sub: session.subject,
      authTime: session.authTime,
      methods: ["passkey"],
      userVerified: true,
      origin,
      ingressProfile: this.config.ingressProfileId,
      ...(app.includeCredentialRef
        ? { credentialRef: this.#credentialReference(app.appId, session.credentialId) }
        : {}),
      issuedAt,
      expiresAt: issuedAt + this.config.principalTtlSeconds,
      assertionId: randomUUID(),
    };
  }

  #credentialReference(appId: string, credentialId: string): string {
    return `cr_${createHmac("sha256", this.keys.credentialReferenceKey)
      .update("credential-reference")
      .update("\0")
      .update(appId)
      .update("\0")
      .update(credentialId)
      .digest("base64url")}`;
  }
}
