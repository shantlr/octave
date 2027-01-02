import { useCallback, useEffect, useRef, useState } from "react";
import { isRunnerFolder, lowRunnerSpace, type OldProgram, type RunnerDisk, type RunnerStorage, type RunnerStorageAnswer } from "@octave/contracts";
import { Button } from "./ui/button.tsx";
import { reveal } from "./ui/fold.tsx";
import { Form } from "./ui/form.tsx";
import { SubmitButton } from "./ui/submit-button.tsx";

const other = "other";
const revealInput = (input: HTMLInputElement | null) => input ? reveal(input) : undefined;
const nameOf = (mount: string | null) => mount ?? "System disk";

/** Rounded down, so a warning never names the space at which it would not be there. */
function space(bytes: number) {
  const unit = bytes >= 1024 ** 4 ? 4 : bytes >= 1024 ** 3 ? 3 : 2;
  const amount = bytes / 1024 ** unit;
  const digits = amount < 10 ? 10 : 1;
  return (Math.floor(amount * digits) / digits).toLocaleString() + " " + ["", "", "MB", "GB", "TB"][unit];
}

function problemOf({ reason, detail }: Extract<RunnerStorageAnswer, { status: "rejected" }>, folder: string, runner: string) {
  switch (reason) {
    case "invalid": return "Enter a full path, such as /mnt/work/octave.";
    case "not-mounted": return `${detail} is not mounted on ${runner}. Mount the disk, then try again.`;
    case "not-writable": return `${detail} cannot write to ${folder}. Create the folder on ${runner} and make ${detail} its owner, then try again.`;
    case "not-folder": return `${folder} is not a folder on ${runner}.`;
    case "read-only": return `The disk of ${folder} is read-only. Choose another one.`;
    case "full": return `The disk of ${folder} is full. Free some space or choose another one.`;
    case "unsupported": return `Octave cannot run programs, use links or keep its records in ${folder}. Choose another disk.`;
    case "offline": return `Could not reach ${runner}. Nothing was changed.`;
  }
}

function lowSpace({ mount, free, disks }: RunnerStorage) {
  if (free === null || free >= lowRunnerSpace) return undefined;
  const better = disks.find(disk => disk.mount !== mount && disk.free > free);
  const left = `Only ${space(free)} left on this disk.`;
  return better ? `${left} ${better.mount ?? "The system disk"} has ${space(better.free)} free.` : left;
}

function programName(name: string) {
  if (name === "cli-claude") return "Claude Code";
  if (name === "cli-codex") return "Codex";
  if (name.startsWith("node-")) return "Node " + name.slice("node-".length);
  return name.startsWith("runner-") ? "Agent runner" : name === "adapters-cache" ? "Downloaded packages" : "Agent adapters";
}

function whyKept({ reason, detail }: OldProgram) {
  switch (reason) {
    case "agent": return "An agent still works with it.";
    case "process": return `${detail} still uses it.`;
    case "hidden": return `Octave may not see which programs ${detail} uses. It has to end first.`;
    case "copy": return `Could not be copied to the current folder: ${detail}`;
    case "delete": return `Could not be deleted: ${detail}`;
    case "next-start": return "Replaced when the next agent starts.";
    case "soon": return "No agent uses it any more. Octave removes it shortly.";
  }
}

/** What Octave installed there before, and why it is not gone. */
function OldPrograms({ programs }: { programs: OldProgram[] }) {
  if (!programs.length) return null;
  return <section className="old-programs" aria-label="Old programs">
    <p><b>Old programs</b><span>{space(programs.reduce((sum, { size }) => sum + size, 0))}</span></p>
    <ul>{programs.map((program) => <li key={program.folder + "/" + program.name}>
      <p><b>{programName(program.name)}</b><span>{space(program.size)}</span></p>
      <small>{whyKept(program)}</small>
      <small className="old-program-place">{program.folder}</small>
    </li>)}</ul>
  </section>;
}

