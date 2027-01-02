import { Opal } from "./ui/opal.tsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { Checkbox, Icon } from "./controls.tsx";
import { Button } from "./ui/button.tsx";
import { reveal } from "./ui/fold.tsx";
import { SubmitButton } from "./ui/submit-button.tsx";
import "@xterm/xterm/css/xterm.css";
import { findLinks, type FoundLink } from "./terminal/links.ts";
import type { BuildGroup, RunnerAgent, RunnerBuilds, RunnerPackage, RunnerProbe, RunnerRequirements, SetupReply, SetupRequest } from "@octave/contracts";

type View = SetupReply["state"] | "checking" | "installing" | "verifying" | "starting" | "retrying";
const notes: Record<View, string> = {
  checking: "Checking installation and account…",
  installing: "Installing on the runner…",
  starting: "Checking for an existing sign-in…",
  verifying: "Checking sign-in…",
  retrying: "The account check timed out. Trying again…",
  "signed-in": "Signed in · Subscription not verified",
  verified: "Signed in · Subscription verified",
  "signed-out": "Installed · Sign-in required",
  "other-account": "Use a subscription account. API billing is disabled.",
  "needs-npm": "Install Node.js with npm on the runner, then check again.",
  "install-failed": "Installation failed. Check network access and available disk space.",
  "storage-missing": "The storage folder of this runner is not available. Check that its disk is mounted.",
  "check-failed": "Account check failed. Check the CLI and try again.",
  missing: "Installation not confirmed. Check again to retry.",
  timeout: "The account check timed out. Check again to retry.",
  terminal: "Waiting for you",
  closed: "Sign-in ended. Check again to continue.",
  offline: "Connection lost. Reconnecting…",
};

type Target = Pick<SetupRequest, "id" | "agent" | "session">;

async function send(target: Target, action: SetupRequest["action"], input?: string): Promise<SetupReply> {
  try {
    return await window.octave.setupRunner({ ...target, action, ...(input !== undefined && { input }) });
  } catch {
    return { state: "offline" };
  }
}

// Read the rendered logical lines so colour escapes, SSH chunk boundaries and
// soft wraps don't split the address. Ignore local callback and help links.
function approvalLink(terminal: Terminal, agent: RunnerAgent) {
  const origin = agent === "codex" ? "https://auth.openai.com" : "https://claude.ai";
  const buffer = terminal.buffer.active;
  for (let row = buffer.length; row > 0; row--) {
    if (buffer.getLine(row - 1)?.isWrapped) continue;
    for (const link of findLinks(terminal, row).reverse()) {
      if (!link.text.startsWith(origin + "/oauth/authorize?") || !new URL(link.text).search) continue;
      // The next SSH read can still extend a URL at the cursor.
      if (link.end.y === buffer.baseY + buffer.cursorY + 1 && link.end.x >= buffer.cursorX) return;
      return link;
    }
  }
}

