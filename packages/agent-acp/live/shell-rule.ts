import { isAbsolute, relative } from "node:path";

/** Commands that only read or print. */
const harmless = /^(cd|ls|cat|head|tail|pwd|echo|printf|grep|wc|test|true)(\s|$)/;
const gitCommand = /^git (-[cC] \S+ )*(add|commit|status|diff|log|show|rev-parse|merge-base|branch(?=( (--show-current|--list|--contains|HEAD|main))*$))(\s|$)/;
/** Any other one could make Git run something. */
const setting = /\s-c\s+(?!\s|["']?(user\.name|user\.email|commit\.gpgsign)=)/;

/**
 * What an agent may run in a live test while nobody watches: read, change files of its checkout, and commit. Every part of a chain
 * has to be allowed by itself, and what this cannot read is refused.
 */
export function mayRun(command: string, root: string) {
  // How Claude Code writes a longer commit message. With a quoted marker, nothing in it is run.
  const plain = command.replace(/"\$\(cat <<'(\w+)'\n[\s\S]*?\n\s*\1\n\s*\)"/g, "Q");
  if (/`|\$(?!\?)|\\\n/.test(plain) || (/\bgit\b/.test(plain) && setting.test(plain))) return false;
  for (const [, path] of plain.matchAll(/(?:^|[\s"'=>])([/~][^\s"';&|)]*)/g)) {
    if (path === "/dev/null") continue;
    const inside = relative(root, path!);
    if (!isAbsolute(path!) || inside.startsWith("..")) return false;
  }
  if (/(^|[\s"'/=>])\.\.([/\s"']|$)/.test(plain)) return false;
  const parts = plain
    .replace(/"(\\.|[^"\\])*"|'[^']*'/g, "Q")
    .replace(/\s*(2>&1|2?>>?\s*(\/dev\/null|[\w./-]+|Q))/g, "")
    .split(/&&|\|\||[;|\n()]/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return parts.length > 0 && parts.every((part) => !/[<>&]/.test(part) && (harmless.test(part) || gitCommand.test(part)));
}
