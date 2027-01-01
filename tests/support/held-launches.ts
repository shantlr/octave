import type { Instance } from "./lab.ts";

/** Holds every launch at the IPC boundary, until the test lets it fail. After `release`, launches reach the real core. */
export async function holdLaunches(octave: Instance) {
  await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const shared = globalThis as unknown as { launches: { asked: number; isReleased: boolean; fail?: () => void } };
    shared.launches = { asked: 0, isReleased: false };
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => {
      if (input.type !== "implementation.launch") return original(event, input);
      shared.launches.asked += 1;
      if (shared.launches.isReleased) return original(event, input);
      return new Promise((_, reject) => {
        shared.launches.fail = () => reject(new Error("Launch interrupted"));
      });
    });
  });
  return {
    asked: () => octave.app.evaluate(() => (globalThis as any).launches.asked as number),
    fail: () => octave.app.evaluate(() => (globalThis as any).launches.fail()),
    release: () => octave.app.evaluate(() => { (globalThis as any).launches.isReleased = true; }),
  };
}
