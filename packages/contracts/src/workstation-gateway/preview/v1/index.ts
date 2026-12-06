import { z } from "zod";
import {
  ExactHttpsOriginSchema,
  GatewayPrincipalV1Schema,
  WORKSTATION_GATEWAY_CONTRACT_VERSION,
} from "../../v1/index.js";

/**
 * Preview entrances of a Workstation Gateway (PI-D021): other ports of the canonical hostname on
 * which an app relays a development server into a frame of its own page.
 *
 * This is a module of its own on purpose. The base Gateway contract and its verifier stay
 * untouched, so an app that does not use previews is built from the same bytes as before and
 * does not restart when a Gateway learns about them.
 */

/** Canonical Origin only: mints a one-time ticket for one preview origin. */
export const WORKSTATION_GATEWAY_PREVIEW_TICKETS_PATH = "/_gateway/preview/tickets" as const;
/** Preview origin only: turns a ticket into that port's preview session. */
export const WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH = "/_gateway/preview/enter" as const;
/** Upstream path prefix of every preview request. */
export const WORKSTATION_GATEWAY_PREVIEW_UPSTREAM_PREFIX = "/_gateway/preview" as const;

/**
 * One preview port shows one address at a time, so an app that works on many projects wants many:
 * the limits leave room for about fifty per app and a second app beside it.
 */
export const WORKSTATION_GATEWAY_PREVIEW_LIMITS = {
  portsPerApp: 64,
  portsPerGateway: 128,
  ticketTtlSeconds: 30,
  pendingTickets: 256,
  sessions: 1_024,
  bindingCharacters: 128,
  enterPathCharacters: 2_048,
} as const;

/** An opaque value the app chose for one preview slot assignment; the Gateway only carries it. */
export const GatewayPreviewBindingSchema = z
  .string()
  .min(1)
  .max(WORKSTATION_GATEWAY_PREVIEW_LIMITS.bindingCharacters)
  .regex(/^[A-Za-z0-9_-]+$/);

export const GatewayPreviewTicketRequestV1Schema = z.strictObject({
  origin: ExactHttpsOriginSchema,
  binding: GatewayPreviewBindingSchema,
});
export type GatewayPreviewTicketRequestV1 = z.infer<typeof GatewayPreviewTicketRequestV1Schema>;

export const GatewayPreviewTicketResponseV1Schema = z.strictObject({
  version: z.literal(WORKSTATION_GATEWAY_CONTRACT_VERSION),
  ok: z.literal(true),
  ticket: z
    .string()
    .min(32)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
  expiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type GatewayPreviewTicketResponseV1 = z.infer<typeof GatewayPreviewTicketResponseV1Schema>;

/**
 * The principal of a preview-entrance request: the Gateway principal with `origin` set to the
 * preview origin and the binding of the slot it entered. The base principal schema is strict, so
 * a verifier that knows only that schema rejects this one as malformed, before it even compares
 * the Origin.
 */
export const GatewayPreviewPrincipalV1Schema = GatewayPrincipalV1Schema.safeExtend({
  previewBinding: GatewayPreviewBindingSchema,
});
export type GatewayPreviewPrincipalV1 = z.infer<typeof GatewayPreviewPrincipalV1Schema>;
