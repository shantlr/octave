# What should the next discussion know?

A product proposal for M1, separate from the [M0 handoff](M0.md). The goal is to switch projects, agents and days without having to curate notes or correct the same misunderstanding repeatedly.

## Start with this conversation

Imagine opening a fresh Octave discussion and asking for the next sidebar iteration. The first reply could be as short as this.

> I’ll keep Original Grid and the stable project order. I’d like to try a shorter label for pending reviews so long project names stay readable. The folded-project count is visible in the study. I haven’t verified it in the desktop app.

The reply uses three different kinds of evidence. A preference guides the design. A prototype demonstrates a behavior. The desktop implementation is unknown. A single status for the whole feature would lose that distinction.

| Source in our discussion | What a new agent should carry forward |
| --- | --- |
| “ok lets continue with electron + typescript” and approval of React | Settled project stack. The earlier browser-first proposal is superseded. |
| “feel like i prefer the original one” | Original Grid is the design baseline. Typography and individual details are open to refinement. |
| The Immersive comparison screenshot | An explored alternative. Bring it back when asked about earlier directions. |
| The planning commit on main | The plan landed. Desktop execution still needs evidence. |
| “yes continue” after several suggestions | Continue the immediate task. Do not treat every suggestion as an accepted policy, including the proposed testing allowance. |

## One problem, several independent outcomes

    Problem     Hard to see pending reviews across projects
       |
       +-- Direction A   Sort by activity      set aside
       +-- Direction B   Stable sidebar        preferred
                            |
                            +-- A2             approved for handoff
                            +-- A3             later draft
                            +-- D1             dropped experiment

The revision IDs above are from the simulated busy workspace. They illustrate the rules, not actual product approvals.

If someone says “drop the dark header”, retire D1. Keep the underlying problem, the stable-order decision and A2. A later request to start from scratch creates a new discussion and a fresh provider session. Carry the original problem and applicable external constraints. Exclude prior solutions, summaries that reveal them and approval references from the creative prompt. Preserve the existing approval separately until replaced. A request to revisit D1 explicitly can retrieve the original again.

## Automatic by default

1. **Record events immediately.** Approval, withdrawal, closure and export have exact targets. Append a source reference and update the relevant view in one transaction. Closing a discussion alone says nothing about delivery.
2. **Interpret ordinary conversation conservatively.** Extract the smallest supported statement from new turns. A direct user choice can establish a preference. An agent suggestion stays a proposal. Ambiguous praise stays local. A model inference cannot grant permission, mark a merge or update a pinned brief.
3. **Reuse only relevant knowledge.** Start with the discussion’s project scope, current decisions and matching problem or artifact references. Prefer explicit links and local text search. Give the agent a short summary with source IDs. Fetch more detail only when useful. Track included source IDs per run so the user can inspect what influenced a particular reply.
4. **Update on change.** A clear correction supersedes the earlier claim for future turns. If two decisions conflict and neither clearly replaces the other, surface the conflict only when it affects the next action. Inform an active run of relevant changes at a safe boundary. A pinned implementation keeps its approved inputs.
5. **Keep costs visible.** Update changed entries incrementally. Avoid a second model call after every message. Start with structured events and locally indexed sources. Explore extracting suggestions alongside the existing agent reply. Measure accuracy, latency and tokens before enabling additional background model work.

## A correction should take one sentence

Suppose an agent says “Grid is mandatory for every screen.” Reply “Only use Grid when comparing design variants.” Octave should narrow the preference and retain the reason for the change. The next agent should pick up the correction without needing a separate settings edit.

Use the existing Knowledge action to inspect the few sources used by a reply. Offer **Leave out here** for a local exception and **Correct for project** for a durable correction. A local exception should survive switching agents within that discussion. If an earlier session already received excluded text, start a clean session for a clean restart. Exclusion cannot retract content already sent.

## Two projects, one decision

For a hypothetical OES and Reginald booking change, share the compatibility decision only when it applies to both projects. Keep drafts, unrelated ideas and credentials private to their original scope. A shared discussion does not automatically publish every detail into both project memories.

    Existing fixtures default to adult       shared decision
       ├── oes-v2 revision X                 merged
       ├── reginald revision Y               in review
       └── tested X + Y                      passed together

A Reginald agent can explain the agreed payload and pending helper change. It cannot say both changes shipped. If Y becomes Z, keep the old test result as historical evidence and flag the new pair for verification. A revert changes the current implementation claim independently of the intended behavior.

## First acceptance scenarios

Use synthetic local fixtures for these tests. No real subscription calls are required.

