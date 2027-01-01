import type { CleanupKind, CleanupWait, StorageUsage, WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { CleanupFields, DroppedField } from "./cleanup-fields.tsx";
import { Button } from "./ui/button.tsx";
import "./storage-settings.css";

export function StorageSettingsPage({ workspace, disabled }: { workspace: Pick<WorkspaceSnapshot, "cleanupTiming" | "cleansDropped" | "projects">; disabled: boolean }) {
  const { cleanupTiming: timing, cleansDropped, projects } = workspace;
  const [usage, setUsage] = useState<StorageUsage>();
  const [status, setStatus] = useState("");
  const [isCleaning, setIsCleaning] = useState(false);
  /** Reading the folders takes a while, and only the latest answer fits the times on screen. */
  const latest = useRef(0);

  const read = async (work: () => Promise<StorageUsage>) => {
    const request = ++latest.current;
    const result = await work();
    if (request === latest.current) setUsage(result);
  };
  useEffect(() => {
    if (!disabled) read(() => window.octave.storage()).catch(() => setStatus("Could not read storage."));
    return () => void latest.current++;
  }, [timing, cleansDropped, disabled]);

  const save = async (send: () => Promise<unknown>) => {
    setStatus("");
    try {
      await send();
      setStatus("Saved");
    } catch {
      setStatus("Could not save this. Try again.");
    }
  };
  const saveTiming = (kind: CleanupKind, wait: CleanupWait) => save(() => window.octave.saveCleanupTiming(kind, wait));
  const clean = async () => {
    setIsCleaning(true);
    setStatus("Cleaning up…");
    try {
      await read(async () => {
        const { deletedBranches, deletedDropped, ...next } = await window.octave.cleanUpStorage();
        const done = next.eligible > 0 || next.branches > 0 || next.dropped > 0 ? "Some items remain. Octave tries again while agents are idle." : "Cleanup complete.";
        const deleted = [
          ...(deletedBranches > 0 ? [`${deletedBranches} ${deletedBranches === 1 ? "branch" : "branches"} deleted.`] : []),
          ...(deletedDropped > 0 ? [`${deletedDropped} dropped ${deletedDropped === 1 ? "implementation" : "implementations"} deleted.`] : []),
        ];
        setStatus([done, ...deleted].join(" "));
        return next;
      });
    } catch {
      setStatus("Could not finish cleanup.");
    } finally {
      setIsCleaning(false);
    }
  };

  return (
    <div className="storage-settings">
      <h2>Storage</h2>
      <p className="lead">Octave cleans up in the background while agents are idle. Projects can use their own timing.</p>
      <h3>Automatic cleanup</h3>
      <section className="box" aria-label="Automatic cleanup">
        <CleanupFields timing={timing} disabled={disabled || isCleaning} onChange={(kind, wait) => void saveTiming(kind, wait)} />
        <DroppedField
          wait={timing.branches}
          hasProjectTiming={projects.some(({ cleanup }) => cleanup?.branches !== undefined && cleanup.branches !== "never")}
          isIncluded={cleansDropped}
          disabled={disabled || isCleaning}
          onChange={(isIncluded) => void save(() => window.octave.includeDropped(isIncluded))}
        />
      </section>
      <h3>Usage</h3>
      <dl aria-label="Usage" aria-busy={!usage}>
        <Row name="Database" value={usage && sizeLabel(usage.database)} />
        <Row name="Discussion folders" value={usage && sizeLabel(usage.discussions)} />
        <Row name="Archived discussions" value={usage && sizeLabel(usage.archives)} />
        <Row name="Eligible for compression" value={usage && sizeLabel(usage.eligible)} />
        <Row name="Merged branches ready to delete" value={usage && usage.branches.toLocaleString()} />
        <Row name="Dropped implementations ready to delete" value={usage && usage.dropped.toLocaleString()} />
      </dl>
      <div className="storage-actions">
        <Button type="button" className="outline" disabled={disabled || isCleaning || !usage || (usage.eligible === 0 && usage.branches === 0 && usage.dropped === 0)} onClick={clean}>
          Clean up now
        </Button>
        <span role="status">{status}</span>
      </div>
    </div>
  );
}

function Row({ name, value = "…" }: { name: string; value: string | undefined }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function sizeLabel(bytes: number) {
  const unit = Math.min(3, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  return (bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " " + ["B", "KB", "MB", "GB"][unit];
}
