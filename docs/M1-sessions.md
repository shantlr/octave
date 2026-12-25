# Starting M1 in two Jean-Claude sessions

Use the same planning commit for both worktrees. The [milestone](M1.md) defines the release criteria. The two tracks can start together. Keep the existing desktop tests deterministic while bringing up live agent support.

## Session A · Workspace and desktop integration

> Implement M1-A in a separate worktree. Read docs/M1.md and docs/M1-sessions.md. Own the shared types, SQLite migrations, core dispatch, preload bridge and React integration. Deliver an empty-profile walkthrough first, using a scripted capability fixture. Cover project creation, discussion links, history, agent defaults and paging. Include the M1-C window-close and Quit behavior, and the editable Markdown brief. Keep the existing M0 flows working. Publish the shared types early so B can adopt them. Use no live model calls on this track. Report the commit, test evidence, walkthrough and remaining integration work.

## Session B · Agent connection

> Implement M1-B in a separate worktree. Read docs/M1.md, docs/M1-sessions.md and docs/agent-testing.md. Start with a standalone ACP connector and deterministic transport tests in packages/core. Use the existing AgentConnector boundary, introducing adapter-specific modules as needed. Verify startup, capabilities, streamed text, cancellation, permissions, disconnects and cleanup. Own the adapter diagnostics and runtime selection in the utility process. Preserve the scripted connector for fixtures. Probe the real adapter with limited, monitored subscription usage in a synthetic project, keeping live tests out of CI. Report observed limitations, actual usage when available, test evidence and the integration commit. Coordinate schema or shared API changes through A.

## Where the branches meet

| Boundary | A supplies | B supplies |
| --- | --- | --- |
| Agent choices | Shared selection and capability types, fake catalog, persistent defaults, composer controls | Real capability discovery, backend validation and unsupported-option errors |
| Submission | Immutable effective selection and session reference persisted with the run | Resolve the provider session, stream a single run and close only its own connection |
| Events | Store, dispatch, display, deduplicate and page entries | Emit ordered updates and distinguish terminal outcomes including cancellation and failure |
| Desktop | Window lifecycle, bridge validation, renderer and application tests | Connector factory in the utility process and provider diagnostics |

**First sync.** A shares a small compiling commit defining selection, capability and terminal outcome types. B can build the transport and fake server before that commit arrives. Import those types when available. Keep adapter SDK objects and credentials out of renderer contracts. A owns changes to the root lockfile during initial setup. B declares any added dependency in its package and updates the lockfile after incorporating A's setup.

**Integration hazard.** M0's [core](../packages/core/src/core.ts) submits a scripted scenario prompt at startup. [The utility process](../apps/desktop/src/core/entry.ts) currently constructs one scripted agent for every run. Simply replacing that constructor with a live connector could send the sample prompt to a real provider. Keep seed requests explicitly scripted. Require a deliberate user submission to enter the live path. Assert zero live launches on app start, reload, reconnect, opening History and replaying fixtures, including when a live default was saved.

**Final sync.** Integrate A first, then bring its changes into B before connecting the desktop to the adapter. Run the combined release checks from M1.md on the integrated branch. A scripted demo alone does not establish a working live conversation. Record which provider actually ran and any unsupported options. Keep the brainstorming branch available for design iteration.
