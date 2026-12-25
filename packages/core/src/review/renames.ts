/** More pairs than this take too long to compare, and then only files with the same content are recognized. */
const maxPairs = 10_000;
const leastSimilar = 0.5;
/** The same for the lines in all of those pairs together. */
const maxComparedLines = 50_000_000;
/** In milliseconds, before other work gets its turn. */
const maxTurn = 10;

export interface RenameSide {
  path: string;
  version: string;
}

/** A text as the lines in it and how often each is there. */
interface CountedLines {
  length: number;
  lines: Map<string, number>;
}

/** Without the kind of line ending, so a file that also got another one is still recognized. */
function countLines(text: string): CountedLines {
  const plain = text.replaceAll("\r\n", "\n");
  const lines = new Map<string, number>();
  for (const line of linesOf(plain)) lines.set(line, (lines.get(line) ?? 0) + 1);
  return { length: plain.length, lines };
}

/** The share of the longer text whose lines are in the other one as well, in any place. */
function similarityOf(one: CountedLines, other: CountedLines) {
  const longest = Math.max(one.length, other.length);
  if (longest === 0 || Math.min(one.length, other.length) / longest < leastSimilar) return 0;
  const [few, many] = one.lines.size < other.lines.size ? [one.lines, other.lines] : [other.lines, one.lines];
  let shared = 0;
  for (const [line, count] of few) shared += Math.min(count, many.get(line) ?? 0) * line.length;
  return shared / longest;
}

export const similarity = (one: string, other: string) => similarityOf(countLines(one), countLines(other));

/**
 * Which deleted file each new file was. Git records no renames, and it only sees those of staged files.
 * Each file belongs to one pair at most. Returns the old path by the new one.
 */
export async function findRenames(deleted: readonly RenameSide[], added: readonly RenameSide[], emptyVersion: string, textsOf: (sides: RenameSide[], isDeleted: boolean) => Promise<(string | undefined)[]>) {
  const renames = new Map<string, string>();
  const gone = new Set(deleted.filter(({ version }) => version !== emptyVersion));
  const fresh = new Set(added.filter(({ version }) => version !== emptyVersion));
  const pair = (from: RenameSide, to: RenameSide) => {
    renames.set(to.path, from.path);
    gone.delete(from);
    fresh.delete(to);
  };

  const byVersion = Map.groupBy(gone, ({ version }) => version);
  for (const to of [...fresh]) {
    const same = byVersion.get(to.version)?.filter((from) => gone.has(from)) ?? [];
    // Of several copies, the one with the same file name.
    const from = same.find(({ path }) => nameOf(path) === nameOf(to.path)) ?? same[0];
    if (from) pair(from, to);
  }
  if (gone.size === 0 || fresh.size === 0 || gone.size * fresh.size > maxPairs) return renames;

  // Everything else in the core waits while texts are compared, so it gets its turn again and again.
  let turnStarted = performance.now();
  const takeTurns = async () => {
    if (performance.now() - turnStarted < maxTurn) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    turnStarted = performance.now();
  };
  const count = async (sides: RenameSide[], isDeleted: boolean) => {
    const texts = await textsOf(sides, isDeleted);
    const found: { side: RenameSide; text: CountedLines }[] = [];
    for (const [index, side] of sides.entries()) {
      const text = texts[index];
      if (text !== undefined) found.push({ side, text: countLines(text) });
      await takeTurns();
    }
    return found;
  };
  const [before, after] = [await count([...gone], true), await count([...fresh], false)];
  const linesIn = (sides: typeof before) => sides.reduce((sum, { text }) => sum + text.lines.size, 0);
  if (linesIn(before) * after.length + linesIn(after) * before.length > maxComparedLines) return renames;
  const pairs: { from: RenameSide; to: RenameSide; score: number }[] = [];
  for (const from of before) {
    for (const to of after) {
      const score = similarityOf(from.text, to.text);
      if (score >= leastSimilar) pairs.push({ from: from.side, to: to.side, score });
      await takeTurns();
    }
  }
  for (const { from, to } of pairs.sort((one, other) => other.score - one.score)) {
    if (gone.has(from) && fresh.has(to)) pair(from, to);
  }
  return renames;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** Each with its line break. */
const linesOf = (text: string) => text.split(/(?<=\n)/);
