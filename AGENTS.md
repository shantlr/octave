# Working on Octave

## Prefer deterministic fixes

When possible, prevent recurring problems in code through automation, validation or safeguards. Avoid relying on people or agents to remember a manual step. Use written instructions for decisions that need judgment or steps that cannot be automated.

## Always finish with live tests

Before you report that work is ready, run it with the real Claude Code and Codex. Patrick has approved this for good, so do not ask first. Work that no agent run can reach, such as documents or pure styling, needs none. Say so in the report.

1. Pass `pnpm typecheck`, `pnpm test` and the end-to-end scenarios of the change first. They cost nothing. On macOS, run the full suite with process inspection allowed (`/bin/ps` and `lsof`).
2. Run the live tests that touch the change. The list is in the [README](README.md#check). `pnpm live:all desktop memory` runs several side by side. `pnpm live:desktop` belongs to every change in how messages are sent, sessions continue or agents are switched.
3. If none covers the new behavior, add one beside the others in `packages/agent-acp/live`. Give it `--rehearse`, which plays the agents, and rehearse before the real run.
4. When one fails, find the cause before you run it again. After two fixes that did not help, add logs first.
5. Report what ran, what the agents answered, the tokens, and what was not tried. Write "skipped" and why when a live test could not run.

Limits that stay:

- `pnpm live usage` shows the shared count. The limit is 30 million tokens in 24 hours for all worktrees together, and at most three live tests run at a time. The ledger enforces both, and a fourth test waits for its turn. Only Patrick raises them. Never raise them yourself, go around them or use another ledger. When the tokens are used up, skip and say so.
- Every test reserves its tokens before it sends, and reports truthfully what it used.
- Use the small models and short messages that the existing tests use.
- Only invented content, in a disposable profile with a hidden window. Never private history or the personal profile.
- Only the existing subscription login. Never an API key or paid extra usage.
- Delete the sessions of the test afterwards.

More about this is in [docs/agent-testing.md](docs/agent-testing.md).

## Keep real projects unrecognizable

This repository is public. That covers code, tests, sample data, documents, screenshots, recordings and commit messages.

- Invent sample content. Never copy code, text, tickets, data or decisions from a real project, and do not open one to make a sample more realistic.
- Keep samples generic, so that they would fit any company in the field. Leave out how a real project is built, how its parts work together, its rules and its plans.
- The project names already in the samples may stay. Add no details to them. Use made-up names for new projects, repositories, people and companies.
- Never include company or customer names, internal addresses, ticket numbers, email addresses, personal paths or keys.
- Take screenshots only from a disposable profile with sample data, and look at each one before you commit it.
- When a real case is needed to explain a bug, describe it in general terms. If unsure, leave it out and ask Patrick.