// A setup PTY has no transcript, persistence, command history or clipboard integration.
function LoginTerminal({ target, finished }: { target: Target; finished: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [approval, setApproval] = useState<{ open: () => void }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (approval) return reveal(box.current!.closest("section")!);
  }, [approval]);
  useEffect(() => {
    const terminal = new Terminal({ cols: 80, rows: 10, fontSize: 12, scrollback: 100,
      linkHandler: { activate: (_event, address) => { if (link?.text === address) open(); } },
      theme: { background: "#202139", foreground: "#ffffff" } });
    terminal.open(box.current!);
    terminal.focus();
    const stopRevealing = reveal(box.current!.closest("section")!);
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    let link: FoundLink | undefined;
    let opening = false;
    function open() {
      if (closed || opening || !link) return;
      opening = true;
      setFailed(false);
      const current = link.text;
      void window.octave.openLink(current).catch(() => null).then(result => {
        opening = false;
        if (!closed && link?.text === current) setFailed(result?.status !== "opened");
      });
    }
    // Keep the address inside this PTY's lifetime. Never put it in a title,
    // link attribute or workspace state, or follow terminal escape hyperlinks.
    const provider = terminal.registerLinkProvider({
      provideLinks(row, give) {
        const found = link;
        if (!found || row < found.start.y || row > found.end.y) return give(undefined);
        give([{ text: found.text, range: { start: found.start, end: found.end },
          activate(event) {
            if (event.button === 0 && !terminal.hasSelection() && link?.text === found.text) open();
          } }]);
      },
    });
    function refresh() {
      if (closed || target.agent === "system") return;
      const next = approvalLink(terminal, target.agent);
      if (link?.text !== next?.text) {
        setFailed(false);
        setApproval(next && { open });
      }
      link = next;
    }
    const input = terminal.onData(data => {
      if (!closed) void send(target, "input", data);
    });
    async function read() {
      const result = await send(target, "read");
      if (closed) return;
      if (result.state !== "terminal") return finished();
      if (result.output) terminal.write(result.output, refresh);
      timer = setTimeout(read, 150);
    }
    void read();
    return () => {
      closed = true;
      stopRevealing();
      link = undefined;
      provider.dispose();
      clearTimeout(timer);
      input.dispose();
      terminal.dispose();
    };
  }, [target, finished]);
  return <>
    {approval && <button className="primary" type="button" onClick={approval.open}>Open in browser</button>}
    {failed && <p role="alert">Couldn’t open the browser. Try again or copy the link from the terminal.</p>}
    <details open><summary>Setup terminal</summary><div className="login-terminal" ref={box} /></details>
  </>;
}

/** One machine installs one thing at a time. */
export type Installing = "" | "machine" | "builds";
type SetInstalling = (installing: Installing) => void;

/** Installs approved packages on the machine, in a terminal that ends with this component. `onEnd` runs after each attempt, whatever came of it. */
function useInstallation(id: string, kind: Installing, setInstalling: SetInstalling, onEnd: () => void) {
  const [starting, setStarting] = useState(false);
  const [terminal, attach] = useState<{ target: Target; finished: () => void }>();
  const pending = useRef<Target | undefined>(undefined);
  const close = useCallback(() => {
    if (pending.current) void send(pending.current, "close");
    pending.current = undefined;
  }, []);
  useEffect(() => close, [close]);
  const isInstalling = starting || !!terminal;
  useEffect(() => {
    if (!isInstalling) return;
    setInstalling(kind);
    return () => setInstalling("");
  }, [isInstalling, kind, setInstalling]);

  async function install(packages: RunnerPackage[]) {
    if (pending.current) return;
    const target: Target = { id, agent: "system", session: crypto.randomUUID() };
    pending.current = target;
    setStarting(true);
    const result = await window.octave.setupRunner({ ...target, action: "install", packages }).catch(() => null);
    if (pending.current !== target) return;
    const finished = () => {
      close();
      attach(undefined);
      onEnd();
    };
    setStarting(false);
    if (result?.state !== "terminal") return finished();
    attach({ target, finished });
  }

  return { starting, terminal, isInstalling, install };
}

const listed = (names: string[]) => new Intl.ListFormat("en").format(names);

export function MachineSetupGuide({ id, requirements, unconfirmed, installing, setInstalling, recheck }: {
  id: string; requirements: RunnerRequirements; unconfirmed: boolean; installing: Installing; setInstalling: SetInstalling; recheck: () => void;
}) {
  const { missing, installer } = requirements;
  const names = listed(missing.map(pkg => pkg === "python3" ? "Python 3" : pkg === "git" ? "Git" : pkg));
  const title = requirements.forClaude ? "Claude Code sandbox" : "Machine setup";
  const { starting, terminal, install } = useInstallation(id, "machine", setInstalling, recheck);

  return <section className="runner-agent" aria-label={title}>
    <div className="setup-line">
      <div><b>{title}</b><small role="status">{terminal ? "Installing " + names + "… Check the terminal for prompts." :
        starting ? "Rechecking installed packages…" : "Missing " + names}</small></div>
      {terminal ? <button className="outline" type="button" onClick={terminal.finished}>Cancel</button> :
        installer === "apt" && <Button className="outline" type="button" isWorking={starting} disabled={installing === "builds"} onClick={() => install(missing)}>Install {requirements.forClaude ? "packages" : names}</Button>}
    </div>
    <div className="setup-guide">
      {installer === "apt" ? <>
        <b><span className="setup-step">1 / 3</span> Install required software</b>
        {unconfirmed && !terminal && <p role="alert">Installation incomplete. Check administrator access, disk space and network access before retrying.</p>}
        <p>Octave will update the package list and install missing packages with apt on this machine. Enter your administrator password only if prompted in the terminal.</p>
        {terminal && <LoginTerminal {...terminal} />}
      </> : <p>{installer === "no-sudo" ? "This account needs sudo." : "Automatic installation requires apt."} Ask an administrator to install {names}, then choose Check again.</p>}
    </div>
  </section>;
}