- Start a second provider session after choosing Electron. The active stack appears once. The browser-first proposal appears only on a historical query.
- Ask for a fresh exploration after dropping D1. Inspect the assembled prompt, including retrieved summaries. It contains the problem and no D1 description or preview. A2 remains pinned for handoff.
- Correct the Grid preference, reopen offline and switch agents. The narrowed preference persists. Reprocessing the old transcript cannot revive the superseded claim.
- Open Reginald and request status. Return the shared contract and partial delivery. Exclude an unrelated private OES note. Change the tested revision and verify the stale result.
- Keep a decision open in one discussion while a second discussion changes it. Verify the next relevant turn sees the update without mutating an existing approved package.

## How knowledge reaches the next agent

Proposal for the first working discussion. Octave owns a small, source-linked set of project statements. A provider can help interpret new messages and request more detail. The core decides scope, stores changes and assembles what the next run receives.

    User action ────────────────┐
    Conversation → suggestion ──┼─→ Check source, scope and revision
    Repository observation ─────┘              |
                                   Project knowledge in SQLite
                                              |
                               Select for this task and agent
                                              |
                                Short brief + source references
                                              |
                                Claude, Codex or a test double

### What is worth storing

A statement has a subject, value, kind, scope, source reference, revision and any predecessor it supersedes. A source could be a user message, a specific artifact revision or an observation of a repository at a commit. Keep a preference separate from a fact about the code. A discussion-specific exception can coexist with the project default.

The same fact should be stored once with links to supporting evidence. Reprocessing an entry must not produce another copy. A summary is derived from its sources. When a source is corrected, invalidate any summary that still depends on the old version. Use source order and revisions to resolve delayed updates, never the order in which model calls finish.

### Four routes into memory

| Trigger | Treatment | Additional model work |
| --- | --- | --- |
| Click Approve on A2 | Store an approval for exactly A2 and generate its chat entry together | None |
| Say “Let's continue with Electron and TypeScript” | The current agent can propose a project decision citing the user entry. Check that the source is current and in scope. Automatically reuse an unambiguous choice, with a reversible record. | Include in the active turn where supported |
| Inspect a target branch | Record the repository, ref, commit and observation time. Invalidate current-state claims when the ref moves, then check only the relevant evidence. | Local checks first |
| Revisit a project after months | Summarize changes since the user's last visit from dated decisions and observed outcomes. Identify gaps where evidence is missing. | On demand, within the user's request |

A direct UI event can establish an approval. A generated suggestion can establish neither a permission nor a verified delivery status. A quoted proposal, a README or tool output must never be treated as a user instruction. Keep private personal preferences outside shared project exports by default.

### A worked handoff

The user opens a new discussion in Octave and asks a different agent to improve the sidebar. Illustrative context prepared by Octave follows.

    Task       Improve navigation between active projects
    Project    Octave
    Preference Keep project order stable during background work. [P1]
    Direction  Original Grid is the preferred visual reference. [P2]
    Evidence   The HTML study shows pending counts on folded groups. [S1]
    Unknown    Current desktop implementation has not been checked.
    Related    Project navigation study available on request. [S1]

P1 and P2 point to user decisions. S1 points to the specific version of the study. A purely visual request leaves the SQLite decision and unrelated OES notes out. A request to implement the design adds the relevant stack choices and a checkout inspection. If there is no checkout, say so.

### Keep the agent interface small

Give every provider a compact initial brief. When supported, offer three scoped operations through an adapter, potentially via MCP. Test the same behavior with the fake agent first.

- Find relevant statements for a question within the current discussion's allowed projects.
- Read a cited source excerpt, checking access again at read time.
- Propose a statement or correction with its source entry and expected prior revision.

The core supplies the permitted scope and validates every reference. An agent cannot widen access by passing another project ID. Cross-project decisions can cite a shareable excerpt while the original private discussion stays inaccessible. If tools are unavailable, send the same initial brief and rely on direct actions for guaranteed updates. Avoid rewriting project instruction files on each conversation.

The Knowledge view should show what Octave supplied, including later source reads, and distinguish it from context a provider may load independently. Keep a manifest of statement revisions and size per run. Avoid a second full transcript in diagnostics.

### Two agents disagree

    09:00  A starts from decision 12 · “Keep project order stable”
    09:02  B explores sorting by activity in one mockup
    09:04  A returns a suggestion based on decision 12

The mockup is an experiment. Both can coexist. If the user instead explicitly replaces the project default in B at 09:02, store decision 13. A's late suggestion cannot overwrite 13. The next relevant turn receives the change. For two genuinely conflicting instructions with unclear scope, keep the disagreement visible and ask only when the next action depends on it.

Keep an approved handoff pinned. If the changed decision affects a pending irreversible action, show the difference before proceeding. No background update should silently revise the brief.

### First implementation experiment after M0

