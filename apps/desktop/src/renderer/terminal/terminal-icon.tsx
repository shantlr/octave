/** Its parts are styled: an outline at rest, and filled with a blinking cursor while something runs. */
export function TerminalIcon() {
  return (
    <svg className="terminal-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path className="frame" d="M1.75 5q0-2 2-2h8.5q2 0 2 2v6q0 2-2 2h-8.5q-2 0-2-2Z" />
      <path className="prompt" d="M4.75 6.25l2 2-2 2" />
      <path className="prompt cursor" d="M8.75 10.25h2.5" />
    </svg>
  );
}
