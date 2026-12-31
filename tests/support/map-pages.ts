import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureIds } from "@octave/core/scenarios";

const style = `*{box-sizing:border-box}body{margin:0;min-height:100vh;color:#202139;background:#fff;font:16px/1.5 system-ui}main{padding:44px 52px}h1{margin:0 0 6px;font-size:30px}h2{font-size:18px}p{margin:0 0 20px;color:#63677f}section{display:flex;justify-content:space-between;align-items:center;gap:16px;margin:12px 0;padding:18px 20px;border:1px solid #e3e4ee;border-radius:12px}section b{display:block}button{padding:10px 18px;border:1px solid #d5d6e2;border-radius:9px;font:inherit;background:#fff}button.main{color:#fff;border-color:transparent;background:#5945b6}input,select{width:300px;padding:9px 12px;border:1px solid #d5d6e2;border-radius:9px;font:inherit}.week{display:grid;grid-template-columns:repeat(7,1fr);gap:8px;margin:20px 0}.week i{height:90px;padding:10px;border-radius:9px;font-style:normal;background:#f3f2fb}.week .on{color:#fff;background:#5945b6}.cards{display:grid;grid-template-columns:1fr 1fr;gap:18px}.cards section{display:block}`;
const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><title>${title}</title><style>${style}</style></head><body><main>${body}</main></body></html>`;
const row = (label: string, value: string, action = "Change") => `<section data-label="${label}"><div><b>${label}</b>${value}</div><button>${action}</button></section>`;
const week = (days: string, on: number[]) => `<div class="week" data-label="${days}">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day, at) => `<i${on.includes(at) ? ' class="on"' : ""}>${day}</i>`).join("")}</div>`;

const setUp = "Set up an Octie";
const watch = "Watch a run";
const step = (name: string, order: number, action = "", more: object = {}) => ({ name, order, action, change: "", ...more });

export interface MapPage {
  path: string;
  html: string;
  design: Record<string, unknown>;
}

const octies = (body: string) => page("Octies", `<h1>Octies</h1><p>Small helpers that work on a schedule.</p>${body}`);
const template = (body: string) => page("Template", `<h1>Issue triage</h1><p>Sorts new issues every morning.</p>${body}`);
const shared = `${row("Instructions", "Read new issues and label them")}${row("Model", "Small and fast")}`;

/** A made-up feature as someone saw it last. */
export const firstPages: MapPage[] = [
  { path: "octies/v1", html: octies(`<input aria-label="Search" placeholder="Search Octies"><section><b>Issue triage</b><button>Open</button></section><section><b>Weekly digest</b><button>Open</button></section>`), design: { title: "Octies list", screen: "Octies", purpose: "Find a helper and see what it does next.", flows: [step(setUp, 1, "Open a template"), step(watch, 1, "Open a run")] } },
  { path: "template/v1", html: template(`${shared}<section data-label="Schedule"><div><b>Schedule</b><select aria-label="Repeat"><option>Weekly</option><option>Daily</option></select></div></section><button class="main">Use template</button>`), design: { title: "Template", screen: "Template", purpose: "Decide what the Octie does and when it runs.", flows: [step(setUp, 2, "Use template")] } },
  { path: "launch-a/v1", html: page("Launch", `<h1>Turn it on</h1><p>In your project</p>${row("Schedule", "Mondays at 09:00")}${row("Reply", "In a new discussion")}<button class="main">Turn on</button>`), design: { title: "One sentence", screen: "Project setup", purpose: "Confirm where it works.", flows: [step(setUp, 3, "Turn on")] } },
  { path: "run/v1", html: page("Run", `<h1>Issue triage</h1><p>Running since 09:00</p><section><b>Read 12 issues</b><button>Show</button></section><section><b>Run history</b><button>Open history</button></section>`), design: { title: "Run", screen: "First run", purpose: "See what it is doing right now.", flows: [step(setUp, 4), step(watch, 2, "Open report")] } },
  { path: "report/v1", html: page("Report", `<h1>Report</h1><p>12 issues, 9 labels</p><section><b>Three need you</b><button>Review</button></section>`), design: { title: "Report", screen: "Report", purpose: "Read the outcome in a minute.", flows: [step(watch, 3)] } },
];

/** What an agent makes of it in one reply: a redesign, an edit in place that it only half explains, two versions, a question and ideas. */
export const changedPages: MapPage[] = [
  { path: "octies/v2", html: octies(`<div class="cards"><section data-label="Issue triage"><h2>Issue triage</h2><p>Every weekday. Next run: tomorrow at 09:00</p><button>Open</button></section><section data-label="Weekly digest"><h2>Weekly digest</h2><p>Fridays. Next run: Friday at 16:00</p><button>Open</button></section></div><h2 data-label="Recent activity">Recent activity</h2><p>Issue triage labeled 9 issues</p>`), design: { title: "Octies as cards", parent: "octies/v1", screen: "Octies", purpose: "Find a helper and see what it does next.", flows: [step(setUp, 1, "Open a template"), step(watch, 1, "Open a run")], review: { title: "Octies are cards now", reason: "Each one says what it does next, so you open fewer of them.", redesign: true, changes: [{ part: "Issue triage", text: "Every card says what it does and when it runs next" }, { part: "Recent activity", text: "Recent activity is new" }], ideas: ["Bring back the search field", "Show failed runs first"] } } },
  { path: "template/v1", html: template(`${shared.replace("Small and fast", "Large and careful")}${week("Schedule", [0, 1, 2, 3, 4])}<button class="main">Use template</button>`), design: { title: "Template", screen: "Template", purpose: "Decide what the Octie does and when it runs.", flows: [step(setUp, 2, "Use template")], review: { title: "The schedule is a week you click", reason: "The template now owns the schedule. That is also why Project setup changed.", changes: [{ part: "Schedule", text: "Click the days instead of a list" }], question: { text: "May a project change the schedule?", options: ["Yes, for itself", "No, only the template"], preferred: "Yes, for itself", reason: "Teams work at different hours, and the template stays the default." } } } },
  { path: "launch-a/v1", html: page("Launch", `<h1>Turn it on</h1><p>In your project</p><section data-label="Summary"><b>Runs every weekday at 09:00 and replies in a new discussion.</b></section><button class="main">Turn on</button>`), design: { title: "One sentence", screen: "Project setup", purpose: "Confirm where it works.", flows: [step(setUp, 3, "Turn on")], review: { title: "Two ways to confirm it", reason: "The schedule comes from the template, so a project only has to confirm it.", changes: [{ part: "Summary", text: "One sentence says what will happen" }], tradeoff: "Fastest to read, hides where settings come from", recommended: "Most people only want to check it and go on." } } },
  { path: "launch-b/v1", html: page("Launch", `<h1>Turn it on</h1><p>In your project</p>${row("Schedule", "From the template", "Override")}${row("Reply", "From the project", "Override")}<button class="main">Turn on</button>`), design: { title: "List of sources", parent: "launch-a/v1", screen: "Project setup", purpose: "Confirm where it works.", flows: [step(setUp, 3, "Turn on")], review: { changes: [], tradeoff: "Shows where each setting comes from, takes longer" } } },
];

export const plannedScreens = [
  { id: "paused", title: "Paused Octie", purpose: "Understand why it stopped and start it again.", flows: [step(setUp, 5, "", { after: "run", via: "Pause" })], question: { text: "Who may start it again?", options: ["Anyone in the project", "Only its owner"], preferred: "Anyone in the project", reason: "Nobody has to wait for one person." } },
  { id: "notify", title: "Notification", purpose: "Hear about a problem on the phone.", device: "phone", flows: [step(watch, 4, "")] },
];

export const studioFolder = (root: string, profile: string) => join(root, "profiles", profile, "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio");

/** As an agent writes them. Octave finds them at the end of its reply. */
export function writeMap(folder: string, pages: readonly MapPage[], planned?: readonly object[]) {
  for (const { path, html, design } of pages) {
    mkdirSync(join(folder, path), { recursive: true });
    writeFileSync(join(folder, path, "index.html"), html);
    writeFileSync(join(folder, path, "design.json"), JSON.stringify(design));
  }
  if (planned) writeFileSync(join(folder, "map.json"), JSON.stringify({ planned }));
}
