# Standard permissions

Brainstorm and Implementation use Standard by default. Implementation keeps a project's explicit Auto choice. Claude loads Bash sandbox settings at startup, so switching a running Claude Auto session to Standard takes effect on the next run.

## Live baseline

Before enabling the policy, the Octave connector ran separate single-process ps and top samples and a numeric TCP listener query on macOS. The harness denied every prompt.

| Adapter | Mode | ps and top | lsof | User prompts | Tokens |
| --- | --- | --- | --- | --- | --- |
| Claude Code | Brainstorm | No terminal | No terminal | 0 | 16,257 |
| Claude Code | Implementation | Blocked | Blocked | 3 | 21,390 |
| Codex | Brainstorm | Sandbox blocked | Ran | 0 | 67,147 |
| Codex | Implementation | Sandbox blocked | Ran | 0 | 52,128 |

## Enforcement and verification

Run `pnpm live:diagnostics --rehearse` for the harness and `pnpm live:diagnostics` for the subscription-backed checks. The latter denies a request for PID 1's arguments, resumes the session and checks CPU inspection, the owner of a temporary TCP listener and nine read-only commands. No connection to that listener is needed. Codex may cancel the current turn on denial.

The shared command forms live in `packages/agent-acp/src/diagnostics.ts`. Use individual commands and absolute system paths. Claude's sandbox hides process information. Its narrow exclusions restore visibility, while the native Bash ask rule routes even normally silent commands through Octave before execution. A probe with echo confirmed this behavior. In Brainstorm, Octave answers by itself for every command that stays in the sandbox, and asks when one could run `ps`, `top` or `lsof` in a form that is not on the list. In Implementation, every command without an automatic grant asks. Claude's Bash payload omits the current directory, so it cannot support remembered development commands.

Codex keeps its sandbox. Its explicit process retry includes a shell invocation and working directory. Only an exact match is eligible for a one-time decision. Other commands, including listener queries, get no new sandbox exception. Octave cannot inspect or veto operations Codex executes entirely within its sandbox. In particular, Standard cannot guarantee confinement of all native reads or execution of only trusted programs within that sandbox. The project path and executable checks govern automatic grants by Octave. A filesystem check at approval time cannot pin a file against concurrent replacement.

In Implementation, Git, outbound requests and local HTTP checks have no automatic grants from Standard. In Brainstorm, Git runs in the sandbox like any other command, where it can read an attached repository and cannot change it. Outbound requests fail there. Run `pnpm live:permissions --rehearse` for the harness and `pnpm live:permissions` for both agents.

One boundary remains unverified for Claude Implementation. During an edit and commit in a linked worktree, the original repository acquired an empty `.claude/.cc-writes` directory. The native Bash deny-write rule and file-tool write restriction did not prevent that provider metadata. The live test still compares the complete original fingerprint, including empty directories. An explicit outside write was denied.
