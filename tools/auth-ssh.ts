import { spawn } from "node:child_process";

export function sshOptions(config: string) {
  return ["-F", config, "-oBatchMode=yes", "-oConnectTimeout=5", "-oForwardAgent=no", "-oForwardX11=no"];
}

// Only the provider's CLI and the user's terminal see interactive input and output.
export function loginSession(config: string, command: string, interactive: boolean, signal: AbortSignal, forwards?: string[]) {
  const child = spawn("/usr/bin/ssh", [
    ...sshOptions(config), ...(forwards ?? ["-oClearAllForwardings=yes"]),
    interactive ? "-tt" : "-T", "fixture", command,
  ], { stdio: interactive ? "inherit" : "ignore", signal, ...(interactive ? {} : { timeout: 15000 }) });
  return new Promise<number | null>((resolve, reject) => {
    // Aborting can emit error before the process has released the listeners.
    let failure: Error | undefined;
    child.once("error", error => { failure = error; });
    child.once("close", code => {
      if (failure) reject(failure);
      else resolve(code);
    });
  });
}
