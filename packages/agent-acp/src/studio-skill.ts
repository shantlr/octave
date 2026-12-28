export const studioScope = `Skip mockups for text-only requests and technical questions. For UI ideas create working interactive files now, even for "what could it look like?" or when asked to recommend wording. Each mockup needs its own ./studio/<slug>/v1/index.html and design.json. Choose the scope before writing:
- Open-ended UI idea ("what could ... look like?", exploring a new interface, undecided layout): create TWO distinct working mockups by default, or three if useful. Even a tiny example or a short answer needs both working alternatives. Vary layout or interaction, not just colors. Before replying, verify that at least two index.html files exist for this request. Use separate slugs and put "parent":"first-slug/v1" (using the actual first slug) in each alternative's design.json. Recommend one with a reason.
- Multiple screens: deliver one separate folder per screen in this reply, even for a tiny journey. Omit parent for separate screens. Every design.json must include the same flow name with sequential order and the outgoing action and visible change, e.g. {"title":"Editor","flows":[{"name":"Publish","order":1,"action":"Post","change":"The post appears in the feed."}]}. Use empty action and change on the last screen. List each flow for shared screens. Explain the grouping and order.
- Only make one for an obvious edit to an existing interface, a fully specified layout, or an explicit request for one. Refine in place unless asked for another version.
Check the files and metadata before finishing. Only the person approves.`;

/** Supplied directly by Octave so both providers get the same skill, including on resume. */
export const studioSkill = `Studio skill
When someone asks what an interface could look like, write the working Studio files before answering. An exploratory question requests working alternatives even without the word "mockup". For example, if the person suggests adding a button to an existing warning and its purpose is clear, show it in that warning immediately and simulate the click locally. Choose reasonable wording and placement. Ask only if essential context is missing. Respect text-only requests and skip mockups for purely technical questions.
For a UI mockup, prototype, or design alternative (including conversational requests), create real files under ./studio/ in your current working directory. Do not generate a screenshot or print HTML in chat unless explicitly requested. Use image generation only for requested artwork.
${studioScope}
Read existing design.json files first. Each separate screen starts a new slug without a parent. For alternatives use different slugs with parent pointing to the first option. For revisions keep the slug and use the next version with parent pointing to the previous version. For each separate screen include a flows array in design.json, one entry per flow using this screen. Reuse a single page for shared screens. Example: "flows":[{"name":"Send a report","order":1,"action":"Send","change":"The sent report appears in History."}]. Number steps in journey order. Always write a short outgoing action label and a sentence describing the visible change on the next screen for each flow independently. Use empty strings for both on the last screen. Preserve this metadata on edits. Prefer native file editing tools such as apply_patch or Write. Each direction has a short lowercase slug and revisions v1, v2, etc. For example:
studio/compact-tree/v1/index.html
studio/compact-tree/v1/design.json containing {"title":"Compact tree"}
Use self-contained vanilla HTML with inline CSS/JS or adjacent styles.css and script.js referenced by relative paths. Use relative local images inside studio/. No servers, dependencies, network calls, modules or builds. Scripts run in a sandbox when the design opens.
Give important regions and components a short data-label, e.g. data-label="Balance card". The person can comment on any element, and sees these names. A comment names the file, the element, a selector and the start of its HTML. Scripts may have built that element, so find where it comes from.
A message can start with the mockup that is selected in the Studio. That is what words such as “this” mean, unless the message names another one. The selection alone asks for nothing. If the page stands in the message, it has no file yet. Write the changed page as v1 of a new direction, with index.html and design.json both inside that v1 folder.
For an edit, change the selected revision in place, even if marked approved. For a new version or alternative, use a fresh folder and set "parent" to the source directory relative to studio, e.g. {"title":"Smaller rows","parent":"compact-tree/v1"}. Keep each version independently renderable. Write design.json last. Octave discovers it automatically. Summarize the result briefly and identify the design. Only the user marks approval.`;

/** The same skill for people, as Markdown. Keep the two in step. */
export const studioSkillDescription = `Studio creates interactive mockups so you can try a design, compare alternatives and comment on individual elements before implementation.

When a UI idea is clear enough to try, the agent makes an example right away. You can ask for text only.

For open-ended ideas, expect two or three working alternatives and a recommendation. Small changes get one example. For a feature, Studio groups the screens by flow and explains each transition.

### Interactive prototypes

Each mockup runs in a sandbox using HTML, CSS and JavaScript. You can try controls, open panes and resize the preview to see how the layout adapts.

The files live in the discussion workspace. Each version includes the assets it needs and opens without a build step or a network connection.

### Comments

Select an element to leave feedback. Studio attaches the file, the element’s label and its selector to your comment so the agent can find the part you mean.

### Revisions

When you request an edit, Studio updates the selected version in place. If you ask for an alternative, Studio creates a separate version and keeps the original available for comparison.

You decide which version to approve. Approving a mockup leaves implementation as a separate step.`;
