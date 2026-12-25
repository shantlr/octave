import { describeLines, readCodeComments, type SentCodeComment } from "@octave/contracts";
import { useMemo } from "react";
import { Icon } from "../controls.tsx";
import { sideNames } from "./review-text.ts";

/** A message of the person. The agent got its comments on code as text, which people read more easily as cards. */
export function MessageText({ text }: { text: string }) {
  const parts = useMemo(() => readCodeComments(text), [text]);
  if (!parts) return <p className="bubble">{text}</p>;
  return (
    <div className="bubble with-code">
      {parts.before && <p>{parts.before}</p>}
      {parts.comments.map((comment, index) => (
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
