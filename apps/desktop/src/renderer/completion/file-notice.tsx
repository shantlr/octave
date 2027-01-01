import { useId, useState, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { ariaKeys, label, reviewKeys } from "../shortcuts.ts";
import { Button } from "../ui/button.tsx";
import type { AskState } from "./asked.ts";

/** The same words for a wide, a smaller and a narrow pane. The first ones are always the accessible name. */
type Labels = readonly [wide: string, middle: string, narrow: ReactNode];

const Fitting = ({ labels: [wide, middle, narrow] }: { labels: Labels }) => (
  <>
    <span className="at-wide">{wide}</span>
    <span className="at-middle">{middle}</span>
    <span className="at-narrow">{narrow}</span>
  </>
);

interface AskAgentProps {
  labels: Labels;
  disabled: boolean;
  /** What became of the request, until the review knows what the agent does. */
  asked: AskState | undefined;
  onClick: () => unknown;
}

/** A review shows at most one of them at a time, because they share a key. */
export function AskAgent({ labels, disabled, asked, onClick }: AskAgentProps) {
  const words = asked && { sending: "Sending", sent: "Prompt sent" }[asked];
  return (
    <Button type="button" className="outline ask-agent" aria-label={words ?? labels[0]} isInstant isWorking={asked !== undefined} workingText={asked === "sent" ? <><Icon name="check" small /> {words}</> : words ?? ""} room="✓ Prompt sent" title={labels[0]} data-shortcut={reviewKeys.ask.key} aria-keyshortcuts={ariaKeys(reviewKeys.ask)} disabled={disabled} onClick={onClick}>
      <Fitting labels={labels} />
      <kbd aria-hidden>{label(reviewKeys.ask)}</kbd>
    </Button>
  );
}

interface FileNoticeProps {
  className: string;
  labels: Labels;
  /** Beside the count while there is room. */
  result?: string;
  /** How many files the list names. */
  limit?: number;
  files: readonly string[];
  total: number;
  /** Above and below the files. */
  before?: ReactNode;
  after?: ReactNode;
  children: ReactNode;
}

/** One row with a count of files, that opens the list of them below, and what the person can do about them. */
export function FileNotice({ className, labels, result, limit, files, total, before, after, children }: FileNoticeProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const list = useId();
  const shown = files.slice(0, limit);
  const name = result ? `${labels[0]}. ${result}` : labels[0];
  return (
    <div className={`blocked file-notice ${className}`}>
      <div className="notice-row">
        <button type="button" className="file-count" aria-label={name} title={name} aria-expanded={isExpanded} aria-controls={list} onClick={() => setIsExpanded(!isExpanded)}>
          <Fitting labels={labels} />
        </button>
        {result && <span className="result">{result}</span>}
        {children}
      </div>
      <div className="notice-files" id={list} aria-hidden={!isExpanded}>
        <div>
          <div className="notice-paths">
            {before}
            {shown.map((file) => <div key={file}><code>{file}</code></div>)}
            {total > shown.length && <div>and {total - shown.length} more</div>}
            {after}
          </div>
        </div>
      </div>
    </div>
  );
}

interface NoticeProps {
  files: readonly string[];
  total: number;
  children: ReactNode;
}

export function ConflictNotice({ name, files, total, children }: NoticeProps & { /** Of the destination. */ name: string }) {
  const isOne = total === 1;
  return (
    <FileNotice
      className="conflicts"
      labels={[`${total} ${isOne ? "file conflicts" : "files conflict"} with ${name}`, `${total} conflicting ${isOne ? "file" : "files"}`, <>{total} <span className="extra">merge </span>{isOne ? "conflict" : "conflicts"}</>]}
      result="Nothing was merged."
      files={files}
      total={total}
      before={<div className="detail">Nothing was merged into {name}.</div>}
    >
      {children}
    </FileNotice>
  );
}

export function UncommittedNotice({ checkout, files, total, children }: NoticeProps & { checkout: string | null }) {
  const unit = total === 1 ? "file" : "files";
  return (
    <FileNotice
      className="uncommitted"
      labels={[`${total} ${unit} with uncommitted changes`, `${total} uncommitted ${unit}`, `${total} ${unit}`]}
      limit={5}
      files={files}
      total={total}
      after={checkout && <div className="manual-path">Commit by hand in <code>{checkout}</code></div>}
    >
      {children}
    </FileNotice>
  );
}
