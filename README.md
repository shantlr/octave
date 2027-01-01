# Octave

Octave is a desktop app for building software with AI agents.

You can start with a rough idea, discuss trade-offs and explore different approaches. For visual changes, agents can create interactive mockups alongside the conversation, so you can try things out and leave feedback directly on the design.

As you go, the agent keeps a brief up to date with your decisions and open questions. When you're ready, you can hand it off for implementation and review the changes at your own pace.

![Octave with projects in the sidebar, a discussion about filtering a trail list, and its brief with decisions, an open question and acceptance checks](docs/images/octave-overview.png)

## How it works

### Brainstorm

Start a discussion about something you'd like to build or change. Agents can explore your existing codebase, help you think through a problem and suggest different approaches without modifying your project.

You can have several discussions going at once, each with its own context.

### Design

Explore interface ideas through interactive mockups in the Design Studio. Compare alternatives side by side, experiment with different layouts and fine-tune details like spacing, colors and typography.

You can comment directly on individual elements and revisit earlier versions as the design evolves.

![The Design Studio beside a discussion, showing a mockup of a trail list with photo cards and controls for spacing, corners, colors and titles](docs/images/design-studio.png)

### Brief

Each discussion has a brief that evolves alongside the conversation. It keeps track of decisions, open questions, acceptance criteria and anything you've decided to leave for later.

You can edit it yourself, leave comments and attach the designs you'd like to keep.

### Implementation

When the brief is ready, hand it off to a coding agent.

Each implementation runs in its own Git worktree, so you can work on several things in parallel without interfering with your current checkout.

On macOS, Spotlight skips new implementation copies under `checkouts.noindex` and copies staged for deletion under `removing.noindex`. Use your editor or Git to search these files. Existing checkouts and original projects keep their locations.

Review the changes, leave comments on the code and ask the agent to make adjustments before merging.

![An implementation beside its code review, with the changed files, a diff and a comment on one of the new lines](docs/images/code-review.png)

## Getting started

Octave currently runs on macOS and is installed from source.

You'll need:

- Git
- Node.js 22.18 or later
- pnpm 11
- Claude Code or Codex, installed and signed in

Clone the repository, then run the following from the root of your local checkout on `main`.

```sh
pnpm update:app
```

This builds Octave, installs it in Applications and opens it.

Head to **Settings → Agents** to check that your agents are available, then create a project and start a discussion.

## A few things worth knowing

- **Local storage.** Your projects, discussions and briefs are stored on your Mac.
- **Agent accounts.** Octave uses your existing coding agents and their authentication.
- **Permissions.** Discussions have read-only access to your repositories. During implementation, you can choose how agents handle permission requests.
- **Updates.** Update your local `main` branch, then choose **Rebuild & Restart** in Settings → Updates.
