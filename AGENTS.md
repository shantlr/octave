# Working on Octave

## Design and review changes

For sidebar logo changes, use [Octave logo motion](.agents/skills/octave-logo-motion/SKILL.md) and its interactive reference.

When a mockup is provided, match it closely unless the person asks for a departure. Compare the running UI side by side with the mockup at the same size and in the same states. Check layout, spacing, typography, colors and interactions. Fix discrepancies within scope and verify again. If the reference is unavailable, say what remains unverified.

Use the [engineering principles and review checklist](docs/engineering-principles.md) when designing or reviewing a change. Split code where responsibilities or state lifetimes differ. Treat file size as a prompt to inspect the code. Check what happens to user input when an operation fails, arrives late or outlives its screen.

Before finishing any Octave implementation, including resumed work, review the full diff against the request. Include commits, uncommitted changes and new files. Look for bugs, regressions, missed edge cases and gaps in test coverage.

Fix in-scope findings without waiting for another request or approval. Preserve the user's edits and leave unrelated issues untouched. Select and run the [checks that apply](#match-verification-to-the-change) automatically. Review each fix and rerun affected checks until they pass and no in-scope findings remain, or a genuine blocker prevents progress.

Ask the user only when a decision is needed. Report what you fixed, which checks passed or failed, what you skipped and why, and anything unresolved.

## Fix bugs at their source

Investigate the root cause of every bug. Reproduce the failure when possible, trace where the system first allowed the wrong behavior and check which other paths share that cause. After two unsuccessful fixes, add targeted logs before trying another fix.

Prefer the smallest design change that prevents the whole class of failure. If several callers must remember the same check or sequence, reconsider who owns the state or operation. Redesign that boundary when it can make the mistake impossible. Keep necessary validation at the boundary. Reserve written guidance for decisions that require judgment.

Add a regression check and report the root cause and how you verified the fix. If a change only limits the damage, describe it as a mitigation and explain what remains unresolved.

## Match verification to the change

Run relevant unit and integration tests for logic changes. For UI changes, run the affected Electron scenarios. For changes to agent interactions, include the relevant live tests. Combine these checks when a change spans multiple areas.

For every UI change, capture screenshots of the affected states during the Electron tests using a disposable profile and sample data. Inspect the screenshots and show them in the final response alongside the test results. Label each state so the person can quickly compare them.

Show each screenshot as a Markdown image, such as `![Model list open](test-reports/screenshots/model-list.png)`. A link or a folder path is not enough. Save them in `test-reports/screenshots/`, which Git ignores.

For a UI check, run the affected Playwright scenarios in Electron. For example, `pnpm check --scenario workspace --grep "fades both ways"` checks motion and reduced motion. A request to inspect rendering, layout or animation can finish there. Use simulated agents for UI states. Screenshots disable animations, so verify motion during the transition.

While editing, run focused test files and affected scenarios with `pnpm check`. Repeat only the failing checks while diagnosing a problem. For completed code changes, pass the affected scenarios, then run `pnpm check --finish` once after the last edit. This runs lint, typecheck and all unit and integration tests, but no Electron scenarios. On macOS, allow process inspection (`/bin/ps` and `lsof`).

When a run ends with `[sleep]`, the Mac slept meanwhile. Its failures say nothing about the change, so repeat the run before you look for a cause.

When a test already fails on main, report it as a problem to fix. Do not fix it inside your own change.

Use real Claude Code and Codex when the change affects how Octave interacts with agents. Patrick has approved these runs, so do not ask first. Skip live tests for presentation, test tooling and other changes independent of real agent behavior.

1. Add the relevant `--live` options to the finish command. For example, `pnpm check --finish --live desktop --live steering` runs both in parallel after the local checks pass. See the [check commands](docs/development.md#check). Include desktop for changes to message delivery, session continuity or agent switching.
2. If none covers the new behavior, add one beside the others in `packages/agent-acp/live`. Give it `--rehearse`, which plays the agents, and rehearse before the real run.
3. When one fails, find the cause before you run it again.
4. Report what ran, what the agents answered, the tokens, and what was not tried. Write "skipped" and why when a live test could not run.

Limits that stay:

- `pnpm live usage` shows the shared count. The limit is 50 million tokens in 24 hours for all worktrees together, and at most three live tests run at a time. The ledger enforces both, and a fourth test waits for its turn. Only Patrick raises them. Never raise them yourself, go around them or use another ledger. When the tokens are used up, skip and say so.
- Every test reserves its tokens before it sends, and reports truthfully what it used.
- Use the small models and short messages that the existing tests use.
- Only invented content, in a disposable profile with a hidden window. Never private history or the personal profile.
- Only the existing subscription login. Never an API key or paid extra usage.
- Delete the sessions of the test afterwards.

More about this is in [docs/agent-testing.md](docs/agent-testing.md).

## Write Conventional Commits

Every commit and every squash message in this repository follows [Conventional Commits](https://www.conventionalcommits.org): `type(scope): subject`. This also applies where older commits look different.

- Use `feat` for something new, `fix` for a bug, and otherwise `docs`, `refactor`, `perf`, `test`, `build`, `ci` or `chore`. The scope names the part of Octave.
- Write the subject in the imperative, in lowercase and without a period. For example, `feat(merge): support squash merges` or `fix(cleanup): preserve unmerged branches`.
- Add a body only when the reason is not clear from the subject. Mark a breaking change with `!` before the colon.

## Keep real projects unrecognizable

This repository is public. That covers code, tests, sample data, documents, screenshots, recordings and commit messages.

- Invent sample content. Never copy code, text, tickets, data or decisions from a real project, and do not open one to make a sample more realistic.
- Keep samples generic, so that they would fit any company in the field. Leave out how a real project is built, how its parts work together, its rules and its plans.
- The project names already in the samples may stay. Add no details to them. Use made-up names for new projects, repositories, people and companies.
- Never include company or customer names, internal addresses, ticket numbers, email addresses, personal paths or keys.
- Take screenshots only from a disposable profile with sample data, and look at each one before you commit it.
- When a real case is needed to explain a bug, describe it in general terms. If unsure, leave it out and ask Patrick.
