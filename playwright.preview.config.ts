import { defineConfig } from "@playwright/test";

/**
 * The browser Pane end to end (AP-D054, PI-D021): a real browser, a Workstation Gateway with
 * preview entrances, a gateway-managed Naru and a Vite development server, all on loopback.
 * Two copies run: one plain, one with the Agent Platform on for the screens that show an
 * agent's address. Build the web first with `NARU_APP_BASE_PATH=/`; `pnpm test:e2e:preview`
 * does both.
 */
// Two copies take twenty ports from here; the other Playwright configs use 4474 and 4990-4992.
const canonicalPort = readPort(process.env.NARU_PREVIEW_E2E_PORT, 4_880);
const agentCanonicalPort = canonicalPort + 10;
process.env.NARU_PREVIEW_E2E_PORT = String(canonicalPort);
process.env.NARU_PREVIEW_E2E_CONTROL = controlOrigin(canonicalPort);
process.env.NARU_PREVIEW_E2E_AGENT_CONTROL = controlOrigin(agentCanonicalPort);

export default defineConfig({
  testDir: "tests/preview",
  testMatch: ["browser-pane.spec.ts", "agent-preview.spec.ts"],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 60_000,
  use: {
    channel: "chrome",
    // The fixture certificate is made for this run and signed by nothing.
    ignoreHTTPSErrors: true,
    // Private ingress needs a hostname Origin; this one exists only inside the test browser.
    launchOptions: { args: ["--host-resolver-rules=MAP preview-e2e.example.test 127.0.0.1"] },
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node --import tsx tests/preview/harness.ts",
      url: `${controlOrigin(canonicalPort)}/ready`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { NARU_PREVIEW_E2E_PORT: String(canonicalPort) },
    },
    {
      command: "node --import tsx tests/preview/harness.ts",
      url: `${controlOrigin(agentCanonicalPort)}/ready`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { NARU_PREVIEW_E2E_PORT: String(agentCanonicalPort), NARU_PREVIEW_E2E_AGENT: "1" },
    },
  ],
});

function controlOrigin(port: number): string {
  return `http://127.0.0.1:${port + 6}`;
}

function readPort(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1_024 || parsed > 65_000) {
    throw new Error("NARU_PREVIEW_E2E_PORT must be an unprivileged TCP port.");
  }
  return parsed;
}
