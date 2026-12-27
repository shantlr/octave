import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ReviewResults } from "@octave/contracts";

export const digestOf = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
type Image = Extract<ReviewResults["review.preview"], { type: "image" }>;

export class TranscriptImages {
  readonly #db: DatabaseSync;
  readonly #folder: string | undefined;

  constructor(db: DatabaseSync, path: string) {
    this.#db = db;
    if (path !== ":memory:") this.#folder = join(dirname(path), "transcript-images");
  }

  read(id: string, message: string, path: string): Image | undefined {
    if (!this.#folder) return;
    const row = this.#db.prepare("SELECT digest, media FROM transcript_images WHERE discussion=? AND message=? AND path=?").get(id, message, path);
    if (!row) return;
    try {
      const bytes = readFileSync(join(this.#folder, String(row["digest"])));
      if (digestOf(bytes) === row["digest"]) return { type: "image", bytes: bytes.length, mediaType: String(row["media"]), data: bytes.toString("base64") };
    } catch { /* Retry from the original if still accessible. */ }
  }

  save(id: string, message: string, path: string, image: Image, replace = false) {
    if (!this.#folder) return;
    const bytes = Buffer.from(image.data, "base64");
    const digest = digestOf(bytes);
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    const target = join(this.#folder, digest);
    if (!existsSync(target) || digestOf(readFileSync(target)) !== digest) {
      const temp = join(this.#folder, randomUUID());
      writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
      renameSync(temp, target);
    }
    this.#db.prepare(`INSERT OR ${replace ? "REPLACE" : "IGNORE"} INTO transcript_images VALUES (?, ?, ?, ?, ?)`).run(id, message, path, digest, image.mediaType);
  }

  paths(id: string) {
    return this.#db.prepare("SELECT path, message FROM transcript_images WHERE discussion=?").all(id) as { path: string; message: string }[];
  }

  generated(id: string) {
    return this.#db.prepare("SELECT path, NULLIF(substr(message, 11), '') AS runId FROM transcript_images WHERE discussion=? AND message LIKE 'generated:%'").all(id) as ReviewResults["review.generated"];
  }

  prune() {
    if (!this.#folder || !existsSync(this.#folder)) return;
    const referenced = this.#db.prepare("SELECT 1 FROM transcript_images WHERE digest=?");
    for (const name of readdirSync(this.#folder)) {
      if (/^[a-f0-9]{64}$/.test(name) && !referenced.get(name)) unlinkSync(join(this.#folder, name));
    }
  }
}
