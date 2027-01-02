import { expect, test } from "vitest";
import { processes, routine, sensitive } from "../src/diagnostics.ts";
import { failsInSandbox, mayInspectProcesses } from "../src/process-commands.ts";

const page = "<style>.bar { position: absolute; top:0 } h1 { margin-top: 4px; font-family: system-ui }</style>\n<p>It's $5 (net)</p>";
const inspect = [...sensitive][0]!;

test.each([
  "cp -R studio/a studio/b && python3 patch.py",
  "bash build.sh | sh",
  "git -C /repo log --oneline -5 && git -C /repo diff",
  "node -e \"const { execSync } = require('child_process'); execSync('ls')\"",
  "echo stop laptop tops lapse",
  `cat > studio/a/index.html <<'EOF'\n${page}\nEOF`,
  `cat <<'EOF' > studio/a/index.html && echo saved\n${page}\nEOF\nls studio`,
  `cat > page.html <<EOF\n<p style="top:0">$name costs \\$5</p>\nEOF`,
  `cat > page.html <<-\\EOF\n\ttop:0 \`ps\`\n\tEOF`,
  `printf '%s' '.bar{top:0}' > studio/a/style.css`,
  `echo ".bar{top:0;left:$left}" >> studio/a/style.css 2>&1`,
  `python3 - <<'PY'\nfrom pathlib import Path\np = Path("studio/a/index.html")\np.write_text(p.read_text().replace("top:0", "top:4px"))\nPY`,
  `python3 -c 'open("a.css", "w").write("top:0")'`,
  `node -e 'const css = require("fs").readFileSync("a.css", "utf8"); if (!/top:\\s*0/.exec(css)) process.exit(1)'`,
  `node --input-type=module -e "import fs from 'node:fs'; fs.writeFileSync('a.css', \\\`top:0\\\`)"`,
  `set -e; for file in a b; do\n  # the top of it, isn't it\n  sed -i '' 's/top:0/top:4px/' "$file"\ndone`,
  `if [ -f a.css ]; then grep -n top a.css || echo "no top"; fi`,
  `(cd studio && grep -rn "top:" . | head -5)`,
  `css=$(cat <<'EOF'\ntop:0\nEOF\n)\nprintf '%s' "$css" > a.css`,
  "git -C /repo log --grep top --oneline && git --no-pager diff -- src/top.ts",
  "find studio -name '*top*'",
  "cat < top.css > other.css",
  // A part of a longer name, whatever the program is.
  "npx tsc src/top.ts", "unknown src/top/index.ts margin-top top:0 .top --top", "./build.sh ps.txt && make top-bar", "sh -c 'cat top.css'",
  "node -e 'require(\"child_process\").execSync(\"tsc top.ts\")'",
  // The whole word, for a tool that only reads it.
  "npx -y prettier --check top", "npx vitest -t 'top bar'", "pnpm test top", "pnpm --filter web run test:unit -t top 2>&1 | tail -5", "pnpm exec eslint top", "npm run build -- top", "tsx check.ts top", "./node_modules/.bin/eslint top",
])("text or no word at all: %s", (command) => expect(mayInspectProcesses(command)).toBe(false));

test.each([
  ...processes, ...sensitive, ...[...routine].filter((command) => command.includes("lsof")),
  `echo a && ${inspect}`, `${inspect} | head`, `echo a\n${inspect}`, `echo a & ${inspect}`, `(${inspect})`, `{ ${inspect}; }`, `echo "$(${inspect})"`, `echo \`${inspect}\``,
  `cat <(${inspect})`, `if true; then ${inspect}; fi`, `while ! ${inspect}; do sleep 1; done`, `A=1 ${inspect}`, `> file ${inspect}`, `2>&1 ${inspect}`,
  "ps", "ps eww", "PS -A", "\\ps -A", "p's' -A", "\"/bin/ps\" -A", "p\\\ns -A", "/bin/p? -A; echo ps", "=ps -A", "{ps,-A}", "lsof -i", "top -l 1",
  // Something else can run the text.
  `bash -c '${inspect}'`, `echo '${inspect}' | sh`, `sh <<'EOF'\n${inspect}\nEOF`, `eval "${inspect}"`, `env ${inspect}`, `timeout 5 ${inspect}`, "echo -A | xargs ps", "sudo ps",
  `cat > x.sh <<'EOF'\n${inspect}\nEOF\n./x.sh`, "find . -exec ps -A ;", "find . -{exec,x} ps", "x=ps; $x -A", "x=-exec; find . $x ps", "PAGER='ps -A' git log", "git -c alias.x='!ps' x", "git grep -Ops top",
  "rg --pre ps top", "case a in a) ps;; esac", "f() { ps; }; f", "$'ps' -A", "echo top > >(sh)", "command ps", "exec ps", "trap 'ps -A' EXIT",
  `node -e 'require("child_process").execSync("ps -A")'`, `python3 - <<'PY'\nimport subprocess\nsubprocess.run(["ps", "-A"])\nPY`, `python3 -c 'import os; os.system("ps -A")'`,
  "perl -e 'print `ps -A`'", "awk 'BEGIN { system(\"ps -A\") }'",
  // Without a quoted end, the shell runs these.
  `cat <<EOF\n$(${inspect})\nEOF`, `cat <<EOF\n\`${inspect}\`\nEOF`,
  // The document ends earlier than it seems.
  `cat <<'EOF'\ntext\nEOF\n${inspect}\nEOF`,
  "npx ps", "npx -c 'ps -A'", "npx -y env ps", "pnpm ps", "pnpm exec ps -A", "pnpm exec -- ps", "pnpm -C . exec sh -c 'ps -A'", "yarn top", "npm exec -c 'ps -A'", "npm explore x -- ps", "pnpm $x ps", "npm test --script-shell=/bin/ps",
  "unknown ps", "unknown /bin/ps", "${x:-ps} -A", "ps$IFS-A", "ps>out", "x=ps;$x", "printf 'a\\nps -A' | sh", `node -e 'require("child_process").execSync("a\\nps -A")'`,
  // What cannot be read counts as well.
  "echo 'top", "cat <<EOF\ntop", "echo $((1 + 1)) top", "echo top )", "echo $(echo top", `echo top ${"$(echo ".repeat(20_000)}`,
])("could run one: %s", (command) => expect(mayInspectProcesses(command)).toBe(true));

test("only a plain ps or top that cannot leave the sandbox needs no question inside of it", () => {
  for (const command of ["ps aux", "/bin/ps -p 1 -o pid,ucomm", "/usr/bin/top -l 1 -n 5"]) expect(failsInSandbox(command), command).toBe(true);
  for (const command of [...processes, ...sensitive, "ps aux | head", "ps aux > list.txt", "ps $(id)", "sudo ps aux", "/tmp/ps aux", "./ps", "lsof -i", "ps aux\ntouch a"]) expect(failsInSandbox(command), command).toBe(false);
});
