# Standard permissions

Brainstorm and Implementation use Standard by default. Implementation keeps a project's explicit Auto choice. Claude loads Bash sandbox settings at startup, so switching a running Claude Auto session to Standard takes effect on the next run.

## What asks, and what goes on afterwards

Whenever the person can allow something, Octave asks instead of refusing. This holds for both agents, in discussions and implementations, here and on a runner.

| What stopped it | What happens |
| --- | --- |
| The sandbox, and the agent requests to leave it | One question for that command, with the warning |
| The sandbox, and the agent does not request anything | At the end of the turn, Octave looks for the block in the records of macOS. The same run then goes on, and the agent asks. |
| A limit of Octave, such as an edit outside the workspace, a protected file or an attached repository | One question with a warning |
| A request that does not say all of what it wants, such as an edit through a link that leads nowhere | "Blocked by Octave". Nobody could decide about it, and the agent hears why. |
| The computer, as for a file that only an administrator can read | No question, because no permission in Octave changes it. The agent explains it. |
| A request to run all of a command again that the sandbox had stopped partway | Octave holds it back once, without a question. The same run goes on, and the agent looks at what is done and requests only the missing part. |
| An ordinary failure | No question |
| A denial | It stays denied. The agent does the rest of the work and says what is left. |
| A question that nobody answered | Neither a permission nor a denial. The next message tells the agent which questions these were. |

Drafts of a brief still refuse everything beyond reading, because nobody can answer there.

Octave never runs, repeats or allows a command by itself. After an "Allow", the agent goes on without a further message. A command that never started or only reads runs again as it was. When it can have changed something, the agent first looks at what it completed, and requests only the missing part. A real Codex once requested all of `echo one >> steps.txt && touch …` again in spite of these instructions, so Octave holds back the first such request itself. A single command such as `touch` is never held back, and neither is the second request, because the agent can be right. Octave remembers this until the run ends. The rules for the agent are one text, `askRules` in `packages/agent-acp/src/instructions.ts`, for new and resumed sessions.

**How Octave tells a sandbox block from other failures.** The words in an output prove nothing. Codex writes "Command denied by sandbox" below any failed command whose output sounds like it, also for an ordinary file permission or for a program that only prints these words. Claude Code shows only the output. macOS however records every operation that a sandbox stopped. `packages/agent-acp/src/sandbox-denials.ts` uses the words only to choose the failed commands that are worth a look. Only a record about the same command, from the time when it ran, makes the run go on. Each command comes up once, and at most five turns of a run start this way. Linux keeps no such records, so on a runner only the agent itself can ask.

`packages/agent-acp/test/sandbox-recovery.test.ts` runs the installed agents in their real sandboxes, with a scripted model and without an account. It covers a blocked process check, a command that was stopped after its first write, a denial, an unanswered question in a resumed session, and failures that only sound like a block.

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

Codex keeps its sandbox. Its explicit process retry includes a shell invocation and working directory. Only an exact match is eligible for a one-time decision. Every other command that needs to leave the sandbox asks with the warning. Octave cannot inspect or veto operations Codex executes entirely within its sandbox. In particular, Standard cannot guarantee confinement of all native reads or execution of only trusted programs within that sandbox. The project path and executable checks govern automatic grants by Octave. A filesystem check at approval time cannot pin a file against concurrent replacement.

In Implementation, Git, outbound requests and local HTTP checks have no automatic grants from Standard. In Brainstorm, Git runs in the sandbox like any other command, where it can read an attached repository and cannot change it. An outbound request of Claude Code asks about the address. Codex requests to run such a command outside its sandbox. Run `pnpm live:permissions --rehearse` for the harness and `pnpm live:permissions` for both agents.

One boundary remains unverified for Claude Implementation. During an edit and commit in a linked worktree, the original repository acquired an empty `.claude/.cc-writes` directory. The native Bash deny-write rule did not prevent that provider metadata. The live test still compares the complete original fingerprint, including empty directories. An explicit outside write was denied.

## On a runner

An agent on a runner works in its sandbox without a question. The person is asked about the rest, and the agent waits for any time:

| Request | Claude Code | Codex |
| --- | --- | --- |
| A command | When Claude Code warns about it, or an `ask` rule of the person on that machine names it. It stays in the sandbox. With `dangerouslyDisableSandbox` it asks with the warning. | When it has to leave the sandbox, with the warning. |
| A network address | Once for each host in a run. Every command can reach it until the run ends. | Each request |
| An edit outside the workspace, of a protected file such as those in `.git` and `.claude`, or of the project from a discussion | Each edit, with a warning | Each edit, with a warning |
| A read or search of the file tools outside the workspace | Each read | Reads are free in its sandbox |
| Another tool | Each request, with all of its input | Does not exist |
| More permissions for the sandbox | Does not exist | For one command, or until its current turn ends |

An answer counts for one request, unless the table says otherwise, and nothing is remembered for the session. The request names every path, and where a link leads.

Octave refuses only a request that does not say clearly what it wants, and notes it as "Blocked by Octave", once for each thing in a run. The rules are in `packages/agent-acp/src/permission-question.ts`, and they are the same on this Mac.

Codex 0.179.0 asks for more permissions only when `exec_permission_approvals` or `request_permissions_tool` is on in its settings on that machine, and both are off by default. Without them it asks to run the whole command outside its sandbox. Its requests for a single address are covered by tests only: with `network_proxy` on, a real Codex refused an unknown address itself.

Until December 2026 Octave refused every request on a runner at once and only counted it.

**Why Claude Code asked about scripts in its sandbox.** `autoAllowBashIfSandboxed` lets a command run without a question, but only after Claude Code has read the command. When a variable or a nested command names a file, it cannot tell which file that is, and asks: "A file named by a variable or nested command can't be checked before it runs", or "A variable in this command can't be checked before it runs". This hit a script saved as `"$TMPDIR/s/core.py"` and loops over files. Plain redirects, `sed -i` and a script on standard input ran. `tools/check-runner-permissions.ts` repeats this on Linux with the real Claude Code.

The rule `allow: ["Bash"]` for implementations answers these questions. The sandbox decides what a command can change, so it is as strict as before. A command with `dangerouslyDisableSandbox` asks, because `ask: ["Bash(dangerouslyDisableSandbox:true)"]` comes before `allow`. Warnings such as "Dangerous rm operation" and the `ask` and `deny` rules of the person still count.

**Addresses in Claude Code.** A program can open many connections, and tries again after a denial. One question covers all of them, and a denial holds until the agent starts another command. A command that takes too long goes on in the background while the question is open. When the program gives up by itself before the answer, the agent does not notice an "Allow", so Octave tells it in another turn of the same run.

**Who refused.** Both adapters report every refusal as one by the person. `runnerRules` goes along with each message and says which kinds the person decides about. Codex often offers only a refusal that ends its turn, and then goes on in another turn that names who refused. After refusals by Octave alone, this happens at most 20 times in a run.

On a Mac, the sandbox of Claude Code keeps `curl` from the service that knows its certificates, so an allowed `https` address can still fail there. Linux does not have this problem.
