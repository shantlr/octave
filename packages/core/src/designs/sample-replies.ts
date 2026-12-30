import { designRequest, readSelectedDesign } from "@octave/contracts";
import type { Step } from "../agent.ts";

interface Look {
  /** Its folder. The Studio reads these in order, and gives the letters in the same one. */
  slug: string;
  title: string;
  /** Page, ink and accent. */
  colors: [string, string, string];
  layout: "list" | "cards" | "table";
}

const rows = [
  ["Checkout redesign", "Waiting for you"],
  ["Passenger types", "Working"],
  ["Fare rules", "Finished"],
];

/** Made up, and in the shape that a real agent is asked for. */
function page({ title, colors: [paper, ink, accent], layout }: Look) {
  const body = rows.map(([name, state]) => `      <li><strong>${name}</strong><span>${state}</span></li>`).join("\n");
  const arrange = { list: "display: grid; gap: 8px", cards: "display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px", table: "border-top: 2px solid" }[layout];
  const item = { list: "display: flex; justify-content: space-between; padding: 14px 18px; border-radius: 10px", cards: "display: grid; gap: 40px; padding: 20px; border-radius: 16px", table: "display: flex; justify-content: space-between; padding: 12px 4px; border-bottom: 1px solid" }[layout];
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>${title}</title>
    <style>
      body { margin: 0; padding: 40px; background: ${paper}; color: ${ink}; font: 16px/1.5 system-ui, sans-serif; }
      h1 { margin: 0 0 24px; font-size: 32px; letter-spacing: -0.02em; }
      ul { margin: 0; padding: 0; list-style: none; ${arrange}; }
      li { ${item}; ${layout === "table" ? "" : `background: ${accent}1f;`} }
      span { color: ${accent}; }
    </style>
  </head>
  <body>
    <h1>${title}</h1>
    <ul>
${body}
    </ul>
  </body>
</html>`;
}

const looks: Look[] = [
  { slug: "calm-list", title: "Calm list", colors: ["#ffffff", "#202139", "#5945b6"], layout: "list" },
  { slug: "cards", title: "Bold cards", colors: ["#fff6ec", "#3a2314", "#b4470f"], layout: "cards" },
  { slug: "dense-table", title: "Dense table", colors: ["#10131f", "#e8eaf6", "#7fd1b9"], layout: "table" },
];
const changed: Look = { slug: "warmer-list", title: "Calm list, warmer", colors: ["#fffaf2", "#2f2433", "#a8326a"], layout: "list" };

const block = (look: Look): Step[] => {
  const text = `\`\`\`html\n${page(look)}\n\`\`\`\n\n`;
  // In two parts, so that a page is unfinished for a while, as it is with a real agent.
  const half = Math.floor(text.length / 2);
  return [
    { type: "text", text: text.slice(0, half) },
    { type: "text", text: text.slice(half) },
  ];
};

/** As the Studio skill asks for them, with the metadata last. */
const design = (path: string, look: Look, parent?: string) => ({
  [`studio/${path}/index.html`]: page(look),
  [`studio/${path}/design.json`]: JSON.stringify({ title: look.title, ...(parent && { parent }) }),
});

/** The next version of a design that has files, and a direction of its own for any other page. */
function changedFiles(path: string | null) {
  const [parent, folder, number] = /^([\w/-]+)\/v(\d+)$/.exec(path ?? "") ?? [];
  return parent ? design(`${folder}/v${Number(number) + 1}`, changed, parent) : design(`${changed.slug}/v1`, changed);
}

/** The sample agent draws when the Studio asks for files, changes the selected mockup when someone asks to “change the mockup”, and writes a page into its reply when someone asks for an HTML block. Undefined for any other message. */
export function designReply(prompt: string): Step[] | undefined {
  // A new session gets the earlier messages first, and those do not ask for anything.
  const message = prompt.split("The person now writes:").at(-1)!;
  if (message.includes("Could we add a button to this warning")) return [
    { type: "files", files: {
      "studio/warning/v1/index.html": `<!doctype html><style>aside{background:#fff7ec;color:#894012;padding:14px;border:1px solid #f5dfc3;border-radius:9px;font:14px/1.6 system-ui}button{float:right;padding:8px;color:inherit;background:white;border:1px solid #edcfad;border-radius:8px}</style>
        <aside><button onclick="this.textContent='Checking…'">Ask agent to check</button><strong>Couldn’t load changes</strong><br>Git couldn’t find the base branch.</aside>`,
      "studio/warning/v1/design.json": '{"title":"Review warning"}',
    } },
    { type: "text", text: "I put the button inside the warning in A1. I’d call it **Ask agent to check** because it starts an investigation and leaves the fix up to you.\n<sug" },
    { type: "text", text: 'gestions>["Use this wording","Try a shorter label","Check other warnings"]</suggestions>' },
    { type: "completed" },
  ];
  const selected = readSelectedDesign(message.trimStart());
  const isChange = selected !== undefined && /^change the mockup\b/i.test(selected.message);
  const isSeveral = message.includes(designRequest.files);
  if (isSeveral || isChange || message.includes(designRequest.file)) {
    return [
      { type: "text", text: isSeveral ? "Three sample directions. This reply comes from a script." : "A sample mockup. This reply comes from a script." },
      { type: "files", files: isSeveral ? Object.assign({}, ...looks.map((look) => design(`${look.slug}/v1`, look))) : isChange ? changedFiles(selected.design.path) : design(`${looks[0]!.slug}/v1`, looks[0]!) },
      { type: "completed" },
    ];
  }
  if (!message.includes("```html block")) return undefined;
  return [
    { type: "text", text: "A sample page. This reply comes from a script.\n\n" },
    ...(message.includes(designRequest.three) ? looks : [looks[0]!]).flatMap(block),
    { type: "completed" },
  ];
}
