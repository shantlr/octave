/** A list of projects with five adjustable parts, as an agent would write it. The names are made up. */
const slider = (name: string, variable: string, min: number, max: number, value: number) => ({ name, variable, min, max, step: 1, unit: "px", value });

export const tweakParts = [
  { id: "header", name: "Header", selected: "bold", alternatives: [{ id: "bold", name: "Bold" }, { id: "editorial", name: "Editorial" }, { id: "quiet", name: "Quiet" }], sliders: [slider("Title size", "--title", 16, 42, 25)] },
  { id: "rows", name: "Rows", selected: "roomy", alternatives: [{ id: "compact", name: "Compact", set: { "--padding": 6 } }, { id: "roomy", name: "Roomy", set: { "--padding": 15 } }, { id: "cards", name: "Cards", set: { "--padding": 10 } }], sliders: [slider("Padding", "--padding", 4, 30, 15)] },
  { id: "status", name: "Status", selected: "pills", alternatives: [{ id: "pills", name: "Pills" }, { id: "dots", name: "Dots" }, { id: "outline", name: "Outline" }], sliders: [slider("Text size", "--badge", 9, 18, 11)] },
  { id: "icons", name: "Icons", selected: "rounded", alternatives: [{ id: "rounded", name: "Rounded", set: { "--radius": "28%" } }, { id: "circle", name: "Circle", set: { "--radius": "50%" } }, { id: "square", name: "Square", set: { "--radius": "2px" } }], sliders: [slider("Icon size", "--icon", 20, 44, 32)] },
  { id: "names", name: "Names", selected: "medium", alternatives: [{ id: "regular", name: "Regular", set: { "--weight": 400 } }, { id: "medium", name: "Medium", set: { "--weight": 550 } }, { id: "bold", name: "Bold", set: { "--weight": 700 } }], sliders: [slider("Font size", "--name", 11, 19, 14)] },
];

const looks = [["◈", "In progress", "#e0f4ed", "#14745e"], ["✳", "In review", "#fff0d6", "#966113"], ["◒", "Planned", "#eeebff", "#7157bf"]];
const names = ["Brand refresh", "Spring campaign", "Website launch", "Design system", "Motion studies", "Product tour", "Field notes", "Mobile layouts"];
const rows = names.map((name, index) => {
  const [icon, state, paper, ink] = looks[index % 3]!;
  return `<div class="row" style="--bg:${paper};--fg:${ink}"><span class="icon">${icon}</span><div class="name">${name}<small>${index + 4} files</small></div><span class="badge">${state}</span></div>`;
}).join("\n");

export const tweakPage = `<!doctype html><html data-tweak-header="bold" data-tweak-rows="roomy" data-tweak-status="pills" data-tweak-icons="rounded" data-tweak-names="medium" style="--title:25px;--padding:15px;--badge:11px;--radius:28%;--icon:32px;--weight:550;--name:14px"><head><title>Projects</title><style>
* { box-sizing: border-box } body { margin: 0; padding: clamp(16px, 4vw, 40px); font: 13px system-ui; color: #212e31; background: #fff }
main { max-width: 590px; margin: auto } @media (min-width: 840px) { main { margin-left: 0; width: calc(100% - 295px) } }
.top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px } h1 { margin: 0; font-size: var(--title); letter-spacing: -.8px }
button { padding: 9px 13px; border: 0; border-radius: 8px; font: inherit; font-weight: 550; color: white; background: #187666 }
.row { display: flex; align-items: center; gap: 12px; padding: var(--padding) 2px; border-top: 1px solid #eaecee }
.icon { flex: none; display: grid; place-items: center; width: var(--icon); height: var(--icon); border-radius: var(--radius); font-size: calc(var(--icon) * .64); background: var(--bg); color: var(--fg) }
.name { font-size: var(--name); font-weight: var(--weight) } small { display: block; margin-top: 4px; font-size: 12px; font-weight: 400; color: #747584 }
.badge { margin-left: auto; padding: 5px 9px; border-radius: 20px; font-size: var(--badge); white-space: nowrap; background: var(--bg); color: var(--fg) }
[data-tweak-header=editorial] h1 { font-family: Georgia; font-weight: 400 } [data-tweak-header=editorial] button { border-radius: 24px }
[data-tweak-header=quiet] button { color: #187666; background: white; border: 1px solid #d3dddb }
[data-tweak-rows=cards] .row { border: 1px solid #e2e7e8; border-radius: 12px; padding-inline: 12px; margin: 7px 0 }
[data-tweak-status=dots] .badge { background: none; color: #596165 } [data-tweak-status=dots] .badge::before { content: "● "; color: var(--fg) }
[data-tweak-status=outline] .badge { background: white; border: 1px solid #dfe4e6; color: #535d64; border-radius: 6px }
</style></head><body><main><div class="top" data-label="Project header"><h1>Projects</h1><button onclick="this.textContent='Clicked'">＋ New project</button></div>
${rows}
<button style="position:fixed;bottom:10px;right:10px" onclick="this.textContent='Saved'">Save template</button>
</main><script>let changes = 0; addEventListener("tweak", () => { document.body.dataset.changes = ++changes; });</script></body></html>`;
