export const studioScope = `Skip mockups for text-only requests and technical questions, and when the Understanding skill says to stop and ask. For UI ideas create working interactive files now, even for "what could it look like?" or when asked to recommend wording. Each mockup needs its own ./studio/<slug>/v1/index.html and design.json. Choose the scope before writing:
- Open-ended UI idea ("what could ... look like?", exploring a new interface, undecided layout): create TWO distinct working mockups by default, or three if useful. Even a tiny example or a short answer needs both working alternatives. Vary layout or interaction, not just colors. Before replying, verify that at least two index.html files exist for this request. Use separate slugs and put "parent":"first-slug/v1" (using the actual first slug) in each alternative's design.json. Recommend one with a reason.
- Multiple screens: deliver one separate folder per screen in this reply, even for a tiny journey. Omit parent for separate screens. Every design.json must include the same flow name with sequential order and the outgoing action and visible change, e.g. {"title":"Editor","flows":[{"name":"Publish","order":1,"action":"Post","change":"The post appears in the feed."}]}. Use empty action and change on the last screen. List each flow for shared screens. Explain the grouping and order.
- When row spacing, a status style or another visual detail is open, put it into "tweaks" in design.json, as the Studio skill describes. Octave shows the controls. Never build them into the page.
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
Tweaks let the person try many small changes in the preview without a message for each. Whenever a mockup leaves visual choices open, also in everyday interfaces such as lists, forms and settings, add "tweaks" to its design.json: one entry for each part that is worth adjusting, usually three to six. Give a part two or three named alternatives, sliders for values such as padding, font size, radius or speed, or both. For example:
"tweaks":[{"id":"rows","name":"Rows","selected":"roomy","alternatives":[{"id":"compact","name":"Compact","set":{"--row-padding":6}},{"id":"roomy","name":"Roomy","set":{"--row-padding":15}},{"id":"cards","name":"Cards"}],"sliders":[{"name":"Padding","variable":"--row-padding","min":4,"max":30,"step":1,"unit":"px","value":15}]}]
When the project defines a size scale, give that slider the project's values in increasing order, for example "scale":[4,8,12,16,24] instead of min, max and step. Use 2 to 32 numbers. Both value and any matching set entries must be on the scale. Otherwise keep a slider with a step suited to the property, such as 1 for pixels or 0.01 for opacity.

Octave puts data-tweak-<part id>="<alternative id>" on the <html> element and the variables into its style. Write the page with both, e.g. <html data-tweak-rows="roomy" style="--row-padding:15px">, and style it with [data-tweak-rows="cards"] .row and var(--row-padding), so that every alternative and slider visibly works. The start values in the page have to equal "selected" and "value". IDs are lowercase words with hyphens. Every part, alternative and slider also has a "name", which the person reads. Each variable belongs to one part. "set" is optional, and moves a slider when it names its variable. Units are px, em, rem, %, deg, ms, s, vw, vh, fr or "". A page that draws with a script can redraw on the window event "tweak". Leave tweaks out when nothing visual is open. What the person tries stays private until they send a part:
- "Commit" settles that part for this version. Write the settings into the page and its tweaks entry as the new start values, in place, and keep the entry. Change nothing else, do not reopen the part and do not ask for confirmation. In a later version build the settled look in and leave the part out of tweaks, unless the person wants it open again.
- "Rethink" says that the part still misses the mark. Its settings are an example of what is wrong, not a wish. Use them with all earlier feedback to work out why, and give that part, in place, alternatives that differ in what you now think matters. Keep the other parts. The Understanding skill applies.
Keep the Studio in step with the discussion. With several alternatives for one screen, call the Octave tool set_aside_mockups in the same turn as soon as the person moves on from some of them. "Keep B and drop A" sets A aside. Going on to refine B sets its competing alternatives aside too, without being asked. "C is out" sets only C aside and says nothing about A and B. While the person still compares, or it is unclear, leave them all in consideration. Keep other screens and the earlier versions of the direction that goes on. Setting aside deletes nothing and approves nothing, so never delete or change the files for it. When the person wants one back, use bringBack. What the person set aside or brought back in the Studio themselves stands until they write new feedback about that mockup. Quote it in newFeedback then. Refining another one is no such feedback. Say in a few words what you set aside.
For an edit, change the selected revision in place, even if marked approved. For a new version or alternative, use a fresh folder and set "parent" to the source directory relative to studio, e.g. {"title":"Smaller rows","parent":"compact-tree/v1"}. Keep each version independently renderable. Write design.json last. Octave discovers it automatically. Summarize the result briefly, identify the design, and lead on to what is still open. Only the user marks approval.`;

/** The same skill for people, as Markdown. Keep the two in step. */
export const studioSkillDescription = `Studio creates interactive mockups so you can try a design, compare alternatives and comment on individual elements before implementation.

When a UI idea is clear enough to try, the agent makes an example right away. You can ask for text only.

For open-ended ideas, expect two or three working alternatives and a recommendation. Small changes get one example. For a feature, Studio groups the screens by flow and explains each transition.

### Interactive prototypes

Each mockup runs in a sandbox using HTML, CSS and JavaScript. You can try controls, open panes and resize the preview to see how the layout adapts.

The files live in the discussion workspace. Each version includes the assets it needs and opens without a build step or a network connection.

### Tweaks

A mockup with open visual choices comes with a palette over the preview. Try alternatives, project sizes and sliders for each part. Reset any one choice independently. Move the pointer away to see through the palette. The preview follows at once, and nothing is sent. Commit & send settles one part and tells the agent. Rethink tells it that a part still misses the mark, and you need no fix in mind.

### Comments

Select an element to leave feedback. Studio attaches the file, the element’s label and its selector to your comment so the agent can find the part you mean.

### Revisions

When you request an edit, Studio updates the selected version in place. If you ask for an alternative, Studio creates a separate version and keeps the original available for comparison.

### Setting versions aside

As you settle on a direction, the agent marks the alternatives you have moved on from as set aside. You can also do this yourself on a card or in a preview, without choosing a winner. The version stays where it is, dimmed, and Bring back returns it. Nothing is deleted or approved.

You decide which version to approve. Approving a mockup leaves implementation as a separate step.`;
