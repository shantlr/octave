import type { Instance } from "./lab.ts";

/** Keeps the answers of these commands back until they are let go, and counts the ones that are kept. */
export async function holdAnswers({ app }: Instance) {
  await app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const gate = { held: [] as string[], failed: [] as string[], asked: [] as { type: string }[], answered: [] as string[], refused: [] as string[], waiting: [] as { type: string; go: () => void }[] };
    Object.assign(globalThis, { gate });
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      gate.asked.push(input);
      if (gate.failed.includes(input.type)) {
        gate.refused.push(input.type);
        throw new Error("No answer");
      }
      const result = await original(event, input);
      if (gate.held.includes(input.type)) await new Promise<void>((go) => gate.waiting.push({ type: input.type, go }));
      gate.answered.push(input.type);
      return result;
    });
  });
  const set = (held: string[], failed: string[] = []) => app.evaluate((_, next) => {
    const { gate } = globalThis as any;
    Object.assign(gate, next, { answered: [] });
    for (const answer of gate.waiting.filter(({ type }: { type: string }) => !next.held.includes(type))) answer.go();
    gate.waiting = gate.waiting.filter(({ type }: { type: string }) => next.held.includes(type));
  }, { held, failed });
  const answered = (type: string) => app.evaluate((_, name) => (globalThis as any).gate.answered.filter((one: string) => one === name).length as number, type);
  const waiting = (type: string) => app.evaluate((_, name) => (globalThis as any).gate.waiting.filter((one: { type: string }) => one.type === name).length as number, type);
  const refused = (type: string) => app.evaluate((_, name) => (globalThis as any).gate.refused.filter((one: string) => one === name).length as number, type);
  /** Each command of these types since the gate is there, in order. */
  const asked = (...types: string[]) => app.evaluate((_, names) => (globalThis as any).gate.asked.filter(({ type }: { type: string }) => names.includes(type)) as { type: string; discussionId?: string }[], types);
  return { set, answered, waiting, refused, asked };
}
