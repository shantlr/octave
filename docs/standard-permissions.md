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

## On a runner

An agent on a runner works in its sandbox without a question. The person is asked about the rest, and the agent waits for any time:

| Request | Claude Code | Codex |
| --- | --- | --- |
| A command | When Claude Code warns about it, or an `ask` rule of the person on that machine names it. It stays in the sandbox. | When it has to leave the sandbox, with the warning. |
| A network address | Once for each host in a run. Every command can reach it until the run ends. | Each request |
| An edit outside the workspace | Each edit | Each edit |
| A read or search of the file tools outside the workspace | Each read | Reads are free in its sandbox |
| More permissions for the sandbox | Does not exist | For one command, or until its current turn ends |

An answer counts for one request, unless the table says otherwise, and nothing is remembered for the session. The request names every path, and where a link leads.

Octave refuses the rest itself, and notes it as "Blocked by Octave", once for each thing in a run:

- edits of protected files in the workspace, such as those in `.git` and `.claude`
- edits of the project from a discussion, also through a link or through more permissions
- other tools, and requests that do not say clearly what they want

The rules are in `packages/agent-acp/src/runner-question.ts`.

Codex 0.179.0 asks for more permissions only when `exec_permission_approvals` or `request_permissions_tool` is on in its settings on that machine, and both are off by default. Without them it asks to run the whole command outside its sandbox. Its requests for a single address are covered by tests only: with `network_proxy` on, a real Codex refused an unknown address itself.

Until December 2026 Octave refused every request on a runner at once and only counted it.

**Why Claude Code asked about scripts in its sandbox.** `autoAllowBashIfSandboxed` lets a command run without a question, but only after Claude Code has read the command. When a variable or a nested command names a file, it cannot tell which file that is, and asks: "A file named by a variable or nested command can't be checked before it runs", or "A variable in this command can't be checked before it runs". This hit a script saved as `"$TMPDIR/s/core.py"` and loops over files. Plain redirects, `sed -i` and a script on standard input ran. `tools/check-runner-permissions.ts` repeats this on Linux with the real Claude Code.

The rule `allow: ["Bash"]` for implementations answers these questions. The sandbox decides what a command can change, so it is as strict as before, also with `dangerouslyDisableSandbox`. Warnings such as "Dangerous rm operation" and the `ask` and `deny` rules of the person still count.

**Addresses in Claude Code.** A program can open many connections, and tries again after a denial. One question covers all of them, and a denial holds until the agent starts another command. A command that takes too long goes on in the background while the question is open. When the program gives up by itself before the answer, the agent does not notice an "Allow", so Octave tells it in another turn of the same run.

**Who refused.** Both adapters report every refusal as one by the person. `runnerRules` goes along with each message and says which kinds the person decides about. Codex often offers only a refusal that ends its turn, and then goes on in another turn that names who refused. After refusals by Octave alone, this happens at most 20 times in a run.

On a Mac, the sandbox of Claude Code keeps `curl` from the service that knows its certificates, so an allowed `https` address can still fail there. Linux does not have this problem.
