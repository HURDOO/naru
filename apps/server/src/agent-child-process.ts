import { spawn } from "node:child_process";

/**
 * Run an interactive agent CLI on the launcher's PTY and forward stop signals. The shared PTY
 * delivers interactive input (including Ctrl-C) to the child directly.
 */
export function runAgentChild(
  executable: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  launchFailedMarker: string,
): Promise<number> {
  return new Promise<number>((resolve) => {
    const child = spawn(executable, [...args], {
      cwd: process.cwd(),
      env: environment,
      stdio: "inherit",
    });
    let settled = false;
    let stopTimer: NodeJS.Timeout | null = null;
    const stop = (): void => {
      if (settled || stopTimer !== null) return;
      child.kill("SIGTERM");
      stopTimer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    };
    const interrupt = (): void => {
      // The shared PTY delivers interactive input to the agent child.
    };
    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      if (stopTimer !== null) clearTimeout(stopTimer);
      process.off("SIGTERM", stop);
      process.off("SIGHUP", stop);
      process.off("SIGINT", interrupt);
      resolve(exitCode);
    };
    process.on("SIGTERM", stop);
    process.on("SIGHUP", stop);
    process.on("SIGINT", interrupt);
    child.once("error", () => {
      process.stderr.write(`${launchFailedMarker}\n`);
      finish(1);
    });
    child.once("exit", (code) => finish(code ?? 1));
  });
}
