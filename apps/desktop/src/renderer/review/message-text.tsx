import { describeLines, readCodeComments, readDesignComments, readSelectedDesign, type SentCodeComment, type SentDesignComment } from "@octave/contracts";
import { useMemo } from "react";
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

/** A message of the person. The agent got the selected mockup and the comments on code and mockups as text, which people read more easily as cards. */
export function MessageText({ text }: { text: string }) {
  const parts = useMemo(() => readParts(text), [text]);
  if (!parts) return <p className="bubble">{text}</p>;
  return (
    <div className="bubble with-code">
      {parts.selected && (
        <p className="sent-selection" title={parts.selected.path === null ? undefined : `studio/${parts.selected.path}`}>
          <Icon name="studio" />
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
  const [element, ...around] = trail.split(" › ").reverse();
  return (
    <figure className="sent-comment" aria-label={`Comment on ${label}, ${element}`}>
      <figcaption title={[`${label}, ${title}`, trail, ...(path === null ? [] : [`studio/${path}`]), selector, snippet.slice(0, 300)].join("\n")}>
        <Icon name="comment" />
        <strong>
          {label} · {element}
        </strong>
        <span>{around.reverse().join(" › ")}</span>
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
        <Icon name="comment" />
        <strong>{path.slice(cut)}</strong>
        <span>{path.slice(0, Math.max(0, cut - 1))}</span>
        <small>{place}</small>
      </figcaption>
      <pre>{withoutIndent(excerpt)}</pre>
      <p>{text}</p>
    </figure>
  );
}
