# Working on Octave

## Always finish with live tests

Before you report that work is ready, run it with the real Claude Code and Codex. Patrick has approved this for good, so do not ask first. Work that no agent run can reach, such as documents or pure styling, needs none. Say so in the report.

1. Pass `pnpm typecheck`, `pnpm test` and the end-to-end scenarios of the change first. They cost nothing.
2. Run the live tests that touch the change. The list is in the [README](README.md#check). `pnpm live:desktop` belongs to every change in how messages are sent, sessions continue or agents are switched.
3. If none covers the new behavior, add one beside the others in `packages/agent-acp/live`. Give it `--rehearse`, which plays the agents, and rehearse before the real run.
4. When one fails, find the cause before you run it again. After two fixes that did not help, add logs first.
5. Report what ran, what the agents answered, the tokens, and what was not tried. Write "skipped" and why when a live test could not run.

Limits that stay:

- `pnpm live usage` shows the shared count. The limit is 20 million tokens in 24 hours for all worktrees together, and one live test runs at a time. Only Patrick raises it. Never raise it yourself, go around it or use another ledger. When it is reached, skip and say so.
- Every test reserves its tokens before it sends, and reports truthfully what it used.
- Use the small models and short messages that the existing tests use.
- Only invented content, in a disposable profile with a hidden window. Never private history or the personal profile.
- Only the existing subscription login. Never an API key or paid extra usage.
- Delete the sessions of the test afterwards.

More about this is in [docs/agent-testing.md](docs/agent-testing.md).
