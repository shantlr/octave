/** The two frames that most signs are built from, with the corner that all of them share. */
const wide = "M1.75 5Q1.75 3 3.75 3h8.5q2 0 2 2v6q0 2-2 2h-8.5q-2 0-2-2Z";
const tall = "M3.25 3.75q0-2 2-2h5.5q2 0 2 2v8.5q0 2-2 2h-5.5q-2 0-2-2Z";

const flask = "M6.25 2v4.25L2.9 11.9q-.9 1.6 1 1.6h8.2q1.9 0 1-1.6L9.75 6.25V2M5 2h6M4.6 10h6.8";

/**
 * One drawing for each meaning, on a grid of 16. Things and actions are plain outlines: a wide or a tall frame, corners of 2,
 * and only a few short marks inside.
 */
const paths = {
  // Things.
  discussion: "M1.75 4.5q0-2 2-2h8.5q2 0 2 2V9q0 2-2 2H8l-2.87 2.43q-.38.32-.38-.18V11h-1.5q-1.5 0-1.5-2Z",
  comment: "M2.1 13.9V8a5.9 5.9 0 1 1 5.9 5.9Z",
  implementation: "M6.59 3.31Q8 1.9 9.41 3.31l3.28 3.28Q14.1 8 12.69 9.41l-3.28 3.28Q8 14.1 6.59 12.69L3.31 9.41Q1.9 8 3.31 6.59Z",
  /** An experiment as a brief, and with a filled base once it has a session. */
  experiment: flask,
  experimentSession: flask,
  repository: "M1.75 4.5q0-1.75 2-1.75h8.5q2 0 2 1.75t-2 1.75h-8.5q-2 0-2-1.75ZM3 6.25v5.25q0 2 2 2h6q2 0 2-2V6.25M6.5 9.25h3",
  folder: "M1.75 5q0-2 2-2H5.5q1 0 1.6.8l.3.4q.6.8 1.6.8h3.25q2 0 2 2v4q0 2-2 2h-8.5q-2 0-2-2Z",
  file: "M3.25 3.75q0-2 2-2H8.5q.5 0 .85.35l3.05 3.05q.35.35.35.85v6.25q0 2-2 2h-5.5q-2 0-2-2ZM9 2v1.5q0 2 2 2h1.5",
  note: "M3.25 3.75q0-2 2-2h5.5q2 0 2 2V10q0 .5-.35.85L9.35 13.9q-.35.35-.85.35H5.25q-2 0-2-2ZM9 14v-1.5q0-2 2-2h1.5",
  brief: `${tall}M6 6h4M6 9h2.5`,
  changes: `${tall}M8 4.5V8M6.25 6.25h3.5M6.25 11h3.5`,
  /** Of the Studio, and of every mockup in it. */
  studio: `${wide}M1.75 6.25h12.5M6.25 6.25V13`,
  terminal: `${wide}M4.75 6.25l2 2-2 2M8.75 10.25h2.5`,
  panel: `${wide}M6.25 3v10`,
  knowledge: "M8 4.5 3.68 3.29Q1.75 2.75 1.75 4.75v5q0 2 1.93 2.54L8 13.5l4.32-1.21q1.93-.54 1.93-2.54v-5q0-2-1.93-1.46ZM8 4.5v9",
  idea: "M5.75 10.2a4.6 4.6 0 1 1 4.5 0v1.3h-4.5ZM6.5 14h3",
  /** Only of skills and tools. */
  skill: "M5 4 1.75 8 5 12M11 4l3.25 4L11 12M9.25 3l-2.5 10",
  branch: "M4 10V2m8 4q0 5-6 6M6 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M14 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  agents: "M7.13 2.25q.87-.5 1.74 0l3.76 2.15q.87.5.87 1.5v4.2q0 1-.87 1.5l-3.76 2.15q-.87.5-1.74 0L3.37 11.6q-.87-.5-.87-1.5V5.9q0-1 .87-1.5ZM2.8 5.05 8 8l5.2-2.95M8 8v6.1",
  projects: "M2.25 3.25q0-1 1-1H5.5q1 0 1 1V5.5q0 1-1 1H3.25q-1 0-1-1ZM9.5 3.25q0-1 1-1h2.25q1 0 1 1V5.5q0 1-1 1H10.5q-1 0-1-1ZM2.25 10.5q0-1 1-1H5.5q1 0 1 1v2.25q0 1-1 1H3.25q-1 0-1-1ZM9.5 10.5q0-1 1-1h2.25q1 0 1 1v2.25q0 1-1 1H10.5q-1 0-1-1Z",
  canvas: "M5.5 3q0-1 1-1h3q1 0 1 1v1.5q0 1-1 1h-3q-1 0-1-1ZM1.5 11.5q0-1 1-1h3q1 0 1 1V13q0 1-1 1h-3q-1 0-1-1ZM9.5 11.5q0-1 1-1h3q1 0 1 1V13q0 1-1 1h-3q-1 0-1-1ZM8 5.5V8M4 10.5V9q0-1 1-1h6q1 0 1 1v1.5",
  desktop: "M1.75 4.5q0-2 2-2h8.5q2 0 2 2V9q0 2-2 2h-8.5q-2 0-2-2ZM8 11v2.75M5.5 13.75h5",
  /** A machine that runs agents. */
  runner: "M1.75 4.5q0-2 2-2h8.5q2 0 2 2V5q0 2-2 2h-8.5q-2 0-2-2ZM1.75 11q0-2 2-2h8.5q2 0 2 2v.5q0 2-2 2h-8.5q-2 0-2-2ZM4.75 4.75h.01M4.75 11.25h.01",
  phone: "M4 3.75q0-2 2-2h4q2 0 2 2v8.5q0 2-2 2H6q-2 0-2-2ZM7.25 11.75h1.5",
  bell: "M3 11h10l-1.5-2V6a3.5 3.5 0 0 0-7 0v3zM6.5 13a1.6 1.6 0 0 0 3 0M8 1v1.5",
  prompt: "m3 4 4 4-4 4M8.5 12H13",
  clock: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M8 4.75V8l2.25 1.5",

  // Actions.
  plus: "M8 3v10M3 8h10",
  minus: "M3 8h10",
  close: "m4 4 8 8M12 4l-8 8",
  check: "m3.5 8.5 3 3 6-7",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  grip: "M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01",
  search: "M11 6.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0M10 10l4 4",
  pen: "M10.29 2.71q.71-.71 1.42 0l1.58 1.58q.71.71 0 1.42l-7.44 7.44q-.35.35-.84.42l-2.52.36q-.49.07-.42-.42l.36-2.52q.07-.49.42-.84ZM9.25 3.75l3 3",
  pin: "m9.33 2 4.67 4.67-2 .66-2.67 3.34v2.66L2.67 6.67h2.66L8.67 4zM6 10l-4 4",
  paperclip: "M13.5 7.2 8 12.7a3.4 3.4 0 0 1-4.8-4.8l5.6-5.6a2.3 2.3 0 0 1 3.2 3.2l-5.6 5.6a1.1 1.1 0 0 1-1.6-1.6l5.1-5.1",
  settings: "M1.75 5h5.5M11.25 5h3M11.25 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M1.75 11h3M8.75 11h5.5M8.75 11a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  level: "M4 12.5v-3M8 12.5v-6M12 12.5v-9",
  sparkle: "M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z",
  eye: "M1.75 8Q4 3.5 8 3.5T14.25 8Q12 12.5 8 12.5T1.75 8ZM10 8a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  download: "M8 2v8M4.75 6.75 8 10l3.25-3.25M2.5 11q0 2.5 2 2.5h7q2 0 2-2.5",
  leave: "M6.5 3H4.25q-2 0-2 2v6.75q0 2 2 2H11q2 0 2-2V9.5M9.25 2.25h4.5v4.5M13.75 2.25 7.5 8.5",
  send: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
  /** More room for a pane, and back. `whole` gives all of it to one thing. */
  expand: "M9.5 6.5 13.75 2.25M9.75 2.25h4v4M6.5 9.5 2.25 13.75M2.25 9.75v4h4",
  whole: "M6 2.25H4.25q-2 0-2 2V6M10 2.25h1.75q2 0 2 2V6M13.75 10v1.75q0 2-2 2H10M6 13.75H4.25q-2 0-2-2V10",
  arrow: "M2 8h12m-4-4 4 4-4 4",
  back: "M10 3 5 8l5 5",
  next: "m6 3 5 5-5 5",
  /** `--chevron-down` and `--chevron-right` in style.css are these two, for arrows that only CSS draws. */
  down: "m4 6 4 4 4-4",
  disclosure: "M6 3.5 10.5 8 6 12.5",
  restart: "M13 8a5 5 0 1 1-1.6-3.7M13 2.2v3h-3",
  undo: "M3 8a5 5 0 1 0 1.6-3.7M3 2.2v3h3",

  // States.
  update: "M14 6.7A6 6 0 0 0 3.3 4L2 6M2 2v4h4M2 9.3A6 6 0 0 0 12.7 12L14 10M14 14v-4h-4",
  working: "M12 12a5.6 5.6 0 1 1 1.5-5",
  warning: "M7.03 3.5q.97-1.75 1.94 0l4.56 8.25q.97 1.75-1.03 1.75h-9q-2 0-1.03-1.75ZM8 6.25v3M8 11.4h.01",
  shield: "M8 1.75l3.37 1.3q1.88.7 1.88 2.7V8c0 3-2 5-5.25 6.25C4.75 13 2.75 11 2.75 8V5.75q0-2 1.88-2.7Z",
  question: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M6.4 6.4a1.65 1.65 0 1 1 2.4 1.5Q8 8.3 8 9.1M8 11h.01",
  alert: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M8 5v3.6M8 11h.01",
  details: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M8 7.3v3.4M8 5.1h.01",
};

/** What is solid in a drawing, below its outline. */
const fills: { [name in keyof typeof paths]?: string } = {
  experimentSession: "M5 9h6l2 4H3Z",
};

export type IconName = keyof typeof paths;

/** `small` in rows, chips and beside a label as an arrow. The regular size is for buttons. The line is as thick in both. `label` is for a drawing that says something the text beside it does not. */
export function Icon({ name, small = false, label }: { name: IconName; small?: boolean; label?: string }) {
  const size = small ? 13 : 16;
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} data-icon={name} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      {fills[name] && <path d={fills[name]} fill="currentColor" />}
      <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth={name === "more" || name === "grip" ? 2 : 1.4} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
