import type { ServerOptions } from "node:https";
import type { Socket } from "node:net";
import type { TlsMaterialLifecycleStatus } from "@naru/tls-material";
import type { GatewaySecureConnectionServer } from "./source-policy.js";

export interface GatewayRawConnectionServer {
  prependListener(event: "connection", listener: (socket: Socket) => void): unknown;
}

export interface GatewayBrowserServerPort {
  readonly server: GatewaySecureConnectionServer & GatewayRawConnectionServer;
  listen(options: { readonly host: string; readonly port: number }): Promise<string>;
}

export interface GatewayBrowserListenerAdapter {
  readonly kind: "loopback-proxy" | "direct-private-tls";
  readonly httpsOptions?: ServerOptions;
  listen(server: GatewayBrowserServerPort): Promise<void>;
  /**
   * Binds a preview entrance (PI-D021) on another port of the same exact address, under the same
   * source admission and TLS material as the canonical listener. Direct private TLS only.
   */
  listenPreview?(server: GatewayBrowserServerPort, port: number): Promise<void>;
  close?(): void;
  tlsStatus?(): TlsMaterialLifecycleStatus;
}
