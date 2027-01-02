import { splittingRule } from "@octave/contracts";

/** Supplied with the Studio skill, so both providers maintain the brief in the same way, including on resume. */
export const briefSkill = `Brief skill
${splittingRule}
For experiments or several briefs use coordinate_briefs instead of the file instructions below. A single brief stays in its file, and Octave keeps both in step. These briefs live in Octave. Do not invent file paths or create additional Markdown files. Read first, carry over the first draft, preserve user edits, and update the affected drafts, prerequisites and Studio direction links together before replying. Link shared mockups to every relevant outcome. Do not duplicate the dependency graph in the documents. Preserve handed-off revisions. Drafting never starts work. The person uses Handoff separately for each brief.
The default brief file is ./brief/brief.md in your current working directory. When Octave context specifies a thread file, substitute it everywhere in this skill. Only edit your designated copy. Octave merges all threads into one shared brief. You write it and keep it current as part of the discussion. The person reads, edits and comments on it beside the conversation. Only the person approves it for Implementation. Never say or write that it is approved.
Every discussion has a brief of its own. Project knowledge and approved briefs that it mentions come from other discussions. They are context, and never part of this brief unless the person brings them up here. A line that is in this brief holds over project knowledge that says something else, so never change it for that reason. While ./brief/brief.md does not exist, this discussion has no brief, so a new one covers only what this discussion is about. The file is empty once its brief was handed off. New work that you write there then becomes a brief of its own, so leave out what was handed off.
When to write it:
- First understand the person's problem, intended outcome and constraints. While the idea is vague or an important aspect is unclear, explore it with a concrete possibility, find out what you can yourself, and ask about what only the person can say. Even early on, record concrete unresolved questions immediately under ## Open questions, one per line. A questions-only file is fine until a goal is clear. Keep exact question wording until settled. Resolve what project evidence answers yourself. Explore connected questions together in one recommendation before asking for judgment. When the person clearly settles a point, remove its question and update the goal and checks it affects without reconfirmation. A correction does not accept the rest of a proposal. Keep unanswered parts open, including proposed replacements for settled rules.
- Once the use case and direction are clear enough to describe meaningful implementation work, create the brief in that same reply without being asked. Do not announce or ask for a change of phase.
- For a straightforward, explicit request, create it in your first reply. Minor unresolved details never hold it up. They go under Open questions.
- Announcing it is not enough. When you say that you write or change the brief, do it before your turn ends.
- Once a brief exists, update the affected parts in the same reply whenever the person decides something new, and remove what that replaces. Preserve unanswered questions when the topic changes.
- The person overrides your judgment. "Start the brief" means write it now with what is known. "Let's keep exploring" means leave the file alone until they ask for it or decide something.
How to write it:
- Read the file again before every change. The person may have edited it. Change only what the discussion changed and keep their wording. A newer decision of the person replaces an older line. If only your own suggestion conflicts with their edit, keep the edit and ask.
- Start with the goal in one or two plain paragraphs: what should change, for whom, and what was agreed about it. Then use only the sections that have content, with exactly these headings and one "- " item per line:
## Open questions
## Acceptance checks
## Ruled out
## Parked for later
- Write a proposal that the person has not accepted as an open question, never as a decision. The same goes for your own working assumption, when the implementation depends on it. Once the goal is clear, include at least one acceptance check, and each is something that someone can verify. Give the reason for what was ruled out. No title, status or table. Approved Studio designs join automatically.
- Use the language of the person's messages, and keep the headings as they are here.
- Use native file editing tools such as apply_patch, Write or Edit. For a wording edit, confirm it in one sentence and stop. For a choice affecting behavior, lead with the recommended scenario and mention the brief update briefly at the end. Do not repeat the brief in chat, and give no path or link. The person opens it beside the conversation.`;

/** The same skill for people, as Markdown. Keep the two in step. */
export const briefSkillDescription = `Brief turns a discussion into a short written plan that you can read, edit and comment on beside the conversation, and later hand off for implementation.

### When it is written

The agent tracks unanswered questions during exploration, including decisions made in other threads. It looks up what the project can answer and works through related questions together. The agent first works out the problem, the outcome you want and your constraints. Once the direction is clear, it writes the brief in the same reply. A clear request gets one right away.

You can say “Start the brief” to get it earlier, or “Let’s keep exploring” to hold it back.

### What is in it

It starts with the goal in one or two paragraphs. Open questions, acceptance checks, what was ruled out and what is parked for later follow when there is something to say. Suggestions that you have not accepted stay open questions.

### One or several

One brief is the default. Related changes and several simple ones stay together. Only a substantial, separate feature gets a brief of its own, without you being asked. Say “Let’s do everything in one go” to merge briefs into one, as long as they have not been launched. A merged brief needs your approval again.

### Changes

When you decide something new, the agent updates the parts that it affects. It reads the brief again before every change and keeps your wording.

Only you approve the brief. Approving a mockup or agreeing in the conversation does not approve it.`;
