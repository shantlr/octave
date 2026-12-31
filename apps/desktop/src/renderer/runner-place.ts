import type { Discussion, RunnerMachine } from "@octave/contracts";

/** Undefined for a session on this Mac. `below` are the implementations that a folded discussion speaks for. */
export function describeRunner({ runnerId }: Discussion, below: readonly Discussion[], runners: readonly RunnerMachine[] = []) {
  const nameOf = (id: string) => runners.find(runner => runner.id === id)?.name ?? "an unknown runner";
  if (runnerId) return `Runs on ${nameOf(runnerId)}`;
  const counts = new Map<string, number>();
  for (const { runnerId } of below) if (runnerId) counts.set(runnerId, (counts.get(runnerId) ?? 0) + 1);
  if (!counts.size) return undefined;
  const [first, ...others] = Array.from(counts, ([id, count]) => ({ count, name: nameOf(id) }));
  const sessions = below.length === 1 ? "implementation" : "implementations";
  return [`${first!.count} of ${below.length} ${sessions} on ${first!.name}`, ...others.map(({ count, name }) => `${count} on ${name}`)].join(", ");
}
