import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { OctaveBridge } from "../../packages/contracts/src/index.ts";
import { fixtureIds } from "../../packages/core/src/scenarios.ts";
import { createRepository, write } from "../../packages/core/test/support/repository.ts";
import { openOctave } from "./octave.ts";

export const fixture = {
  profileId: "resize-benchmark",
  turns: 125,
  files: 240,
  diffLines: 4000,
  projects: 40,
  designCards: 240,
  largeFile: "generated-report.ts",
};
type Window = { octave: OctaveBridge };

/** Everything the benchmark drags beside, made once and copied for each round, so that every build starts from the same data. */
export async function createFixture(root: string, build: string) {
  const profile = join(root, "fixture", fixture.profileId);
  mkdirSync(join(root, "fixture"));
  const repository = createChangedRepository(join(root, "sample-app"));

  const octave = await openOctave(build, profile, "long-history");
  try {
    await octave.app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, repository);
    await octave.page.evaluate(
      async ({ ids, projects, html }) => {
        const { octave } = globalThis as unknown as Window;
        const accepted = ({ status }: { status: string }) => {
          if (status !== "accepted") throw new Error(`The fixture was not saved: ${status}`);
        };
        const chosen = await octave.review.chooseRepository();
        if (chosen.status !== "found") throw new Error(`The repository was not chosen: ${chosen.status}`);
        accepted(await octave.review.saveRepositories(ids.oes, [chosen.path]));
        for (let index = 1; index <= projects; index += 1) {
          accepted(await octave.createProject({ id: `project-sample-${index}`, name: `Sample project ${index}`, color: "#6d5bd0", agentOverride: null }, `discussion-sample-${index}`));
        }
        await octave.designs.add({ revisionId: "design-sample", discussionId: ids.checkout, title: "Sample dashboard", html, source: { kind: "paste" }, place: { type: "separate" } });
      },
      { ids: fixtureIds, projects: fixture.projects, html: designPage() },
    );
  } finally {
    await octave.close();
  }
  writeLongReplies(join(profile, "data", "octave.db"));
  return profile;
}

/** One file with thousands of changed lines, among many small ones in nested folders. */
function createChangedRepository(root: string) {
  const small = (index: number) => `src/area-${index % 8}/feature-${index % 24}/component-with-a-long-name-${index}.ts`;
  const line = (index: number, word: string) => `export const ${word}${index} = describeValue("${word}", ${index}, { isVisible: true, label: "A label that is long enough to wrap in a narrow pane" });\n`;
  const lines = (word: string) => Array.from({ length: fixture.diffLines }, (_, index) => line(index, index % 3 === 0 ? word : "same")).join("");
  createRepository(root, { [fixture.largeFile]: lines("before"), ...Object.fromEntries(Array.from({ length: fixture.files }, (_, index) => [small(index), line(index, "before")])) });
  write(root, { [fixture.largeFile]: lines("after"), ...Object.fromEntries(Array.from({ length: fixture.files }, (_, index) => [small(index), line(index, "after")])) });
  return root;
}

function designPage() {
  const cards = Array.from({ length: fixture.designCards }, (_, index) => `<article><h2>Card ${index + 1}</h2><p>Some words about this card, which wrap differently at each width of the pane.</p><footer><b>${index * 7}</b><span>items</span></footer></article>`);
  return `<!doctype html><html><head><title>Sample dashboard</title><style>
body{margin:0;padding:24px;font:15px/1.5 system-ui;background:#f4f7ff}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:16px}
article{padding:16px;border-radius:12px;background:#fff;box-shadow:0 4px 16px #2021391a}h2{margin:0;font-size:17px}footer{display:flex;justify-content:space-between}
</style></head><body><h1>Sample dashboard</h1><main>${cards.join("")}</main></body></html>`;
}

/** The scenario has short plain answers. Real ones have lists, code and tables. */
function writeLongReplies(path: string) {
  const db = new DatabaseSync(path);
  const update = db.prepare("UPDATE entries SET text = ? WHERE id = ?");
  for (let turn = 1; turn <= fixture.turns; turn += 1) {
    const paragraph = "This invented answer has **enough words** to wrap over several lines, with some `inline code` between them. ".repeat(3);
    const text = `## Step ${turn}\n\n${paragraph}\n\n- First point of the answer, which is a little longer than one line in a narrow conversation\n- Second point\n- Third point\n\n\`\`\`ts\nconst step = ${turn};\nconsole.log("sample", step);\n\`\`\`\n\n| Name | Value | Note |\n| --- | --- | --- |\n| first | ${turn} | a note about it |\n| second | ${turn * 2} | another note |\n\n${paragraph}`;
    if (update.run(text, `${fixtureIds.checkout}-turn-${turn}-reply`).changes !== 1) throw new Error(`The sample answer ${turn} is missing`);
  }
  db.close();
}
