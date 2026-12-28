# Testing Octave with real agent behavior

Development scenarios and limited subscription-backed testing are agreed directions. The limits below are proposed defaults. No provider has been connected or charged by this study.

## Three layers

| Layer | Example | When to run |
| --- | --- | --- |
| Scripted agent | Force a late chunk, duplicate event, expired permission or abrupt exit | Every relevant change |
| Recorded adapter | Replay a real Codex or Claude Code exchange through Octave's ACP client and desktop UI | Every relevant change, offline |
| Live adapter | Verify current authentication, startup, streaming, cancellation or changed provider behavior | Always before work is reported as ready, when an agent run can reach the change. Also early, to discover real limitations or reproduce a provider-specific bug |

A passing replay proves how Octave handles that recording. It cannot prove the current provider still behaves that way. Breaking a CSS selector or fixing a sidebar layout never needs a live model call.

## Capture once, replay offline

    Temporary fixture project -> real adapter -> Octave ACP client
                                       |
                                sanitized capture
                                       |
    Same fixture project -> replay process -> same Octave ACP client

Record at the transport boundary before the UI combines updates. Use the existing [ACP stdio framing](https://agentclientprotocol.com/protocol/transports). A replay process impersonates the adapter with no model, shell, tools, network or credentials. Feed messages through the production parser. Match outgoing methods and relevant arguments, map new IDs to recorded IDs, and fail on unexpected requests. A mismatch never falls through to a live agent.

- Start with a synthetic project containing a tiny text file. Ask the agent to read the file and summarize it in one sentence. If it issues a permission request, record its shape. Force the permission path in a scripted test as well.
- Store one manifest per scenario with provider, adapter version, protocol version, fixture revision, expected observations and whether the recording is complete. Store frames as timestamped JSON Lines with direction and relative time. Preserve text deltas, tool stages and logical ID relationships. Record read boundaries separately for parser stress tests.
- Replace identifying values consistently before writing. Allow only known fields and synthetic content. Exclude credentials, environment variables, private paths, real project content, hidden reasoning, account identifiers and arbitrary tool output. Drop or quarantine unsupported events in memory for review. Avoid raw disk dumps. Only reviewed sanitized fixtures enter source control.
- Preserve timing for visual inspection. Use a virtual clock for fast tests. Inject a disconnect or replayed prefix to verify recovery. Replaying a permission request may display the request but can never perform the action.
- Keep routine fixtures small. Generate large synthetic traces by repeating safe chunks with fresh IDs. Store recordings once per scenario and provider version, never once per application run. Keep diagnostic traces bounded and separate from reusable fixtures.

Historical [ACP session loading](https://agentclientprotocol.com/protocol/session-setup) depends on adapter capabilities. A captured transport exchange also covers startup, client responses, timing and disconnects that history alone may omit.

## Shared live allowance

Changes to agent behavior finish with relevant live tests, without asking first. UI checks can use Playwright with simulated agents. [AGENTS.md](../AGENTS.md) has the steps.

The user wants more freedom to investigate real provider behavior. The previous two-attempt daily ceiling was too restrictive. Shared usage monitoring across worktrees is agreed. Distinguish interactive debugging from unattended maintenance. The limit is 50 million tokens in any 24 hours (5 million until 2026-12-26, 20 million until 2026-12-27, 30 million until 2026-12-28), and there is none on the number of tests. In return, every test has to report truthfully what it used. Other numerical settings remain proposals.

For a concrete investigation, try a short series of live probes. Each probe should have a purpose, such as reproducing the symptom, isolating a capability gap or checking a fix. Capture a sanitized fixture when useful. After two unsuccessful fixes, collect diagnostic evidence before another attempt. Replays handle routine regressions. Use live verification again where the real adapter matters.

- At most three live tests at a time, in all worktrees together. The next one waits. Suggest a checkpoint after five short probes per investigation, with a configurable shared usage budget and no automatic retries. Reserve an attempt atomically before starting the provider. Count failed attempts. A crash must not refund an attempt.
- Use one local test launcher with a per-user ledger outside all checkout and disposable profile directories. Use a mock ledger for tests of the limiter. If the real ledger is unavailable or the deadline cannot be enforced, skip the live run and explain why.
- Use a new short session, a fixed small prompt and a synthetic working directory. Allow only the specific read needed for the scenario. Disable unrelated integrations and tools. Use a scenario-specific timeout, initially 60 seconds for small probes, and terminate only the owned process tree. Enforce output limits where available.
- Use an existing supported subscription login only. Never fall back to metered API credentials or another provider. When the billing route is unclear, skip live execution. Keep login material out of profiles, fixtures and logs.
- Record the reason, attempt count, elapsed time, stop reason and reported usage when available. Show missing or partial usage as unknown, and count it as the whole token limit of the test. A test that completes without a whole report fails. Request and time limits cannot guarantee an exact token or subscription quota ceiling. Never estimate a percentage of the user's remaining plan from token counts.
- No live calls for unattended CI, application launches or replay failures. A test skipped for budget reasons is labeled skipped. The shared ledger covers this machine only. Remote runners use replay until coordination exists.

## First proof

Capture one synthetic session on one provider. Disable credentials and network. Replay concurrently in two real desktop instances with different run IDs. Interrupt one replay and let the other finish. Assert zero live launches, one final response in the uninterrupted instance, no duplicate tool cards, isolated drafts and no permission side effects. Then race two launchers against one remaining simulated allowance and verify only one can reserve it.
