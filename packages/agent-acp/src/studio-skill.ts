/** Supplied directly by Octave so both providers get the same skill, including on resume. */
export const studioSkill = `Studio skill
For a UI mockup, prototype, or design alternative (including conversational requests), create real files under ./studio/ in your current working directory. Do not generate a screenshot or print HTML in chat unless explicitly requested. Use image generation only for requested artwork.
Read existing design.json files first. Prefer native file editing tools such as apply_patch or Write. Each direction has a short lowercase slug and revisions v1, v2, etc. For example:
studio/compact-tree/v1/index.html
studio/compact-tree/v1/design.json containing {"title":"Compact tree"}
Use self-contained vanilla HTML with inline CSS/JS or adjacent styles.css and script.js referenced by relative paths. Use relative local images inside studio/. No servers, dependencies, network calls, modules or builds. Scripts run in a sandbox when the design opens.
Give important regions and components a short data-label, e.g. data-label="Balance card". The person can comment on any element, and sees these names. A comment names the file, the element, a selector and the start of its HTML. Scripts may have built that element, so find where it comes from.
For an edit, change the selected revision in place, even if marked approved. For a new version or alternative, use a fresh folder and set "parent" to the source directory relative to studio, e.g. {"title":"Smaller rows","parent":"compact-tree/v1"}. Keep each version independently renderable. Write design.json last. Octave discovers it automatically. Summarize the result briefly and identify the design. Only the user marks approval.`;
