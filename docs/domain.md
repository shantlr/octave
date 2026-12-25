# What belongs to a discussion?

Working proposal for the [first real discussion](core.md). **Agreed** — projects can exist without repositories. Discussions can span several projects and survive changes of agent. The home project, link presentation and specific records below are proposed ways to support these requirements.

## Example — one booking change

    OES · Passenger type at checkout
      ├── Also linked from Reginald
      ├── Draft and transcript
      │     ├── Claude session · explore the flow
      │     └── Codex session · check fixture compatibility
      ├── Decision · existing fixtures default to adult
      └── Approved brief v1
            ├── oes-v2 · checkout change · merged
            └── reginald · fixture change · under review

One discussion has one home project and optional links to other projects. Show one row under OES with a Reginald reference. Opening the reference from Reginald leads to the same draft, transcript and pending decisions. Count a pending request once in Needs you. Opening a linked discussion does not grant access to either repository.

A project may start with no repository. A product with a frontend and backend may have two. A group is a reusable selection of related projects. Adding a group to a discussion resolves its current members explicitly so future group edits cannot silently expand the discussion's scope.

## What to build first

| Record | Lifetime and ownership |
| --- | --- |
| Project | Owns its knowledge and default discussion list. Optional repository links can follow. |
| Discussion | Has a stable ID, home project, title, optional linked projects and open or closed status. A draft belongs to this discussion. |
| Entry | Ordered within one discussion. Can reference an exact source, run or design revision. Load history in pages. |
| Agent session | Belongs to one discussion and one provider. Provider session identifiers stay inside the adapter. A discussion can have zero or many sessions over time. |
| Run | One submitted request in a session. Distinguish streaming, waiting, completed, cancelled, failed and interrupted. Multiple discussions can run concurrently. |
| Pending request | Bound to one run and live connection. Answer once or expire. Closing a window leaves a live request intact. |
| Decision | Carries rationale, source entry, status and explicit project scope. Later decisions can supersede earlier ones without erasing their history. |

Keep knowledge and execution separate. In the example, both projects can reuse the fixture compatibility decision. An unrelated Reginald discussion does not inherit the entire OES conversation. Reuse relevant confirmed decisions automatically and show the source. Keep speculative proposals, abandoned drafts and unmerged changes out of claims about current behavior.

## Four actions worth distinguishing

| User action | What follows |
| --- | --- |
| Continue tomorrow | Open the same discussion. Restore the draft and history even if its provider is unavailable. |
| Switch agents | Keep the discussion. Give the new session a brief with selected context and sources. Reuse native session state only where supported. |
| Start over | Open a fresh discussion with confirmed project facts. Leave the old exploration behind. |
| Drop an experiment | Close it with the outcome recorded. Preserve the source and any unrelated decisions. Never mark the abandoned implementation as merged. |

A design approval pins a revision. Implementation progress belongs to each repository change. A later draft cannot change a queued brief. A combined verification result names both exact revisions and goes stale when either changes.

## First shared test fixture

Use the same fixture in the React renderer, TypeScript core and desktop isolation tests. No live subscription needed.

1. Open OES checkout and Octave diagnostics. Save a draft in diagnostics.
2. Submit the checkout request twice with the same submission ID. Expect one run. Switch to diagnostics before the first reply.
3. Deliver a delayed checkout reply and a permission request. Assert the diagnostics draft and focus stay intact. Needs you shows one item, even through two project links.
4. Disconnect the agent. The request expires. Replay the last event and verify that no action runs and the reply appears once.
5. Restart the app offline. Recover both discussions and the draft. Start a fresh session in checkout. Export the fixture decision and verify that diagnostics content is absent.

For M0, exercise the sequence with synthetic IDs and fake events in two independent Electron instances. M1 adds durable discussions and a real ACP adapter. Defer group management, repository execution, automatic extraction and the design approval workflow until their product surfaces need them.
