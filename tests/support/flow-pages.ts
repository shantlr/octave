import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureIds } from "@octave/core/scenarios";

const style = `*{box-sizing:border-box}body{margin:0;display:flex;min-height:100vh;color:#302f41;font:4vw/1.45 system-ui}aside,.pane{padding:6vw 4vw}aside{width:40%;background:#f5f5fa;border-right:1px solid #e7e7ee}.pane{flex:1}b{display:block;margin-bottom:4vw;font-size:4.7vw}p{margin:3vw 0;color:#787688}em,.field,.cta{display:block;font-style:normal;padding:2vw;border-radius:1.5vw;margin:2vw 0}em{background:#e8e4fd;color:#514095;font-weight:600}.field{border:3px solid #dddde7}.cta{width:fit-content;background:#5945b6;color:white;padding:2vw 4vw}.dot{color:#11886a}.bar{height:2.4vw;margin-top:3vw;background:#e7e7ef;border-radius:2vw}.short{width:65%}`;
const editor = (scope: string) => `<div class="pane"><b>Idea reflections</b>${scope}Schedule<div class="field">Every Monday</div><div class="cta">Run now</div></div>`;
const scope = `Scope<div class="field">Project · Octave</div>`;
const templates = "<aside><b>Templates</b><em>Reflections</em>Digest</aside>";
const step = (name: string, order: number, action = "", change = "") => ({ name, order, action, change });
const run = "Run an Octie";
const schedule = "Change a schedule";

/** Two journeys through made-up screens. They share the sidebar, and the editor has an earlier revision and an alternative. */
export const flowPages = [
  { path: "a-editor/v1", title: "Original editor", flows: [step(run, 1, "Run now", "The new run appears in the sidebar.")], body: templates + editor("") },
  { path: "a-editor/v2", title: "Side pane", parent: "a-editor/v1", flows: [step(run, 1, "Run now", "The new run appears in the sidebar.")], body: templates + editor(scope) },
  { path: "b-sidebar/v1", title: "Octies in the sidebar", flows: [step(run, 2, "Open run", "The transcript opens for that run."), step(schedule, 1, "Edit schedule", "Schedule settings open for this Octie.")], body: `<aside><b>Octies</b><em>Reflections<br><span class="dot">● Running</span></em>Digest<p>Projects</p>⌄ Octave</aside><div class="pane"><b>Octave</b>Discussions<div class="bar"></div><div class="bar short"></div><div class="bar"></div></div>` },
  { path: "c-full/v1", title: "Full-page editor", parent: "a-editor/v2", flows: [], body: editor(scope) },
  { path: "d-transcript/v1", title: "Run transcript", flows: [step(run, 3)], body: `<div class="pane"><p>Octave &nbsp; / &nbsp; Run transcript</p><b>Idea reflections</b><span class="dot">● Running</span><div class="field">Read 6 discussions</div>Looking for related suggestions…<div class="bar short"></div></div>` },
  { path: "e-settings/v1", title: "Schedule settings", flows: [step(schedule, 2, "Save schedule", "The list shows the new run time.")], body: `<div class="pane"><b>Idea reflections</b>Repeat<div class="field">Every Friday</div>Time<div class="field">09:00</div><div class="cta">Save schedule</div></div>` },
  { path: "f-runs/v1", title: "Upcoming runs", flows: [step(schedule, 3)], body: `<div class="pane"><b>Upcoming runs</b><em>Friday · 09:00</em>Idea reflections<p>Monday · 10:00</p>Weekly digest</div>` },
];

export const studioFolder = (root: string, profile: string) => join(root, "profiles", profile, "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio");

/** As an agent writes them. Octave finds them at the end of its reply. */
export function writePages(folder: string, pages: { path: string; title: string; body: string; parent?: string; flows?: object[] }[]) {
  for (const { path, body, ...design } of pages) {
    mkdirSync(join(folder, path), { recursive: true });
    writeFileSync(join(folder, path, "index.html"), `<!doctype html><title>${design.title}</title><style>${style}</style>${body}`);
    writeFileSync(join(folder, path, "design.json"), JSON.stringify(design));
  }
}
