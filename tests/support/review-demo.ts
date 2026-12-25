/** Makes a small Git repository with every kind of change, to try a review by hand: node tests/support/review-demo.ts <new folder> */
import { existsSync, symlinkSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { createRepository, git, write } from "../../packages/core/test/support/repository.ts";

export const card = `import { Action } from "./Action";

export function ApprovalCard({ request, onReply }: Props) {
  return (
    <article>
      <h2>{request.title}</h2>
      <p>{request.description}</p>

      <Action request={request} onReply={onReply} />
    </article>
  );
}
`;
export const changedCard = `import { Action } from "./Action";
import { ProjectName } from "./ProjectName";
import { isExpired } from "../lib/expiry";

export function ApprovalCard({ request, onReply }: Props) {
  const expired = isExpired(request.expiresAt);

  return (
    <article>
      <ProjectName id={request.projectId} />
      <h2>{request.title}</h2>
      <p>{request.description}</p>

      {expired && <p role="status">This request has expired.</p>}
      <Action request={request} disabled={expired} onReply={onReply} />
    </article>
  );
}
`;
export const cardPath = "src/components/ApprovalCard.tsx";
const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");

/** A real PNG: a ring on a transparent background. */
export function picture(size: number, color: [number, number, number]) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / size;
      if (distance > 0.22 && distance < 0.46) rows.set([...color, 255], y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** Staged, unstaged, untracked, renamed, deleted, binary and large files at the same time, and a link that leads out of it. */
export function createApp(root: string) {
  createRepository(root, { [cardPath]: card, "src/lib/types.ts": "export interface Props {}\n", "src/lib/old-name.ts": numbered(12), "src/legacy.ts": "export const legacy = true;\n", "logo.png": picture(96, [109, 93, 200]), "long.txt": numbered(400), "README.md": "# App\n" });
  write(root, { [cardPath]: changedCard, "src/lib/expiry.ts": "export const isExpired = (at: number) => at < Date.now();\n" });
  git(root, "add", "src/lib");
  git(root, "mv", "src/lib/old-name.ts", "src/lib/new-name.ts");
  unlinkSync(join(root, "src/legacy.ts"));
  write(root, { "logo.png": picture(160, [71, 145, 126]), "long.txt": numbered(400).replace("line 200\n", "line two hundred\n"), "huge.log": "x".repeat(1_100_000) });
  symlinkSync("/etc/hosts", join(root, "hosts"));
  return root;
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder || existsSync(folder)) {
    console.error(folder ? `${folder} exists already. Name a new folder.` : "Name a new folder.");
    process.exit(1);
  }
  console.log(createApp(resolve(folder)));
}
