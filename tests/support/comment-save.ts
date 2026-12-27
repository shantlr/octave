import type { Instance } from "./lab.ts";

/** Hold one save at the IPC boundary until the test rejects it. A retry reaches the real core. */
export async function delayNextComment(octave: Instance) {
  await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const shared = globalThis as unknown as { failSave?: () => void };
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => {
      if (input.type !== "comment.save" || shared.failSave) return original(event, input);
      return new Promise((_, reject) => {
        shared.failSave = () => reject(new Error("Save interrupted"));
      });
    });
  });
  return () => octave.app.evaluate(() => (globalThis as unknown as { failSave: () => void }).failSave());
}
