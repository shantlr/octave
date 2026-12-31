import { describeLines, readCodeComments, readDesignComments, readSelectedDesign, readTweak, splitAttachments, type SentCodeComment, type SentDesignComment, type SentTweak } from "@octave/contracts";
import { useMemo } from "react";
import { AttachmentList } from "../attachment-list.tsx";
import { Icon } from "../controls.tsx";
import { sideNames } from "./review-text.ts";

/** Comments on code stand last, so everything on mockups is in what comes before them. */
function readParts(whole: string) {
  const selected = readSelectedDesign(whole);
  const message = selected?.message ?? whole;
  const code = readCodeComments(message);
  const designs = readDesignComments(code?.before ?? message);
  if (!code && !designs) return selected && { selected: selected.design, before: "", designs: [], between: undefined, code: [], text: message };
  return { selected: selected?.design, before: designs?.before ?? code?.before ?? "", designs: designs?.comments ?? [], between: code && designs?.text, code: code?.comments ?? [], text: code?.text ?? designs?.text };
}

/** The attached files stand apart from the words. Their lines are only for the agent, so no path shows. */
function readMessage(whole: string) {
  const { text, ...parts } = readParts(whole) ?? { selected: undefined, before: "", designs: [], between: undefined, code: [], text: whole };
  // What the person wrote comes last, after all comments.
  const last = text ? "text" : "before";
  const { body, files } = splitAttachments(text || parts.before);
  // The line that parts the comments from the words has nothing below it when only files were sent with them.
  const words = files.length > 0 ? body.replace(/(^|\n\n)---\n$/, "") : body;
  return { ...parts, text, [last]: words, files };
}

/** What a message says in one piece, such as for a list. Without words of its own, a comment or the name of a file says what it was about. */
export function wordsOf(whole: string) {
  const { text, before, between, designs, code, files } = readMessage(whole);
  return text || before || between || designs[0]?.text || code[0]?.text || files[0]?.name || "";
}

/** A message of the person. The agent got the selected mockup and the comments on code and mockups as text, which people read more easily as cards. */
export function MessageText({ text }: { text: string }) {
  const tweak = useMemo(() => {
    const selected = readSelectedDesign(text);
    const sent = selected && readTweak(selected.message);
    return sent && { ...sent, label: selected.design.label, title: selected.design.title };
  }, [text]);
  return tweak ? <SentTweakCard tweak={tweak} /> : <WrittenText text={text} />;
}

/** The agent got the settings with the names that they have in the page. */
function SentTweakCard({ tweak: { action, name, settings, label, title } }: { tweak: SentTweak & { label: string; title: string } }) {
  const what = `${action === "commit" ? "Commit" : "Rethink"} ${name}`;
  return (
    <div className="bubble with-code">
      <figure className="sent-comment" aria-label={`${what}, ${label}`}>
        <figcaption title={`${label}, ${title}`}>
          <Icon name={action === "commit" ? "check" : "settings"} small />
          <strong>{what}</strong>
          <span>
            {label} · {title}
          </span>
        </figcaption>
        <p>{settings.join(" · ")}</p>
      </figure>
    </div>
  );
}

function WrittenText({ text }: { text: string }) {
  const parts = useMemo(() => readMessage(text), [text]);
  if (!parts.selected && !parts.designs.length && !parts.code.length && !parts.files.length) return <p className="bubble">{text}</p>;
  return (
    <div className="bubble with-code">
      <AttachmentList files={parts.files} />
      {parts.selected && (
        <p className="sent-selection" title={parts.selected.path === null ? undefined : `studio/${parts.selected.path}`}>
          <Icon name="studio" small />
          <span>
            <b>{parts.selected.label}</b> {parts.selected.title}
          </span>
        </p>
      )}
      {parts.before && <p>{parts.before}</p>}
      {parts.designs.map((comment, index) => (
        <SentDesign key={`design-${index}`} comment={comment} />
      ))}
      {parts.between && <p>{parts.between}</p>}
      {parts.code.map((comment, index) => (
        <SentComment key={index} comment={comment} />
      ))}
      {parts.text && <p>{parts.text}</p>}
    </div>
  );
}

/** Lines from deep inside a file would start far to the right. What all of them share says nothing here. */
function withoutIndent(code: string) {
  const lines = code.split("\n");
  let shared: string | undefined;
  for (const line of lines) {
    if (line.trim() === "") continue;
    const indent = /^[ \t]*/.exec(line)![0];
    shared ??= indent;
    while (!indent.startsWith(shared)) shared = shared.slice(0, -1);
  }
  return shared ? lines.map((line) => (line.startsWith(shared) ? line.slice(shared.length) : line.trimStart())).join("\n") : code;
}

function SentDesign({ comment: { label, title, path, trail, selector, snippet, text } }: { comment: SentDesignComment }) {
  const parts = trail.split(" + ").map(part => part.split(" › "));
  const element = parts.map(part => part.at(-1)).join(" + ");
  const around = parts.map(part => part.slice(0, -1).join(" › ")).filter(Boolean).join(" + ");
  return (
    <figure className="sent-comment" aria-label={`Comment on ${label}, ${element}`}>
      <figcaption title={[`${label}, ${title}`, trail, ...(path === null ? [] : [`studio/${path}`]), selector, snippet.slice(0, 300)].join("\n")}>
        <Icon name="comment" small />
        <strong>
          {label} · {element}
        </strong>
        <span>{around}</span>
      </figcaption>
      <p>{text}</p>
    </figure>
  );
}

function SentComment({ comment }: { comment: SentCodeComment }) {
  const { path, side, repositoryName, revision, excerpt, text } = comment;
  const cut = path.lastIndexOf("/") + 1;
  const place = `${sideNames[side]}, ${describeLines(comment)}`;
  const details = `${path}\nRepository ${repositoryName}, ${revision.head === null ? "no commit yet" : `commit ${revision.head}`}, content ${revision.version}`;
  return (
    <figure className="sent-comment" aria-label={`Comment on ${path}, ${place}`}>
      <figcaption title={details}>
        <Icon name="comment" small />
        <strong>{path.slice(cut)}</strong>
        <span>{path.slice(0, Math.max(0, cut - 1))}</span>
        <small>{place}</small>
      </figcaption>
      <pre>{withoutIndent(excerpt)}</pre>
      <p>{text}</p>
    </figure>
  );
}