const buildGroups: { group: BuildGroup; name: string; purpose: string }[] = [
  { group: "native", name: "Native builds", purpose: "Compile modules such as node-pty." },
  { group: "electron", name: "Headless Electron", purpose: "Run desktop tests and capture screenshots on a virtual display." },
];

/** What only some projects need. Nothing here keeps the runner from working, and no other place offers it. */
export function OptionalPackages({ id, name, found, installing, setInstalling, onContact }: {
  id: string; name: string; found: RunnerBuilds; installing: Installing; setInstalling: SetInstalling; onContact: (id: string, online: boolean) => void;
}) {
  // Its own check, so the accounts of the agents are not checked again after each installation.
  const [{ missing, installer }, setBuilds] = useState(found);
  const [chosen, choose] = useState<BuildGroup[]>([]);
  const [view, show] = useState<"choice" | "review" | "checking">("choice");
  const [attempted, setAttempted] = useState<RunnerPackage[]>([]);
  const section = useRef<HTMLElement>(null);
  const wanted = chosen.flatMap(group => missing[group]);
  const { starting, terminal, isInstalling, install } = useInstallation(id, "builds", setInstalling, () => show("checking"));
  const isBlocked = installing === "machine";

  useEffect(() => {
    if (view !== "checking") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      const result: RunnerProbe | null = await window.octave.checkRunner(id).catch(() => null);
      if (stopped) return;
      onContact(id, !!result);
      if (!result?.builds) {
        timer = setTimeout(() => void check(), 5000);
        return;
      }
      const { builds } = result;
      setBuilds(builds);
      choose(current => current.filter(group => builds.missing[group].length));
      show("choice");
    }
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [view, id, onContact]);

  // The button that had the focus is gone after each step.
  const last = useRef(view);
  useEffect(() => {
    if (last.current !== view && view !== "checking" && (document.activeElement === document.body || !document.activeElement)) section.current?.focus({ preventScroll: true });
    last.current = view;
  }, [view]);

  const left = attempted.filter(pkg => Object.values(missing).some(packages => packages.includes(pkg)));
  const isReady = buildGroups.every(({ group }) => !missing[group].length);
  return <section className="runner-agent optional-packages" aria-label="Optional packages" ref={section} tabIndex={-1}>
    {view === "checking" ? <>
      <b>Optional packages</b>
      <p role="status">Checking installed packages…</p>
    </> : view === "review" ? <>
      <b>{isInstalling ? `Installing on ${name}` : `Install on ${name}?`}</b>
      <aside aria-label="Packages"><code>{wanted.join(" ")}</code></aside>
      {terminal ? <>
        <p role="status">Enter your administrator password only if the terminal asks for it. Keep this panel open.</p>
        <LoginTerminal {...terminal} />
      </> : <p>Octave will update the package list and install these packages for the whole machine. Administrator access may be required.</p>}
      <footer>
        <button className="outline" type="button" disabled={starting} onClick={terminal ? terminal.finished : () => show("choice")}>Cancel</button>
        {!terminal && <SubmitButton type="button" within={section} isWorking={starting} disabled={isBlocked} onClick={() => {
          setAttempted(wanted);
          return install(wanted);
        }}>Install packages</SubmitButton>}
      </footer>
    </> : <>
      <b>Optional packages</b>
      <p>Choose what to install on this machine. You can return to runner setup later.</p>
      {left.length > 0 && <p className="low-space" role="alert">Installation incomplete. Still missing: {listed(left)}. Check administrator access, disk space and network access before retrying.</p>}
      <div className="build-groups">
        {buildGroups.map(({ group, name, purpose }) => {
          const packages = missing[group];
          const isInstalled = !packages.length;
          return <label key={group} data-installed={isInstalled}>
            {isInstalled ? <Icon name="check" /> : <Checkbox checked={chosen.includes(group)} disabled={installer !== "apt"}
              onChange={event => { const { checked } = event.target; choose(current => checked ? [...current, group] : current.filter(each => each !== group)); }} />}
            <span><b>{name}</b><small>{purpose}</small><small className="build-state">{isInstalled ? "Installed" : "Missing · " + packages.join(" ")}</small></span>
          </label>;
        })}
      </div>
      {isReady ? <footer><small className="build-state" data-ready>Ready</small></footer> : installer === "apt" ?
        <footer><SubmitButton type="button" within={section} disabled={!wanted.length || isBlocked} onClick={() => show("review")}>Review packages</SubmitButton></footer> :
        <p>{installer === "no-sudo" ? "This account needs sudo to install packages." : "Automatic installation requires apt."} Ask an administrator to install what is missing, then choose Check again. Everything else on this runner works without it.</p>}
    </>}
  </section>;
}

