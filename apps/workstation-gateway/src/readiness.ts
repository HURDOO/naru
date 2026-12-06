import type { TlsMaterialLifecycleStatus } from "@naru/tls-material";

export interface GatewayReadiness {
  readonly ready: boolean;
  readonly checks: {
    readonly storage: boolean;
    readonly auth: boolean;
    readonly registry: boolean;
    readonly tls?: boolean;
    /** Present only with configured preview ports: every preview listener is accepting. */
    readonly preview?: boolean;
  };
  readonly tlsMaterial?: TlsMaterialLifecycleStatus;
}
