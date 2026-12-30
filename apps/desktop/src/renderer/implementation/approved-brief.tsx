import { briefDesigns, type Discussion, type ImplementationScope } from "@octave/contracts";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { PlainMarkdown } from "../markdown.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { useWorkspaceStore } from "../workspace.ts";
import { briefText } from "./brief-text.ts";
import { useApprovedMockup } from "./use-approved-mockup.ts";
import "./approved-brief.css";

type BriefScope = Extract<ImplementationScope, { type: "brief" }>;
/** Keeps the reader in place while a part of the thread changes its height. */
export type OnFold = (part: Element, control: Element) => void;

const FoldMotion = createContext<OnFold>(() => {});

interface ScopeProps {
  discussionId: string;
  scope: BriefScope;
  panes: DiscussionPanes;
}

/** The mockup that the brief names, and the text without its IDs. */
function useBrief({ revisionId, markdown }: BriefScope) {
  const revision = useWorkspaceStore((state) => state.workspace?.briefWork.revisions.find(({ id }) => id === revisionId));
  const mockup = revision ? briefDesigns(revision) : [];
  return { mockup, text: briefText(markdown, mockup) };
}

/** What the implementation keeps to, at the beginning of its discussion. */
export function ApprovedBrief({ discussionId, scope, planning, panes, onFold, onPlanning }: ScopeProps & { planning: Discussion | undefined; onFold: OnFold; onPlanning: (discussionId: string) => void }) {
  const { mockup, text } = useBrief(scope);
  return (
    <section className="approved-brief" aria-label="Implementation brief">
      <div className="approved-brief-head">
        <Icon name="check" small />
        <h2>Approved brief</h2>
        <small>Ready {scope.number}</small>
        <CopyButton text={scope.markdown} label="Copy brief" />
      </div>
      <FoldMotion value={onFold}>
        <PlainMarkdown className="brief-text" text={text} fold={Fold} />
      </FoldMotion>
      {mockup.length > 0 && <div className="brief-mockups" role="group" aria-label="Attached mockups">
        <small>Mockups</small>
        {mockup.map(page => <Mockup key={page.id} designId={mockup.length > 1 ? page.revision! : undefined} discussionId={discussionId} scope={scope} label={page.label} panes={panes} />)}
      </div>}
      {planning && (
        <div className="approved-brief-origin">
          <Icon name="discussion" small />
          <span title={planning.title}>Planned in “{planning.title}”</span>
          <button type="button" className="quiet" title="Open the planning discussion" onClick={() => onPlanning(planning.id)}>
            Open <span aria-hidden>↗</span>
          </button>
        </div>
      )}
    </section>
  );
}

/** The whole brief at once, for its pane. */
export function BriefInFull({ discussionId, scope, panes, onMockup }: ScopeProps & { onMockup: () => void }) {
  const { mockup, text } = useBrief(scope);
  return (
    <>
      <PlainMarkdown className="brief-text" text={text} />
      {mockup.length > 0 && <div className="brief-mockups" role="group" aria-label="Attached mockups">
        <small>Mockups</small>
        {mockup.map(page => <Mockup key={page.id} designId={mockup.length > 1 ? page.revision! : undefined} discussionId={discussionId} scope={scope} label={page.label} panes={panes} onOpen={onMockup} />)}
      </div>}
    </>
  );
}

/** Hidden text takes no focus and is not read out. The transition runs on from where it is when someone changes their mind. */
function Fold({ children }: { children?: ReactNode }) {
  const onFold = useContext(FoldMotion);
  const [isOpen, setIsOpen] = useState(false);
  const id = useId();
  const part = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <div ref={part} id={id} className="brief-rest" role="group" aria-label="Full brief" inert={!isOpen}>
        <div>{children}</div>
      </div>
      <button
        ref={button}
        type="button"
        className="brief-toggle"
        aria-controls={id}
        aria-expanded={isOpen}
        onClick={() => {
          setIsOpen(!isOpen);
          onFold(part.current!, button.current!);
        }}
      >
        {isOpen ? "Show less" : "Read full brief"} <Icon name="down" small />
      </button>
    </>
  );
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  const copy = () =>
    window.octave.copyText(text).then(
      () => setStatus("Copied"),
      () => setStatus("Could not copy it"),
    );
  return (
    <button type="button" className="quiet" onClick={() => void copy()}>
      <span aria-live="polite">{status || label}</span>
    </button>
  );
}

function Mockup({ discussionId, scope: { revisionId, number }, label, designId, panes, onOpen }: ScopeProps & { designId: string | undefined; label: string; onOpen?: () => void }) {
  const mockup = useApprovedMockup(revisionId, designId);
  const isOpen = panes.mockupOf(discussionId) === (designId ? revisionId + "/" + designId : revisionId);
  return (
    <>
      {mockup === null && <small role="alert">{label} could not be read as it was approved.</small>}
      {mockup && (
        <button
          type="button"
          aria-pressed={isOpen}
          title={`${label}, as approved with Ready ${number}`}
          onClick={() => {
            onOpen?.();
            if (isOpen && !onOpen) panes.close(discussionId);
            else panes.show(discussionId, { type: "mockup", brief: { revisionId, number, designId } });
          }}
        >
          <Icon name="studio" /> <span>{designId && label + " · "}{mockup.title}</span>
        </button>
      )}
    </>
  );
}
