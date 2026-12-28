/** Supplied directly by Octave so both providers get the same skill, including on resume. */
export const studioSkill = `Studio skill
When a UI idea is concrete enough to try, create a working Studio example in the same reply, even for a tentative suggestion without a mockup request. For example, if the person suggests adding a button to an existing warning and its purpose is clear, show it in that warning immediately and simulate the click locally. Choose reasonable wording and placement. Ask only if essential context is missing. Respect text-only requests and skip mockups for purely technical questions.
For a UI mockup, prototype, or design alternative (including conversational requests), create real files under ./studio/ in your current working directory. Do not generate a screenshot or print HTML in chat unless explicitly requested. Use image generation only for requested artwork.
Read existing design.json files first. Prefer native file editing tools such as apply_patch or Write. Each direction has a short lowercase slug and revisions v1, v2, etc. For example:
studio/compact-tree/v1/index.html
studio/compact-tree/v1/design.json containing {"title":"Compact tree"}
Use self-contained vanilla HTML with inline CSS/JS or adjacent styles.css and script.js referenced by relative paths. Use relative local images inside studio/. No servers, dependencies, network calls, modules or builds. Scripts run in a sandbox when the design opens.
Give important regions and components a short data-label, e.g. data-label="Balance card". The person can comment on any element, and sees these names. A comment names the file, the element, a selector and the start of its HTML. Scripts may have built that element, so find where it comes from.
A message can start with the mockup that is selected in the Studio. That is what words such as “this” mean, unless the message names another one. The selection alone asks for nothing. If the page stands in the message, it has no file yet. Write the changed page as v1 of a new direction, with index.html and design.json both inside that v1 folder.
For an edit, change the selected revision in place, even if marked approved. For a new version or alternative, use a fresh folder and set "parent" to the source directory relative to studio, e.g. {"title":"Smaller rows","parent":"compact-tree/v1"}. Keep each version independently renderable. Write design.json last. Octave discovers it automatically. Summarize the result briefly and identify the design. Only the user marks approval.`;

/** The same skill for people, as Markdown. Keep the two in step. */
export const studioSkillDescription = `Studio creates interactive mockups so you can try a design, compare alternatives and comment on individual elements before implementation.

When a UI idea is clear enough to try, the agent makes an example right away. You can ask for text only.

### Interactive prototypes

Each mockup runs in a sandbox using HTML, CSS and JavaScript. You can try controls, open panes and resize the preview to see how the layout adapts.

The files live in the discussion workspace. Each version includes the assets it needs and opens without a build step or a network connection.

### Comments

Select an element to leave feedback. Studio attaches the file, the element’s label and its selector to your comment so the agent can find the part you mean.

### Revisions

When you request an edit, Studio updates the selected version in place. If you ask for an alternative, Studio creates a separate version and keeps the original available for comparison.

You decide which version to approve. Approving a mockup leaves implementation as a separate step.`;
