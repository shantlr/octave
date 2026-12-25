import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { downloadPrices, priceFileUrl } from "../packages/core/src/pricing/litellm.ts";
import { parseLiteLlm } from "../packages/core/src/pricing/rates.ts";

/** Renews the prices that come with Octave. Run it with `node tools/update-rates.ts`, and look at the difference before a commit. */
const folder = join(import.meta.dirname, "..", "packages", "core", "src", "pricing");
const notice = readFileSync(join(folder, "LITELLM-LICENSE"), "utf8");
const snapshot = parseLiteLlm(await downloadPrices(), { observedAt: new Date().toISOString(), source: priceFileUrl, notice });
// One model per line, so a changed price is a readable difference.
const models = Object.entries(snapshot.models).map(([id, rates]) => `    ${JSON.stringify(id)}: ${JSON.stringify(rates)}`);
const { models: _, ...head } = snapshot;
writeFileSync(join(folder, "bundled.json"), `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "models": {\n${models.join(",\n")}\n  }\n}\n`);
console.log(`${models.length} models, read at ${snapshot.observedAt}`);
