/**
 * The program that runs agents in the background. It is one file without dependencies, and Octave takes the same one to a runner.
 *
 *     supervise <journal>, execute <journal> <attempt>   the two processes of a run
 *     create <journal> [<adapters>], serve <journal> [<adapters>]   on a runner, called over SSH
 *     codex <codex> <arguments>                          on a runner, between the adapter and Codex
 */
const [, entry, role, file, adapters] = process.argv;

if (role === "codex") {
  const { relayCodex } = await import("@octave/agent-acp");
  process.exit(await relayCodex(process.argv.slice(3)));
} else if (role === "create" || role === "serve") {
  const { create, serve } = await import("./serve.ts");
  await (role === "create" ? create : serve)(file!, entry!, adapters);
  process.exit(0);
} else await import("./runner.ts");

export {};