/** Where new sessions of a runner keep their data, and all of them their programs. `saved` changes when another window has chosen a folder. */
export function RunnerStorageSetting({ id, name, saved }: { id: string; name: string; saved: string | undefined }) {
  const [storage, show] = useState<RunnerStorage | null>();
  const [choice, choose] = useState<string>();
  const [path, setPath] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const latest = useRef(0);

  const read = useCallback(async () => {
    const request = ++latest.current;
    const result = await window.octave.runnerStorage(id).catch(() => null);
    if (request !== latest.current) return undefined;
    show(previous => result ?? previous ?? null);
    return result;
  }, [id]);
  useEffect(() => {
    void read();
    return () => void latest.current++;
  }, [read, saved]);

  function open({ folder, disks }: RunnerStorage) {
    const current = disks.find(disk => disk.folder === folder);
    // Whoever leaves the system disk most likely wants the roomiest one.
    choose(!current ? other : current.mount ? folder : disks[0]!.folder);
    setPath(current ? "" : folder);
    setStatus("");
    void read();
  }

  async function save() {
    const folder = choice === other ? path.trim() : choice!;
    if (!isRunnerFolder(folder)) return setStatus(problemOf({ status: "rejected", reason: "invalid" }, folder, name));
    setSaving(true);
    setStatus("Checking that Octave can write there…");
    const answer = await window.octave.saveRunnerStorage(id, folder).catch(() => ({ status: "rejected", reason: "offline" }) as const);
    setSaving(false);
    if (answer.status === "rejected") return setStatus(problemOf(answer, folder, name));
    // Newer than whatever is still being read.
    latest.current++;
    show(answer.storage);
    choose(undefined);
    const { folder: used, mount } = answer.storage;
    setStatus(`New sessions and agent programs on ${name} use ${used}${choice === other && mount === null ? ", on the system disk" : ""}.`);
  }

  if (!storage) {
    return <section className="runner-storage" aria-label="Storage">
      <div className="setup-line">
        <div><b>Storage</b><small role="status">{storage === null ? "Could not read the disks of this runner." : "Reading disks…"}</small></div>
        {storage === null && <Button type="button" className="outline" onClick={() => { show(undefined); return read(); }}>Try again</Button>}
      </div>
    </section>;
  }
  const { folder, free, disks } = storage;
  const isOpen = choice !== undefined;
  const warning = free === null ? `${folder} is not available. Check that its disk is mounted. Agents cannot start until then.` : lowSpace(storage);
  return <section className="runner-storage" aria-label="Storage">
    <div className="setup-line">
      <div><b>Storage</b><small>{folder} · {free === null ? "Not available" : space(free) + " free"}</small></div>
      {!isOpen && <button type="button" className="outline" onClick={() => open(storage)}>Change</button>}
    </div>
    {warning && !isOpen && <p className="low-space">{warning}</p>}
    {isOpen && <Form noValidate onSubmit={save}>
      <fieldset disabled={saving}>
        <legend>Disk</legend>
        <div className="disks">
          {disks.map((disk, index) => <DiskRow key={disk.folder} disk={disk} name={"disk-" + id} isRoomiest={index === 0 && disks.length > 1}
            checked={choice === disk.folder} onChoose={() => { choose(disk.folder); setStatus(""); }} />)}
          <label className="disk">
            <input type="radio" name={"disk-" + id} checked={choice === other} onChange={() => { choose(other); setStatus(""); }} />
            <span><b>Other folder…</b>
              {choice === other && <input className="disk-path" aria-label={"Folder on " + name} placeholder="/mnt/work/octave" autoFocus spellCheck={false}
                ref={revealInput}
                value={path} onChange={event => setPath(event.target.value)} />}
            </span>
          </label>
        </div>
      </fieldset>
      <dl className="storage-effect">
        <dt>Moves</dt><dd>New sessions, and Node, Claude Code and Codex as Octave installs them, about 1 GB. They are installed again when the next agent starts, and the old copies are removed once no agent uses them.</dd>
        <dt>Stays</dt><dd>Existing sessions with their files, sign-ins, and programs you installed yourself.</dd>
      </dl>
      <div className="disk-actions">
        <button type="button" className="outline" disabled={saving} onClick={() => { choose(undefined); setStatus(""); }}>Cancel</button>
        <SubmitButton type="submit" disabled={saving}>Use this folder</SubmitButton>
      </div>
    </Form>}
    {!isOpen && <OldPrograms programs={storage.oldPrograms ?? []} />}
    <p className="storage-status" role="status">{status}</p>
  </section>;
}

function DiskRow({ disk, name, isRoomiest, checked, onChoose }: { disk: RunnerDisk; name: string; isRoomiest: boolean; checked: boolean; onChoose: () => void }) {
  return <label className="disk">
    <input type="radio" name={name} checked={checked} onChange={onChoose} />
    <span><b>{nameOf(disk.mount)}</b>{isRoomiest && <span className="disk-tag">Most space</span>}<small>{disk.folder}</small></span>
    <span className="disk-free" data-low={disk.free < lowRunnerSpace}>{space(disk.free)} free</span>
  </label>;
}
