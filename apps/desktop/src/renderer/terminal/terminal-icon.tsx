/** Its parts are styled: an outline at rest, and filled with a blinking cursor while something runs. */
export function TerminalIcon() {
  return (
    <svg className="terminal-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path className="frame" d="M2 3h12v10H2z" />
      <path className="prompt" d="M4.5 6l2 2-2 2" />
      <path className="prompt cursor" d="M8.5 10h3" />
    </svg>
  );
}
