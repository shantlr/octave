const ps = "/bin/ps -A -o pid,pcpu,rss,ucomm";
const top = "/usr/bin/top -l 2 -o cpu -n 10 -stats pid,command,cpu,mem";
export const listeners = "/usr/sbin/lsof -nP -iTCP -sTCP:LISTEN -Fpcn";
export const diagnostics = `For routine inspection run individual terminal commands such as ${ps}, ${top}, ${listeners}, /bin/df -h, /usr/bin/uptime, /usr/bin/pmset -g batt and /usr/bin/uname -msr. Use absolute system paths. A sandbox always stops ps and top. Where your shell tool has require_escalated, request it for them from the start. Where it has dangerouslyDisableSandbox instead, the forms above run without it, and any other form of them needs it. For full arguments request permission for /bin/ps -A -o pid,args separately. For project inspection use /bin/ls, /bin/cat, /usr/bin/stat or /usr/bin/grep -F -e word with a single absolute path in single quotes. Check shell versions with /bin/bash --version or /bin/zsh --version. Never include full arguments without explicit permission. Omit environment variables and credentials. If measurements are unavailable, label possible causes as hypotheses.`;

export const routine = new Set([listeners, "/bin/df -h", "/usr/bin/uptime", "/usr/bin/pmset -g batt", "/usr/bin/uname -msr", "/bin/bash --version", "/bin/zsh --version"]);
export const processes = new Set([ps, top, "/bin/ps -p 1 -o pid,pcpu,rss,ucomm", "/usr/bin/top -l 1 -pid 1 -stats pid,command,cpu,mem"]);

export const sensitive = new Set(["/bin/ps -A -o pid,args", "/bin/ps -p 1 -o args"]);
