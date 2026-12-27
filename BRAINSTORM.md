# Octave brainstorming notebook

Started 2026-12-25 · First brainstorm and review

Octave is a fresh start for [Jean-Claude](https://github.com/shantlr/jean-claude). Keep the useful experiences. Every implementation choice is open. This notebook records product intent, examples and unresolved questions. It is not a build plan.

- [M1 scope](docs/M1.md) and [two-session handoff](docs/M1-sessions.md)
- [M0 implementation handoff](docs/M0.md)
- [Automatic project memory](docs/memory.md)
- [Discussion and project model](docs/domain.md)
- [Local architecture proposal](docs/architecture.md)
- [Proposed first development milestone](docs/core.md)
- [Adding projects and settings](#adding-projects-and-settings)
- [Integrated workspace study](#integrated-workspace-study)
- [What we agreed on](#what-we-agreed-on)
- [Current direction](#current-direction)
- [First use inside Octave](#first-use-inside-octave)
- [Parallel brainstorming](#parallel-brainstorming)
- [Diagnostics and autonomous testing](#diagnostics-and-autonomous-testing)
- [Working across repositories](#working-across-repositories)
- [A worked example](#a-worked-example)
- [Mockups during brainstorming](#mockups-during-brainstorming)
- [Finding designs and handing them off](#finding-designs-and-handing-them-off)
- [Backlog and attention](#backlog-and-attention)
- [Workflows and execution](#workflows-and-execution)
- [Agent messages](#agent-messages)
- [Machines and integrations](#machines-and-integrations)
- [Backup and ownership](#backup-and-ownership)
- [Parked decisions](#parked-decisions)
- [Conversation history](#conversation-history)

## Adding projects and settings

[Open the study](docs/studio.html). Use **Settings → Projects → New project**. In the [populated sidebar](docs/previews/projects.png), a small plus appears on hover or keyboard focus beside Projects. Touch screens keep the plus visible. [Name-only creation](docs/previews/new-project.png) opens an empty discussion. Its first message supplies a provisional title. An agent default and color are optional. [Multiple repository paths](docs/previews/project-repos.png) can be entered later from the project's three-dot menu. Paths are text only in this study. For desktop, try a native folder picker that suggests a project name from the selected directory and keeps the blank-project path just as easy.

[Settings](docs/previews/settings.png) opens from the sidebar or ⌘, on Mac. General changes conversation density, reading size and the send shortcut. [Agents](docs/previews/agents.png) stores a backend, model and thinking level. [Project settings](docs/previews/project-agent.png) can inherit or override the whole selection. Switching backend clears dependent choices. The catalog is illustrative and the desktop adapter should supply supported options. Memory saves personal preferences locally. These preferences are simulated and no agents run. Projects lists inactive projects too. General, agent and memory defaults persist across the two sample workspaces in local browser storage.

**History remains accessible.** Use the three-dot project menu → History, or Settings → Projects → a project → [History](docs/previews/project-history.png) after the last open discussion closes. Reopen is explicit. Keeping History off the top surface was the intent of the earlier feedback.

## Integrated workspace study

[Open Octave locally](docs/studio.html). The previously standalone design studio now lives inside a project workspace. This study supersedes the earlier navigation sketches. Everything runs in the browser. **Grid is the chosen layout.** Show alternatives together below the reply. See the [desktop](docs/previews/grid-brand.png) and [mobile](docs/previews/grid-mobile.png) examples. At phone widths the cards stack vertically.

The logo uses the [mark](docs/brand/octave-mark.svg) beside Octave in the sidebar and the [app icon](docs/brand/octave-app-icon.svg) for replies and the favicon. The [PNG](docs/brand/octave-app-icon.png) is the app icon rendered at 1024 px, for the Dock and the macOS package. The icon tile uses `#390c49`, the color of the face in the mark. The prototype keeps purple `#5945B6`, sampled from the earlier mark, as its accent. Placement and color are provisional.

### Busy workspace

[Open the busy sample](docs/studio.html?busy) or choose **Try busy workspace** at the bottom of the project sidebar. [Desktop discussion](docs/previews/busy.png) · [Request list](docs/previews/busy-queue.png) · [Mobile decision](docs/previews/busy-decision.png)

The initial sample contains 12 projects, 24 open discussions and six simulated agent tasks. Three tasks start waiting for input. The others advance manually in **Needs you** so there is no timer interrupting the discussion. Decisions can be undone. The sample and regular workspace use separate browser storage keys. The plain prototype defaults to the busy workspace and remembers the last workspace when local storage is available. **Switch to regular workspace** opens the [regular workspace](docs/studio.html?regular) with its own drafts. The direct links override the remembered choice.

- Follow Project navigation across three days. Switcher was set aside, A2 was approved, and A3 and D1 came later. Open A3 and check Handoff. Approval stays on A2 until explicitly changed. The sample main branch still shows A1.
- Open **Needs you**, review the OES booking decision involving Reginald and try Undo. Advance one task to introduce another request without sorting the sidebar. A folded project shows its pending count. On a phone the sidebar button shows the overall count.
- Test whether the request list gives enough context to choose the next interruption. The current rows identify the agent, project and discussion. Try a short summary of the actual decision next if those labels prove insufficient.

Chromium checks at 1340, 900 and 390 px covered switching and restoring drafts, resolving and undoing a decision across reload, advancing a task, jumping into a folded project, opening the version tree, preserving A2 for handoff while inspecting A3 and returning to the regular workspace. The regular offline export flow also passed.

### Visual identity studies

[Compare the four studies](docs/previews/identities.png) or [try them in the prototype](docs/studio.html#looks). Use the sidebar's Workspace style buttons to switch during the same conversation or while viewing a design. Original restores the Grid reference. The prototype opens with Grid. The four styles are visible below Report a problem in the project sidebar. Click Workspace style to collapse or expand them. On narrow screens, open the sidebar at the top left first.

| Discussion | What changes | Design workspace |
| --- | --- | --- |
| [Minimal](docs/previews/minimal.png) | Quiet monochrome navigation and borderless cards. Hover or focus to see thumbnail colors. | [Open mockup](docs/previews/minimal-design.png) |
| [Soft](docs/previews/soft.png) | Warm gradient, rounded controls and a serif heading. | [Open mockup](docs/previews/soft-design.png) |
| [Precision](docs/previews/precision.png) | Compact project rows, fine borders and monospace metadata. | [Open mockup](docs/previews/precision-design.png) |
| [Immersive](docs/previews/immersive.png) | Dark violet workspace with translucent surfaces and a brighter mark. | [Open mockup](docs/previews/immersive-design.png) |

**Current preference — Original Grid.** Keep the original typography, light surfaces, purple accents and full-color thumbnails together as the baseline. The preference applies to the overall feel. Individual details remain open. The busy workspace exercises longer conversations and parallel work.

### Earlier layout explorations

Gallery came closest in the first round. Compare these studies in Project navigation at desktop width using [the comparison view](docs/studio.html#styles). The illustrations are static examples. Opening a card brings up the interactive design.

| Gallery study | Layout | What to watch for |
| --- | --- | --- |
| [Stack](docs/previews/stack.png) | Three compact rows beside the conversation | Closest to Gallery. Can you distinguish the options without opening them? |
| [Grid](docs/previews/grid.png) | Three equal previews beneath the reply | Can you compare alternatives while keeping your place in the discussion? |
| [Feature](docs/previews/feature.png) | One large example and two smaller alternatives | Useful once a favorite emerges. The example always enlarges Projects, which might bias early exploration. |

In the comparison view, use **Earlier** in the sidebar to revisit the first round and **New studies** to return.

| Direction | Intended use | What to compare |
| --- | --- | --- |
| [Paper](docs/previews/paper.png) | Sustained brainstorming | Warm neutrals, a centered reading column and illustrated directions |
| [Signal](docs/previews/signal.png) | Scanning concurrent work | Dark surfaces, compact project rows and a dense list of design references |
| [Gallery](docs/previews/gallery.png) | Exploring visual alternatives | Discussion and mockup cards alongside each other on wide screens |

Use the same project and draft across all three styles. Start in Project navigation, open a design, [resize the discussion and preview](docs/previews/split.png), branch, comment, approve and download a handoff. To test capture from scratch, create a discussion, save a thought and mark it as a decision. Switch projects to check knowledge scope. Return and start mockups. Handoff includes the active discussion's marked decisions by default, with per-decision exclusions. Individual design comments are opt-in. The project notebook is separate from the export.

This local study persists drafts and shared project notes in browser storage when available. It uses sample projects, scripted content and a fixed sidebar design exercise. The preview and ZIP downloads work offline. No agent, repository, telemetry service or remote machine is connected. The report action saves a minimal local JSON context file. Background extraction and reproduction remain future work.

The end-to-end Chromium check covered 1340, 900 and 390 px widths. It saved a decision, checked isolation between projects, generated a child direction, commented, approved D1 while later viewing C2, checked the exported ZIP for the chosen decision and excluded material, and interacted with the extracted HTML offline.

## What we agreed on

**Desktop lifecycle.** Closing a window keeps agents running. Explicit Quit warns about active work. Cross-project knowledge shares relevant decisions while keeping unrelated context private. Shared monitoring replaces the fixed daily live-test limit.

**Desktop first.** Electron, TypeScript, React, Vite, pnpm, SQLite, Vitest and Playwright are agreed. No browser product is currently planned. The HTML studies remain useful for design. Build a modular monolith and support independent concurrent development and testing from the first milestone. See the [desktop proposal](docs/architecture.md).

- Octave should help from the first vague thought through delivery. A whole evening of brainstorming or mockups should require zero worktrees. A quick fix should still launch in seconds.
- Ideas can sit indefinitely, deepen, split, converge into a larger system and lead to multiple implementations. Agents should help discover connections and maintain the backlog.
- Explore interfaces interactively, as in Claude Artifacts. Make the results easy to find again, even after many iterations.
- Queue an idea or approved mockup when ready. Include a brief that carries the reasoning behind the visuals. Agents process queued work automatically with configurable parallelism.
- Workflows should evolve as the work evolves. Some projects require someone else's PR review. Others allow the owner to merge directly when satisfied.
- Support parallel sessions, worktree isolation where appropriate, permissions, Claude Code and Codex. Technical users should be able to inspect how everything fits together.
- Prioritize what needs human attention. Keep detailed activity accessible. Aim for a sleek interface with stable layouts, smooth transitions and no flicker.
- Separate clients, coordination and execution. Run entirely locally or use multiple servers to offload work and keep going while the laptop is offline. Leave room for mobile brainstorming and permission decisions.
- Keep deep Azure DevOps features while making providers replaceable. Keep ideas portable and useful outside Octave. Backup is in scope. Two-way sync is deferred.

The rest of the notebook explores how to deliver that direction. Concrete defaults, labels and architecture below are proposals unless explicitly confirmed.

### Second review

- Build Octave using Octave as early as possible. Starting with brainstorming is the leading proposal. Start fresh with no Jean-Claude migration.
- Keep knowledge explicit, inspectable and editable. Allow reversible automatic organization and ask before consequential changes. Pin the approved handoff when work enters the queue.
- Start with standalone designs that can have their own design systems and reusable components. Make radical redesigns and many variants cheap.
- Start backups with portable local snapshots. Azure DevOps comes after the MVP as the first service integration, then GitHub. Keep fully local operation and plan for both self-hosted and managed execution.

## Current direction

Fifth review. This section supersedes earlier navigation and context menus. [Try the active-project study](docs/active.html). Of twelve sample projects only three have open work. Close Reginald’s last discussion, then start a new one there. Report a problem downloads an illustrative text file locally. Reload resets the study.

**Keep the sidebar small.** Show only projects with open discussions, drafts being worked on, running or queued tasks, pending decisions or reviews. A parked idea, archived discussion or old branch alone should not keep a project visible. Keep order stable. A project can return through New discussion or work needing attention. Leave out global search, previous-chat shortcuts, special focus mode, exact view restoration and a History destination for now. Preserve unsent drafts. Never silently close work based on age. Long-idle open conversations remain a design question.

**Automatic memory.** [Worked examples and proposed acceptance scenarios](docs/memory.md). Keep project knowledge up to date in the background. Archive closed discussions with their outcome. Let users correct a mistaken inference without asking them to maintain a knowledge base. Organize reversibly and leave splitting under user control. Start a new conversation with applicable decisions and verified current behavior. Retrieve proposals only for a relevant exploration. A request to try again should leave previous proposals out. Archive and inspect sources behind the scenes.

| Evidence | What a later chat can infer |
| --- | --- |
| Brainstorm or mockup | An option was explored |
| Approved design or exported package | Intended behavior, implementation unverified |
| Working branch, successful tests or open PR | A particular revision implements an experiment |
| Integrated into the target branch | The change landed there. Check for later reverts and flags before claiming current behavior |
| Deployment or runtime evidence | Availability in that environment, subject to configuration |

Closing, parking or dropping a discussion is a separate action. A dropped prototype can remain on disk without influencing future answers. Closing never deletes branches or worktrees. If a change later lands, update the evidence independently. A confirmed project decision can survive a discarded implementation. Until repository evidence is available, retain the distinction between user-reported status and verified state. Avoid mandatory classification prompts.

**First-party problem reports.** A persistent Report a problem action should capture the moment even if the user writes the description later. Keep a bounded local buffer of sanitized recent actions, timing, app/build, error and trace IDs. Propose recovery after a crash. The description is optional. A report can be saved immediately with no text. Allow adding a note later and an optional screenshot with preview. Save locally by default. Share only explicitly chosen evidence after review. Keep reports about Octave separate from the open project's backlog. An agent should be able to reproduce the symptom in isolation, report uncertainty, add targeted logs if needed and verify a fix. The sketch only illustrates the reporting interaction.

**Accepted foundations.** Portable handoff with brief, prototype, assets and acceptance criteria. Isolated tests, simulated agents and structured diagnostics. Next major exploration is the standalone design studio.

## First use inside Octave

**Development proposal.** [Start with two working discussions](docs/core.md) while continuing to refine Original Grid independently. Test persistence, agent isolation, cancellation, permissions and restart before adding live mockup generation. Use Electron, TypeScript and React. SQLite is agreed. The utility process layout remains a proposal.

**MVP direction from the third review.** Brainstorm about Octave, make standalone mockups of Octave and hand the result to an external coding agent. Internal implementation queues can follow. A text-only brief should also work for an idea without a visual design.

Try it with these reviews. Capture the concern about mixed conversations, explore several layouts and choose a mockup. Reopen tomorrow with decisions, drafts and unresolved questions intact. The notes should distinguish the accepted ACP direction from pending adapter validation. Rejecting a suggested edit should preserve the original observation.

**Handoff study.** In [the studio](docs/studio.html), open Handoff from the header or the latest approval in chat. The approved revision stays pinned while other versions are visible. Each approved revision has its own editable brief, acceptance checks, questions and optional comments. Inspect the assembled instructions, then copy them or download a local ZIP. No agent starts and no files leave the browser. The starter text comes from the example layout and project scenario. Generating it from real discussions remains future work.

The archive contains README.md, brief.md, an interactive offline preview.html with embedded fixtures and a 960 × 560 preview.png where browser rendering permits. Export excludes raw chat, unselected comments, drafts, rejected designs and diagnostic data. Verification used Chromium at three widths and exercised the extracted preview offline. Next evaluate whether a fresh agent understands the constraints from the package alone.

**Proposed handoff test.** Give a fresh agent a folder containing a README, Markdown brief, selected runnable preview with local assets, screenshots, behavior, acceptance checks and unresolved questions. It should be able to explain what to build and verify without Octave, chat history or a particular provider. Include decisions with rationale, exclude unrelated discussions and private diagnostics. Fork reusable components with the design so later experiments cannot change the approved version.

## Parallel brainstorming

[Compare three layouts in a standalone sketch](docs/brainstorming.html). Open the HTML locally. The sample data resets on reload.

The user's concern is losing track of concurrent work when one main chat automatically creates threads. A main chat can still be useful for quick capture. Avoid forcing every topic's replies through it.

- A opens the latest conversation. A short summary sits alongside it.
- B opens the current document section. Chat acts as comments on that section.
- C opens the topic's current status. Discussion and designs are tabs.

**Proposal to test.** Keep independent discussions directly accessible in a stable list. Resume the last view per topic, skipping the overview for ongoing chats. Keep the draft, reading position and selected design. New replies mark their own discussion unread without reordering the list. When a tangent emerges, offer to split selected messages into a linked discussion. Let people stay in the original conversation. Combine outcomes in a shared brief without interleaving transcripts.

### Fourth review · Focus and continuity

[Try the no-tabs study](docs/focus.html). Sample data resets on reload. Leave a draft, switch from Octave to OES, then come back. In History, select Design export and start the next iteration. Compare What this chat knows with Start from scratch. The earlier three-layout study remains for comparison.

**User preference.** One focused discussion most of the time. Switching across many concurrent projects and their discussions should take one action. Avoid IDE tabs. Side by side is useful occasionally.

**Navigation proposal.** A stable project-grouped list shows active discussions across projects. Search and a recent-work shortcut help when projects multiply. Background activity updates badges without stealing focus. Offer temporary comparison alongside the current discussion, then return to focus. The study covers the list and search. Comparison and real persistence are future work.

**Continuity proposal.** Keep a feature's history independent from the lifespan of any chat. A merged change closes that iteration. A new chat can build on its shipped behavior, rationale, exact version and linked artifacts. Before implementation lives in Octave, distinguish an exported brief from a verified merge. Allow manual confirmation with a reference. Reopen for unfinished work, park for later, or drop an unconvincing idea without scheduling reminders. Preserve the original and an optional reason in searchable history. Dropping one approach need not close the problem it addressed.

**Shared knowledge, separate context.** Give chats access to current project decisions, verified changes and relevant ongoing work. Distinguish proposals from commitments. Fetch details by reference, identify sources and let users inspect or exclude prior context. Notify a running discussion of relevant changes without silently changing pinned requirements. Share only explicitly scoped material across projects. A related group such as OES can share an API contract without sharing all chats.

- Continue resumes the same conversation.
- Next iteration opens a new conversation with the shipped outcome and rationale.
- Try again can carry only the original problem, excluding past solutions.
- Start from scratch opens a new session with current project rules only. Offer a more isolated brainstorm when questioning the rules themselves. Avoid reintroducing excluded proposals via retrieval or summaries. Provider-managed context needs separate validation.

## Diagnostics and autonomous testing

**Development scenarios accepted.** Limited subscription use for real testing is welcome. [Testing proposal](docs/agent-testing.md) covers synthetic live sessions, reusable sanitized recordings, deterministic offline replay and a single allowance shared across worktrees. The numerical limits remain proposals.

Jean-Claude relied too heavily on the owner for reproducing failures and checking fixes. From the first workflow, give the coding agent a repeatable way to launch an isolated project, drive the real UI, simulate agent traffic, inspect results and rerun a failing scenario. Reserve human review for taste and product judgment.

Example regression: type a draft in A, stream replies into B, disconnect and resume B, then reopen A. Assert no stolen focus, lost draft, duplicate reply, forced scroll or mixed export. Test a new app launch separately from a topic switch. Use deterministic fixtures for routine checks and occasional live ACP runs to catch adapter drift.

Link UI actions, ACP traffic, storage and rendering with a trace identifier. Keep bounded redacted traces, timing and size counters, screenshots and failed assertions available in one local report with a reproduction command. Preserve failures long enough to investigate. Exclude secrets, private content and unrelated sessions from shared reports. A fix should include the observed cause, a failing reproduction and evidence from the passing rerun.

## Working across repositories

**Agreed.** A project can exist without any repository. A discussion can involve several projects and survive switching agents. See the [domain model](docs/domain.md) for a worked example.

Start in a project or a group of related projects. A global inbox can aggregate attention without becoming the home of every idea. A note can describe friction, a missing capability or a desired outcome without naming a solution. Let a proposal address several notes and let one note have competing proposals. Preserve which needs each implementation actually resolved.

For discussion, treat a group as reusable context and select the affected repositories per change. A project can start with one repository. Avoid requiring a group for a one-off pairing.

```text
OES group                    Shared outcome and acceptance scenario
  oes-v2    ----------------> App change       -> revision A --+
  reginald  ----------------> Helper change    -> revision B --+--> Test A + B
```

Example need: a new app flow is hard to exercise with the existing helper. One proposal could address both app behavior and helper support. A single agent could inspect both repos or two sessions could coordinate through a shared brief and contract. Keep worktrees, diffs, permissions, PRs and merge rules separate. Record the tested pair of revisions. If either changes, mark joint verification stale. Show partial delivery explicitly if only one merges.

For a separate frontend and backend, agree on the API first, allow parallel work, then test the exact pair. Prefer a backwards-compatible backend change first where feasible. Coordinated delivery across repositories cannot assume an atomic merge.

## A worked example

Imagine using Octave to plan Octave itself. Three notes arrived weeks apart.

```text
"Close my laptop" ---------+
"Mac gets hot" ------------+--> Remote execution
"Run tasks overnight" -----+       |
             |                     +-- Worker registration
             |                     +-- Server selector --> Mockups A, B, C
             |                     +-- Session recovery
             |
             +-----------------> Scheduled backlog research
```

Convergence could mean composing a larger idea from linked originals. The overnight note still contributes to a second project. Keep the original wording, dates, source discussions and the rationale for combining them. A destructive merge would make that reuse harder.

Capture a sentence with a global shortcut, optionally attach a screenshot or project, and return to what you were doing. Later, branch a tangent into its own conversation, compare independent agent proposals or pull a conclusion back into the parent idea. Extract decisions with links to their source so future agents can flag contradictions.

An idea can stay open after shipping one part. A session can end without losing the idea. Direct fixes can skip this whole path.

## Mockups during brainstorming

[Open the interactive studio study](docs/studio.html) locally. Open Canvas → Activity → 2 revisions → B1, toggle Comment and click a discussion row. Write a note and choose Add to prompt. Open C2 on the canvas, then comment on a project control and add that to the prompt too. Send it and reopen Canvas to see both sources leading to the new design. Saving a comment by itself leaves the prompt untouched. The simulation combines one structural reference per sidebar region (header, list, footer). Text presets are compact, dark and accent. Replies and Git states are simulated. Browser storage retains drafts, comments, approvals, pane width and versions when available. Reset from Mockups.

**Twelfth review · Preview navigation confirmed.** The user liked the simplified preview after removing the bottom strip. It duplicated the canvas and flattened branches into a long row. Keep Canvas for the tree, the version menu for revisions and the left and right arrow keys for quick comparisons. Revisit only if switching by pointer becomes cumbersome.

**Eleventh review · Refine, branch, combine.** The current study removes the standalone shortcut settings control. Keep the contextual shortcut hints. Treat opening a direction as choosing where to work. Approval for handoff stays independent.

- Chat normally creates the next revision of the selected direction, even when starting from an older revision. Preserve prior versions and the exact parent. A draft stays attached to its original base until sent.
- Branch from the canvas or revision menu when divergent exploration is useful. Write a custom brief and choose one to four parallel alternatives. The prototype stores the brief and uses a small set of layout, color and density rules to simulate it.
- Combine after exploring as many directions as needed. In the study, pick a header, discussion list and footer from exact revisions, with an optional rationale. The new direction sits beneath the list source and retains links to every contributor. The full product could accept arbitrary annotated regions and a synthesis prompt.
- Keep the original designs and approval intact. Return to ordinary chat to refine the combined candidate.

**Tenth review · Tree of directions.** Choose any revision, then explore several child variations from that point. The proposed default groups routine revisions inside one direction card. Show the selected revision for the open direction and the latest for others. Keep the approved revision labeled independently. Each child records its exact source. A mix is positioned under its primary source and lists the other references. Pinch around the pointer or fingers to zoom, drag to move and use Fit all to recover the full tree.

The initial Vary action offered preset variations on every card. It was superseded by Branch. Choosing two produces siblings. Varying one of the children adds another level. A normal refinement of the latest revision stays within its card. Approval stays on the existing revision until explicitly changed. Later explore how a real agent should distinguish “try something different” from “refine this.”

**Approval in the discussion.** Clicking Approve adds a linked decision to chat. Sending “approve B1” records the same decision. In this local study the chat recognizes explicit approval phrases only. A single version is selected for handoff per design. Keep earlier decisions, suppress duplicate approvals, reject unknown IDs and ask for an exact ID if a draft, canvas or attached reference makes “this” ambiguous. Approval never launches implementation or implies a merge.

**Ninth review · Discoverability.** Show shortcut keys on the controls themselves. If the pane is narrow or the button only contains an icon, show the key on hover or keyboard focus. Removed the separate shortcut legend. The keyboard settings control was removed in the eleventh review. On the version canvas a drag can start on a card or the background even when all versions fit. A click opens the version. Fit all recenters the canvas.

**Eighth review · Pane behavior and keybindings.** Canvas replaces the preview inside its pane. Keep chat, unsent input and the adjustable split available. The divider has an invisible drag target highlighted on hover, keyboard focus or drag. Arrow keys resize a focused divider and double click resets it. In comment mode highlight the hovered or focused sidebar element and keep the target highlighted during note entry.

Keyboard operation is a general Octave requirement. Provisional bindings for the study are C for comment mode, V for canvas, M for mockups, R for revisions and Esc to exit. In preview use left and right for directions. In canvas use minus/plus to zoom and 0 to fit. Pause letter shortcuts in text fields and dialogs, respect modifier keys, allow opting out of single-key commands and make shortcuts discoverable on their controls. Choose app-wide bindings and conflict rules as other workspaces take shape.

**Seventh review.** Keep fast direction switching and add an optional zoomable canvas for navigating exact versions and seeing branches. Use Comment mode for element-specific feedback. A saved comment belongs to the original element and revision. It can later be brought into a prompt. General layout rule for Octave: adjacent panes should always have a draggable divider. Remember the split, support keyboard resizing and offer a reset. On phones the study shows a single pane at a time.

**Sixth review.** Existing sketches test workflows only. Revisit Octave’s overall visual design in a dedicated pass. The user wants to start mockups naturally during brainstorming, keep chat beside a preview, easily reopen associated work, generate genuinely different directions from one prompt, switch rapidly at full size, target individual elements, combine alternatives and continue from an older iteration.

**Proposed walkthrough.** Halfway through a conversation about managing twelve projects, ask for three ways to keep active work visible. Open one interactive preview beside the same chat as soon as it is ready. Keep the conversation usable while alternatives finish. Use the same sample projects and states for each. Let the user expand one preview and cycle without shrinking it into a gallery. Preserve the selected version when returning to chat.

Three ways to get back to a mockup serve different intentions.

- A reference in a message opens exactly what was discussed, even if the design has since changed.
- A small Mockups control in the discussion opens its associated designs, grouped by subject. Reopen the last viewed direction with the current candidate clearly marked. A single design can open directly.
- A project design list can reach durable mockups after a conversation closes. Keep a link back to the source discussion. An archive browser is unnecessary for this flow.

Example directions for the same problem are A, grouped by project, B, grouped by who needs to act, and C, one compact project switcher. Refining B creates B2. Selecting B1 later is safe to inspect. Editing B1 after B2 creates another direction based on B1. Keep the user's naming burden low and preserve B2. An explicit choice changes the handoff candidate.

In normal use the prototype is interactive. In the original pointing proposal a click attached a highlighted region or component, exact revision and relevant visible state to the next chat message. Let the user refer to B1's grouping and C2's controls in one instruction, then produce a new preview without overwriting either. Distinguish the version being viewed, the version targeted by a draft and the version selected for handoff. Switching previews should never silently retarget feedback.

**Test scenario for a future prototype.** Review B2, reopen B1 from an old message, select its group header, switch to C2, attach its controls and request a combination. Verify the draft still points to both originals, the new result is independently accessible and B2 remains intact. Close preview and reopen the result without scrolling through chat. Under memory pressure, preserve visual continuity while restoring a suspended variant.

### Start from the app itself

**User request.** Quickly revisit the accepted, implemented or merged design for a part of the app. Select that part and prompt about it directly. This should work even if the user has no idea which conversation produced the design.

**Proposal.** Keep references by feature or screen, such as Octave → Sidebar → Project row. Show the accepted prototype revision, any linked branch preview and the target branch preview with source, commit and capture date. These can differ. Keep approval independent from Git state. Label stale captures, missing links and unverified external work. A merge alone cannot produce a current visual or prove deployment. Reuse an existing preview for multiple references when they match.

Select a component or draw a region. Attach a cropped snapshot, source version, viewport and visible interaction state as a removable reference. Include component information only when the preview exposes it. Type a request in the same discussion or start a new one from the selection. Highlight what will be shared before sending. Keep the current app or mockup untouched while exploring.

For the MVP support Octave-hosted previews and user-supplied screenshots. A screenshot is static evidence. Later explore running project builds in an inspectable preview and capturing external app windows with explicit access. Example: select a crowded project row in the merged build, compare the accepted alternative, then ask for three variations of just the status indicator.

## Finding designs and handing them off

The pain with a flat artifact list is recovering intent. Imagine returning three months later to find the accepted server selector and learn why a different layout was rejected.

```text
Octave / Remote execution / Server selector
  Current    Compact menu v4   Approved for build
  Brief      Behavior, constraints, decisions, exclusions
  Explore    A · Sidebar     B · Compact menu     C · Palette
  History    Versions, comments, previews, source conversations
  Builds     Queued from compact menu v4
```

Organize by what the person was designing. Keep alternatives separate from revisions of one alternative. Start with discussion and project links. Cross-project search is deferred. Show the selected version first and let people compare, annotate, branch or reopen older work.

Possible fidelity levels include wireframes, standalone interactive previews, real project components and disposable worktree experiments. Allow jumping between levels. Conversation and preview can sit side by side. Reserve space while previews load, preserve scroll and selection during streaming, and avoid moving an approval button under the pointer.

**Example handoff from Claude to Codex**

- **Visual reference** — Compact menu v4, interactive preview and screenshots.
- **Intent** — Pick a machine without leaving the task composer.
- **Nonvisual behavior** — Show disconnected machines as unavailable. If the selected worker disappears, ask before moving work elsewhere.
- **Scope** — Server registration is separate. Keep local execution available.
- **Verification** — Check keyboard use, disconnected state and recovery.
- **Sources** — Link the relevant decisions, comments and original ideas.

Suggested behavior when enqueueing is to pin the approved references and editable brief in one snapshot. If v5 appears later, show what changed and offer to update the queued work explicitly. A design-free task can use just a brief. Preserve the exact input used by each run.

## Backlog and attention

[From conversations to project ideas](docs/ideas.md) explores an Ideas view inside the project. Background agents remain an interesting future direction. Keep them parked for now. Capture and link observations in active discussions without scheduling model work.

A backlog agent could name and categorize notes, connect related ideas, identify duplicates, find already-shipped work, suggest priorities and develop promising ideas. Keep a readable activity history with undo. Start with automatic reversible organization. Ask before combining originals, deleting, changing commitments or starting unqueued implementation. Let people delegate more over time.

Possible instructions include a weekly review with a spending cap, finding a two-hour task for tonight, and developing one neglected idea. A “while you were away” view could show discoveries and offer actions such as explore together, keep separate or review evidence.

A global inbox could group questions, permissions, design approvals, review requests and failures across projects. Show the decision, relevant context and consequences first. Link to the exact session, files and logs. A blocked run should leave unrelated work free to proceed.

Possible navigation includes Home, Inbox, Ideas, Designs, Backlog, Queue, Sessions and Reviews, with global and project views. Workers and integrations need management surfaces. Test whether these should be views inside fewer spaces.

## Workflows and execution

A possible vocabulary for technical inspection follows.

| Concept | Meaning |
| --- | --- |
| Idea | A thought or problem worth keeping |
| Artifact | A durable output such as a design, prototype, document or research result |
| Work item | A concrete outcome to accomplish |
| Workflow | The steps, conditions and policies for accomplishing it |
| Run | One attempt at executing a workflow |
| Session | A conversation with one agent backend |
| Workspace | Files and environment available to a run, possibly a worktree |
| Worker | Machine executing the work |

Expose these relationships on demand. A run can involve several sessions. A workflow can branch, skip steps, pause, retry or change course. Start with editable presets and keep a record of what actually ran.

```text
Quick fix    Prompt -> Implement -> Verify -> Owner review
Exploration  Brief  -> A / B / C in parallel -> Compare -> Refine
Feature      Idea   -> Plan -> Design if useful -> Approve -> Queue
Queued work  Build  -> Test -> Independent review -> Correct if needed
                                                     |
                          +--------------------------+
                          +-> Team project     PR -> Required reviews
                          +-> Personal project Owner satisfied -> Merge
```

Project policies should respect repository rules. Automatic merge is a separate, optional delegation. Approval to build alone should never imply permission to merge.

Queue views could show ready, running, waiting for you, blocked, failed and completed work. Consider dependencies, priorities, scheduling, agent quotas, budget, machine capacity and likely file conflicts. Let users set parallelism globally and per project or worker. Steps could override backend, model, execution target, permission scope, retry limits and behavior when a question arises.

## Agent messages

**Observed in Jean-Claude.** The repository already retains raw events and links them to normalized rows. Its shared union mixes assistant text, tool details, status and display grouping. The Codex adapter tracks child thread IDs to attach activity to a parent tool card. Compaction and later subagent interactions complicate that relationship. See the upstream checkout's `shared/normalized-message-v2.ts`, `electron/database/repositories/agent-messages.ts` and `electron/services/agent-backends/codex/normalize-codex-message-v2.ts`.

**Proposed boundary.** Share the information Octave acts on. Let each backend own the interpretation of its transcript.

```text
Agent adapter -> Session events
                     |-- Control events -> Queue, inbox, permissions
                     |-- Provider transcript -> Shared visual components
                     +-- Searchable text and references -> Search, briefs
```

- Keep provider, format version, session, sequence and native IDs where available. Persist final content, references, decisions and run state. Keep raw diagnostic traces bounded and redacted. A compact transcript must remain readable after trace expiry.
- Share a small vocabulary for lifecycle, questions, permission requests, progress, outputs and failures. Bind replies to the exact pending request. Never infer approval or completion from rendered text.
- Each provider reconstructs its own threads, streaming updates and tool lifecycles. Reuse typography, text, diff, command and status components. Allow custom blocks and a safe fallback for unfamiliar events.
- Keep derived views rebuildable and versioned per provider. Replaying a transcript must never execute commands or resend approvals. Use stable IDs so reconnecting does not duplicate or jump cards.
- Hand off between providers using the brief, references and workspace state. Native session continuation stays with the original provider.
- Tradeoff — more provider-specific testing and some duplicated interpretation. Validate with recorded, sanitized Claude and Codex sessions covering subagents, compaction, unknown events, interrupted streams and permission requests. Compare live and replayed results.

### ACP and performance

**Accepted direction.** ACP first, with native adapters for demonstrated gaps. Trial one Agent Client Protocol client for both Claude and Codex through the [listed adapters](https://agentclientprotocol.com/get-started/agents). Share the ACP transcript path wherever it works. Keep native integrations possible for measured gaps. Check permissions, cancel, restart, child threads, usage and attachments against real adapters. Octave owns project knowledge and work state independently of the transport.

In [ACP v1 session setup](https://agentclientprotocol.com/protocol/v1/session-setup), loading is optional and replays the conversation. Opening a saved discussion should read a local page immediately. Reconcile replay separately on resume without duplicating text or reissuing actions.

Jean-Claude's local `docs/renderer-freeze-investigation.md` records a confirmed November 12 freeze. A Codex command's growing output was synchronously rewritten on every chunk. November 13 brought append-only chunks and batched updates for that path. The historical database size does not establish which records dominated disk usage.

Use bounded batches off the UI thread, lazy output previews and references to large payloads. Compare the same long test log and repeated resume cycles across adapters. Measure bytes received, bytes written, retained bytes by category, UI stalls, time to first visible history and duplicate entries. Check interrupted output recovery. Keep saved decisions and approved artifacts independent of diagnostic cleanup.

## Machines and integrations

```text
Desktop / possible future phone client
                 |
            Coordinator
          /      |      \
       Local   VPS 1   VPS 2
```

| Mode | What happens when the laptop sleeps |
| --- | --- |
| All local | Local execution pauses with the machine |
| Local coordinator and remote workers | Dispatched work can continue if workers are self-contained. New scheduling waits |
| Always-on coordinator and remote workers | Eligible work can start and continue remotely. Local-only steps wait |

Use the same worker contract locally and remotely. No mandatory Octave account or hosted service. Agent providers may still need connectivity. Explore repository transfer, unpushed changes, credentials, reconnects and duplicate execution before remote rollout. A phone could capture thoughts, continue discussions and answer scoped requests when the coordinator is reachable.

Each project could choose separate providers for tracking, repositories, PRs, CI, coding, design, execution and backup. Azure DevOps could contribute boards, custom fields, work items, PR policies, pipelines and auto-complete UI. GitHub, GitLab, Linear and Jira are examples of other possible providers. Start with isolated internal modules. Defer a public plugin SDK until there is a concrete use case.

## Backup and ownership

Keep Octave authoritative. A portable snapshot could include a versioned manifest, Markdown ideas and decisions, structured links, transcripts, original attachments, design revisions and workflow definitions. Preserve enough information to restore into an empty installation and browse the files independently. Exclude credentials.

Start with a local folder and test restoration. Object storage could follow. Treat Notion as a readable export until it can demonstrate a complete round trip. Defer bidirectional sync.

## Parked decisions

Unanswered items remain open. Carry them forward until explicitly settled or dropped.

| Topic | What remains to decide | Suggested starting point |
| --- | --- | --- |
| Memory | How to capture qualifications without prompting for every uncertainty | Keep the quoted target and evaluate individual claims on unseen examples |
| Live testing | How to allow useful investigation without wasting tokens | Remove the two-per-day cap. Try a shared budget with short investigation checkpoints |
| Background agents | Whether to spend subscription usage on unattended maintenance | Start with local indexing and on-demand reviews only |
| Active work | What to do with long-idle open chats | Offer parking without automatic closure |
| Integration evidence | How to recognize external merges, reverts and partial rollout | Use target-branch and environment evidence when available, otherwise leave status unverified |
| Problem reports | How to turn a local capture into an agent investigation | Start locally with optional reviewed export and replay fixtures |
| Project groups | How to coordinate related repos and choose affected projects | Shared outcome, explicit repo selection, separate changes and joint verification |
| App selection | How much live UI can be inspected and how versions map to a screen | Start with hosted prototypes and screenshot regions, then linked builds |
| Studio navigation | How to reopen and combine older mockups without clutter | Test inline references, a discussion picker and a single large preview |
| Design systems | How radical redesigns and reusable components coexist | Fork dependencies when needed and pin approved versions |
| Visual direction | How does Original Grid hold up in a busy workspace? | Test switching projects and finding an approved mockup after several revisions |
| Agent messages | Whether ACP covers the needed capabilities efficiently | Measure live and replay behavior and storage costs |
| Workflows and queue | Evolving steps, concurrency, updated briefs and merge permissions | Editable presets, explicit snapshot updates and project policies |
| Remote and mobile | Hosting order, worker access and approvals away from the laptop | Local first, then test an always-on coordinator and scoped phone approvals |
| Backup destinations | Which external exports should support full restore | Test a local round trip first, consider Notion for readable copies |

## Conversation history

- **2026-12-25, initial brainstorm.** Proposed a lifecycle from capture through exploration, design, build, review and delivery. A tentative sequence was local foundations, ideas, design, queue, distributed execution and autonomy. No sequence committed.
- **2026-12-25, first review.** Confirmed the product direction and freedom to start fresh. Added convergence of ideas, discoverability, technical inspection, mockup plus brief, configurable parallelism, project-specific review, mobile access and visual stability. Raised concerns about shared message normalization. The alternative above is pending review.

- **2026-12-25, second review.** Reoriented the MVP around iterating on Octave itself. Added project groups, problem-first capture and joint verification. Accepted standalone designs first, pinned handoffs, editable knowledge, reversible organization and portable local backup. Deferred Azure and ruled out migration. Raised ACP, performance and disk usage for investigation.

- **2026-12-25, third review.** Accepted ACP first. Prioritized independent parallel work, diagnostics and agent-run tests. Combined brainstorming and standalone mockups in the MVP with a portable handoff to external agents. The navigation pattern remains open.

- **Fourth review.** Avoid IDE tabs. Focus one discussion across multiple active projects. Existing habit is to close after merge and open a fresh chat for further iteration. Explored shared memory, dropping ideas and restarting without inheriting old proposals.

- **Fifth review.** Simplified navigation around active projects. Archive quietly, automate memory, distinguish discarded experiments from integrated behavior and offer in-app reporting. Accepted reversible organization, explicit splitting, portable handoff and autonomous testing.

- **Sixth review.** Confirmed optional incident descriptions and deferred visual polish. Prioritized starting and retrieving interactive mockups within a brainstorming conversation. See Mockups during brainstorming for the proposed workflow.

- **Seventh review.** Added the canvas and comment interaction study. Resizable panes are a general design requirement. The study keeps one preview at a time with a canvas for navigating versions.

- **Eighth review.** Moved the canvas into the resizable preview pane, removed the persistent grip, restored hover highlighting and introduced a keyboard guide.

- **Ninth review.** Replaced the shortcut legend with contextual key hints. Allow canvas panning from any card as well as blank space.

- **Approval follow-up.** Connect the approval button and explicit chat requests to one durable, version-specific decision.

- **Tenth review.** Replaced the all-revisions canvas with a tree of directions. Added pinch zoom and the option to branch several alternatives at once. Grouping by direction remains a prototype choice for review.

- **Eleventh review.** Make continued iteration the default. Branch explicitly using a custom prompt and combine ideas from multiple explorations before approval. Removed the shortcut settings popover.

- **Handoff exploration.** Added a local, agent-independent export prototype. Test the value of the brief and how much review is necessary before implementing direct agent dispatch.

- **Integrated workspace.** Combined the project list, durable notes, design studio and handoff. Paper, Signal and Gallery are available for comparison. No visual direction is locked in.

- **Gallery follow-up.** Gallery felt closest, with reservations. Compare the placement and relative size of previews while keeping project navigation, discussion and controls consistent. No layout has been approved.

- **Grid selected.** Keep mockups together beneath the reply. Hide the style picker in everyday use. Incorporated the first supplied Octave logo assets.

- **Visual identity.** Explored Minimal, Soft, Precision and Immersive on the same Grid discussion and design preview. Keep the original Grid reference available.

- **Original preferred.** Continue with the branded Grid after comparing all four treatments. Keep the alternatives accessible in the prototype.

- **Busy workspace study.** Tested a pinned request count with stable project order. A folded project concealed the third review, so folded headers now surface pending counts. The sample is separate from everyday drafts.

- **Core planning.** Explore starting development alongside visual refinement. The proposed first milestone is reliable local brainstorming with a real agent, followed by standalone design and portable handoff.

- **Earlier architecture proposal, superseded.** Begin with a local service and browser UI. Keep the workspace alive across window closes. Validate service restart, storage and ACP behavior before choosing a desktop wrapper. This remains a proposal.

- **Desktop priority.** The desktop application comes first. A modular monolith is agreed. Concurrent worktrees and independent tests are essential. Electron and a bundled core process are proposals for the first isolation experiment.

- **Runtime and testing review.** Compare actual resource use and desktop automation before locking in Electron. Use small real-agent tests to improve offline simulations, with a shared allowance across development instances.

- **Stack chosen.** Proceed with Electron, TypeScript and React. Skip the Tauri comparison build. Use the [discussion model](docs/domain.md) to plan independent desktop, core and adapter work.

- **Implementation handoff.** The stack and three project and discussion relationships are agreed. [M0](docs/M0.md) gives a separate implementation session a stable target while this session continues product exploration.

- **Project memory exploration.** Separate preferences, approvals and delivery evidence. Try one-sentence corrections, clean restarts and scoped cross-project decisions against synthetic examples. These proposals leave M0 unchanged.

- **Memory acquisition.** [How knowledge reaches the next agent](docs/memory.md#how-knowledge-reaches-the-next-agent) proposes local capture of explicit actions, source-linked suggestions during active turns, revision checks for concurrent edits and an inspectable brief for each run. Try the same fixture across providers before adding background calls.

- **Memory accuracy review.** Personal working preferences can carry across projects. Keep approved briefs pinned and flag drift. The two-live-tests-per-day proposal was too restrictive. [The offline extraction experiment](docs/memory.md#first-extraction-experiment) found that qualified agreement is easy to misread. Background agents and close versus quit behavior still need discussion.

- **Model evaluation and ideas.** [The held-out experiment](docs/memory.md#held-out-model-experiment) recovered all five agreed choices but overstated a tentative preference. Track suggestions separately from commitments. Background agents are parked, and the window lifecycle, shared monitoring and scoped knowledge are confirmed.

- **Project creation and settings.** Prototype a name-only start, optional repositories and project overrides. Keep history reachable inside project details. Treat the Haiku result as a baseline for later frontier-model evaluation.

- **After M0.** Local main reached f90d749. [M1](docs/M1.md) proposes taking the desktop from scripted fixtures to a real brainstorming workflow. Project creation is quieter in the populated sidebar. Agent preference controls now cover backend, model and thinking level.

- **M1 review.** Retain the subdued project creation shortcut in populated workspaces. M1 scope looks good. Plan two parallel sessions with reliability checks shared between them. The real connector must never run the startup demo prompt.

For future rounds, record the reason behind each decision, preserve superseded proposals in the history and update the parked list. A useful test for Octave itself is whether it could turn this discussion into a navigable project automatically.
