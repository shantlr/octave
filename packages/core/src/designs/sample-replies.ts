import type { Step } from "../agent.ts";

interface Look {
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
  { title: "Calm list", colors: ["#ffffff", "#202139", "#5945b6"], layout: "list" },
  { title: "Bold cards", colors: ["#fff6ec", "#3a2314", "#b4470f"], layout: "cards" },
  { title: "Dense table", colors: ["#10131f", "#e8eaf6", "#7fd1b9"], layout: "table" },
];
const changed: Look = { title: "Calm list, warmer", colors: ["#fffaf2", "#2f2433", "#a8326a"], layout: "list" };

const block = (look: Look): Step[] => {
  const text = `\`\`\`html\n${page(look)}\n\`\`\`\n\n`;
  // In two parts, so that a page is unfinished for a while, as it is with a real agent.
  const half = Math.floor(text.length / 2);
  return [
    { type: "text", text: text.slice(0, half) },
    { type: "text", text: text.slice(half) },
  ];
};

/** The sample agent draws when a message asks for HTML. Undefined for any other message. */
export function designReply(prompt: string): Step[] | undefined {
  // A new session gets the earlier messages first, and those do not ask for anything.
  const message = prompt.split("The person now writes:").at(-1)!;
  if (!message.includes("```html block")) return undefined;
  const isSeveral = message.includes("three complete HTML documents");
  const isChange = /^\s*Change the mockup/.test(message);
  return [
    { type: "text", text: isSeveral ? "Three sample directions. This reply comes from a script.\n\n" : "A sample mockup. This reply comes from a script.\n\n" },
    ...(isSeveral ? looks : [isChange ? changed : looks[0]!]).flatMap(block),
    { type: "completed" },
  ];
}
