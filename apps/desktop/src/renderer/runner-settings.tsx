import { Opal } from "./ui/opal.tsx";
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import type { RunnerMachine, RunnerProbe } from "@octave/contracts";
import { Icon } from "./controls.tsx";
import { Button } from "./ui/button.tsx";
import { Fold } from "./ui/fold.tsx";
import { Form } from "./ui/form.tsx";
import { SubmitButton } from "./ui/submit-button.tsx";
import { MachineSetupGuide, OptionalPackages, RunnerSetupGuide, type Installing } from "./runner-setup.tsx";
import { RunnerStorageSetting } from "./runner-storage.tsx";
import { Switch } from "./ui/switch.tsx";
import "./runner-settings.css";

const local: RunnerMachine = { id: "local", name: "This Mac", host: "Local", enabled: true };

export function RunnerSettings({ machines, disabled }: { machines: RunnerMachine[]; disabled: boolean }) {
  const details = useId();
  const [active, select] = useState("");
  const [adding, add] = useState(false);
  const [saving, save] = useState(false);
  const [problem, report] = useState("");
  const [checks, update] = useState<Record<string, RunnerProbe | null | "checking">>({});
  const [unconfirmed, setUnconfirmed] = useState<{ id: string; forClaude: boolean | undefined }>();
  const [installing, setInstalling] = useState<Installing>("");
  const pending = useRef("");
  const latest = useRef(new Map<string, number>());
  const [lost, setLost] = useState<Record<string, boolean>>({});
  const onContact = useCallback((id: string, online: boolean) => {
    setLost(previous => previous[id] === !online ? previous : { ...previous, [id]: !online });
  }, []);
  const check = useCallback(async (id: string) => {
    const generation = (latest.current.get(id) ?? 0) + 1;
    latest.current.set(id, generation);
    update(previous => ({ ...previous, [id]: "checking" }));
    const result = await window.octave.checkRunner(id).catch(() => null);
    if (latest.current.get(id) !== generation) return;
    if (result) onContact(id, true);
    if (result && !result.requirements) setUnconfirmed(current => current?.id === id ? undefined : current);
    update(previous => ({ ...previous, [id]: result }));
  }, [onContact]);
  const retry = !disabled && checks[active] === null && machines.some(item => item.id === active && item.enabled);
  useEffect(() => {
    if (!retry) return;
    const timer = setTimeout(() => void check(active), 5000);
    return () => clearTimeout(timer);
  }, [active, check, retry]);
  useEffect(() => {
    const machine = machines.find(item => item.host === pending.current);
    if (!machine) return;
    pending.current = "";
    select(machine.id);
    add(false);
    void check(machine.id);
  }, [machines, check]);

  async function submit(form: HTMLFormElement) {
    const values = new FormData(form);
    const name = String(values.get("name")).trim();
    const host = String(values.get("host")).trim();
    if (!name || !host) return report("Enter a name and SSH host.");
    save(true);
    report("");
    pending.current = host;
    const result = await window.octave.addRunner(name, host).catch(() => undefined);
    save(false);
    if (result?.status !== "accepted") {
      pending.current = "";
      report(result ? "Choose a unique name and SSH host." : "Could not save this runner. Check the SSH host and try again.");
    }
  }

  return <div className="runner-settings">
    <h2>Runners</h2>
    <p>Manage the machines that run your agents. Octave installs and updates the runner automatically over SSH.</p>
    <header>
      <h3>Machines</h3>
      <button className="outline" disabled={disabled || adding} onClick={() => { select(""); add(true); report(""); }}><Icon name="plus" /> Add runner</button>
    </header>
    <div className="machines">
      {[local, ...machines].map(machine => {
        const { id, name, host, enabled } = machine;
        const open = active === id;
        const result = checks[id];
        const connected = machine === local || (!!result && result !== "checking" && !lost[id]);
        const requirements = result && result !== "checking" ? result.requirements : undefined;
        const builds = result && result !== "checking" ? result.builds : undefined;
        const state = !enabled ? "Disabled" : connected ? "Connected" : result === "checking" ? "" :
          result === null ? "Offline" : lost[id] ? "Reconnecting…" : "Not checked";
        return <Fragment key={id}>
          <button className="machine opal-row" aria-expanded={open} aria-controls={details + id} disabled={saving} onClick={() => {
            select(open ? "" : id);
            if (!open && machine !== local && enabled && !disabled) void check(id);
          }}>
            <Opal waiting={enabled && result === "checking"} label={`Checking ${name}`} />
            <i><Icon name="runner" /></i>
            <span><b>{name}</b><small>{host}{connected && enabled && " · Connected"}</small></span>
            <span className="machine-state" data-connected={enabled && connected}>{state}</span>
            <Icon name="disclosure" small />
          </button>
          <Fold id={details + id} open={open}><div className="machine-detail">
            <dl>
              <dt>Connection</dt><dd>{machine === local ? "Local" : "SSH · " + host}</dd>
              {builds?.system && <><dt>System</dt><dd>{builds.system}</dd></>}
              <dt>Runner</dt><dd>{requirements?.forClaude ? "Claude setup required" : requirements ? "Setup required" : connected ? "Up to date" : state}</dd>
            </dl>
            {machine === local ? <p>Check local agents in Agents.</p> : <>
              <div className="machine-actions">
                <span><b>Enabled</b><small>Turn off to prevent new launches. Active runs continue.</small></span>
                <Switch label="Enabled" isOn={enabled} disabled={disabled} onToggle={() => {
                  void window.octave.enableRunner(id, !enabled).then(response => {
                    if (response.status !== "accepted") report("Could not update this runner.");
                    else if (!enabled) void check(id);
                  }).catch(() => report("Could not update this runner."));
                }} />
                <Button className="outline" isWorking={result === "checking"} disabled={disabled || !enabled || !!installing} onClick={() => check(id)}>Check again</Button>
              </div>
              {enabled && result === null && <p>Check the SSH host and connection.</p>}
              {enabled && !disabled && result && result !== "checking" && <>
                {requirements && <MachineSetupGuide id={id} requirements={requirements}
                  installing={installing} setInstalling={setInstalling}
                  unconfirmed={unconfirmed?.id === id && unconfirmed.forClaude === requirements.forClaude}
                  recheck={() => { setUnconfirmed({ id, forClaude: requirements.forClaude }); void check(id); }} />}
                {(!requirements || requirements.forClaude || result.codex) && <RunnerSetupGuide id={id} agent="codex" onContact={onContact} />}
                {(!requirements || (!requirements.forClaude && result.claude)) && <RunnerSetupGuide id={id} agent="claude" onContact={onContact} />}
                {builds && <OptionalPackages id={id} name={name} found={builds} installing={installing} setInstalling={setInstalling} onContact={onContact} />}
                {!requirements?.missing.includes("python3") && <RunnerStorageSetting id={id} name={name} saved={machine.storage} />}
              </>}
            </>}
          </div></Fold>
        </Fragment>;
      })}
    </div>
    <Fold open={adding}><Form onSubmit={event => submit(event.currentTarget)}>
      <b>Add runner</b>
      <label>Display name<input name="name" required disabled={saving} placeholder="London VPS" /></label>
      <label>SSH host<input name="host" required disabled={saving} placeholder="london-dev" pattern="[a-zA-Z0-9_][a-zA-Z0-9_.@\-]*" /></label>
      <p>Use an SSH alias or user@host from this Mac.</p>
      <div className="machine-actions">
        <button type="button" disabled={saving} onClick={() => { add(false); report(""); }}>Cancel</button>
        <SubmitButton type="submit" disabled={saving || disabled}>Connect</SubmitButton>
      </div>
    </Form></Fold>
    <p role="status">{problem}</p>
  </div>;
}