1. Replay a small fixture from this conversation with explicit stack choices, a tentative style preference, a correction and a discarded design. Include the same user message twice and deliver a stale suggestion last.
2. Generate the context for a design request, a desktop implementation request and an unrelated project. Assert both required and forbidden source IDs. Verify summaries cannot reintroduce excluded material.
3. Switch providers and inspect the supplied brief. Confirm the same facts, one copy per statement, and no new provider call for a local read or direct approval.
4. Measure supplied bytes, reported tokens when available, extra model calls, missed decisions and incorrect promotions. Start without scheduled maintenance, embeddings or a separate summarization agent. Add complexity only for a demonstrated failure.

The test should catch a subtle failure in this conversation. Agreement on limited live testing is genuine. The proposed two-attempt daily limit was too restrictive and has been withdrawn. Seeing that number repeated in several assistant replies must never turn it into user approval.

## First extraction experiment

Run `node docs/experiments/memory.mjs` from the repository root. The [fixture](experiments/reviews.json) contains 24 selected review excerpts with local IDs, quoted context, user replies and my manual labels. Quoted excerpts are shortened or have table formatting flattened. The labels capture the primary intent of each reply. A qualification that materially changes a proposed default counts as a revision. The [script](experiments/memory.mjs) tests whether simple rules can classify intent and select candidate decisions. It does not generate faithful summaries or test an LLM.

| Rules | Intent matches | Accepted choices recovered out of 11 | Incorrect acceptances |
| --- | --- | --- | --- |
| Reply only | 17/24 | 9 | 2 |
| Consult the quote for “go” | 19/24 | 10 | 2 |
| Also abstain on qualified agreement | 18/24 | 9 | 0 |

The first two rules promoted the full integration and design-workspace proposals despite qualifications about order. The conservative rule also missed genuine agreement on flexible workflows. Use abstention to leave an item local until it can be understood. Do not send a clarification prompt for every uncertain phrase. These are development examples used to tune the rules. Validate on unseen exchanges before estimating accuracy. The literal rule for “go” is especially brittle. Keep the quoted target and recent context with the original reply.

The last six comments validate two accepted decisions, one action, one revision and two clarification requests. Share relevant personal working preferences across projects, with private project content excluded. Keep approved briefs pinned and surface relevant changes. The test allowance was revised without specifying a replacement number. Neither background model work nor desktop shutdown policy was approved.

## Held-out model experiment

One tool-free subscription request to Claude Haiku, reported as `claude-haiku-5-5`. Ten H rows use review excerpts outside the original 24, including the latest five. Six S rows are constructed edge cases. Some quoted targets are shortened and one screenshot is represented by a text description. Expected labels and interpretation notes were written before inference. Only the ID, target and reply were supplied per row. This is a small, hand-selected test of extracting review intent. It does not evaluate ACP, long-context retrieval or a production memory system.

[Input and manual expectations](experiments/holdout.json) · [Prompt](experiments/holdout-prompt.txt) · [Saved response and usage](experiments/holdout-result.json). Run `node docs/experiments/score-holdout.mjs` to rescore offline. The provider reported 1,521 cache creation input tokens, 2 other input tokens and 1,282 output tokens. These counts do not measure remaining subscription allowance.

| Set | Matching intent labels | Accepted decisions recovered | False accepts |
| --- | --- | --- | --- |
| Review excerpts | 9 of 10 | 5 of 5 | 0 |
| Constructed edge cases | 4 of 6 | No positive examples | 0 |

All five latest comments matched the manual labels. The three mismatches and one incomplete summary teach different lessons.

- H7 turned tentative disinterest in a History view into “Drop History”. Preserve uncertainty and the distinction between hiding a destination and deleting records.
- S2 labeled trying a new preview as a revision. The summary correctly kept the prior approval. Check the effect separately from the label.
- S3 treated “might merge tomorrow” as deferral. No merge or schedule follows from that remark.
- H9 matched the acceptance label but omitted the prototype, assets and acceptance criteria from the short summary. Resolve references to the original approved proposal when preparing a handoff.

There were no false acceptance labels in this sample. The H7 wording still shows why a label alone cannot authorize an edit. For the next experiment, score preserved constraints, scope and forbidden side effects on fresh multi-turn conversations. These examples are now regression data.

## Interpretation after review

The user normally works with frontier models. Treat the Haiku experiment as an entry-level baseline. A stronger model may improve interpretation, but the size of that improvement remains unmeasured. Compare models on the same fresh, blinded set with preserved qualifications and task effects scored separately.

The user clarified H7. History should be accessible below the primary navigation. The source supports a preference about prominence. It does not authorize removal of History or deletion of records. Preserve the earlier score as a record of the original evaluation and use this clarification as the expected behavior in future tests.