export function RunnerSetupGuide({ id, agent, onContact }: {
  id: string; agent: RunnerAgent; onContact: (id: string, online: boolean) => void;
}) {
  const name = agent === "codex" ? "Codex" : "Claude Code";
  const [view, show] = useState<View>("checking");
  const [request, start] = useState(() => ({ action: "check" as "check" | "login" | "verify", session: crypto.randomUUID() }));
  const [terminal, attach] = useState<{ target: Target; finished: () => void }>();
  useEffect(() => {
    const target = { id, agent, session: request.session };
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    let installations = 0;
    const checking = request.action === "verify" ? "verifying" : "checking";
    async function advance(action: "check" | "install" | "login") {
      show(action === "install" ? "installing" : action === "login" ? "starting" : checking);
      const { state } = await send(target, action);
      if (stopped) return;
      onContact(id, state !== "offline");
      if (state === "missing" && installations < 2) {
        installations++;
        await advance("install");
      } else if (state === "offline") {
        show("offline");
        timer = setTimeout(() => void advance("check"), 5000);
      } else if (state === "timeout" && attempts < 2) {
        show("retrying");
        timer = setTimeout(() => void advance("check"), attempts++ === 0 ? 0 : 5000);
      } else {
        if (state === "terminal") attach({ target, finished: () => start({ action: "verify", session: crypto.randomUUID() }) });
        show(state);
      }
    }
    void advance(request.action === "login" ? "login" : "check");
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (request.action === "login") void send(target, "close");
    };
  }, [id, agent, request, onContact]);

  const busy = ["checking", "installing", "verifying", "starting", "retrying", "offline"].includes(view);
  const checking = view === "checking" || view === "starting" || view === "verifying";
  const waiting = view === "terminal";
  const signIn = view === "signed-out";
  const step = waiting || signIn ? 2 : ["verifying", "signed-in", "timeout", "retrying", "other-account"].includes(view) ||
    (request.action === "verify" && view === "offline") ? 3 : 1;
  return <section className="runner-agent" aria-label={name + " setup"}>
    <div className="setup-line opal-row">
      <Opal waiting={checking} label={`${name} · ${notes[view]}`} />
      <div><b>{name}</b><small role={checking ? undefined : "status"}>{!checking && notes[view]}</small></div>
      {(busy || signIn) && <span className="setup-step">{step} / 3</span>}
      {!busy && <button className="outline" type="button" onClick={() => start({
        action: waiting ? "verify" : signIn ? "login" : "check", session: crypto.randomUUID(),
      })}>{waiting ? "Cancel" : signIn ? request.action === "verify" ? "Sign in again" : "Sign in" : "Check again"}</button>}
    </div>
    {waiting && terminal && <div className="setup-guide">
      <b><span className="setup-step">{step} / 3</span> Approve {name} in your browser</b>
      <p>Choose your subscription account in the browser. {agent === "claude" && "If Claude Code asks for a code, paste it only in this terminal. "}Keep this panel open.</p>
      <LoginTerminal {...terminal} />
    </div>}
  </section>;
}
