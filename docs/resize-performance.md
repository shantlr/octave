# Resize performance

Four dividers change the width of a pane: the sidebar, every right pane, the file tree in Review and in the file pane, and the project list in New discussion. All of them are a [`ResizeHandle`](../apps/desktop/src/renderer/resize-handle.tsx). This page says how a drag is measured, what made it slow and what changed.

## Measure

```sh
pnpm measure:resize                                  # this checkout, five rounds, about two minutes
pnpm measure:resize --against <other checkout>       # both builds in turns, about four minutes
pnpm measure:resize --only files --rounds 2          # sidebar, studio, review, files or projects
pnpm measure:resize --css '.review .tree { display: none }'   # the same build with a rule on top
pnpm measure:resize --slowdown 4 --out result.json   # a slower processor, and every round as JSON
```

The other checkout needs its packages installed. `--css` shows what a part of the page costs, or what a rule would save.

| | |
| --- | --- |
| Build | Production React and Vite, not minified, so components keep their names |
| Window | 1340 × 840, hidden, with a new copy of the same profile for each round |
| Fixture | 125 turns with lists, code and tables, 240 changed files in nested folders, one file with 4,000 lines of which a third changed, a pasted page with 240 cards, 42 projects. All invented. |
| Drag | 1 second to the right and 1 second back at a steady speed, one pointer event every 8 ms. Sidebar and file tree 150 px, Studio 140 px, Review 300 px, project list 100 px. |
| Frames | The time between two animation frames. A frame that took as long as three counts as two missed. |
| Work | Processor time in style, layout, paint and script on the main threads of the window and the preview, from a Chromium trace, for each frame |
| Renders | Components that rendered for each React commit, from a separate drag, because counting takes time |

The benchmark takes the lock of the full unit tests. Electron tests in another worktree tripled the time of a frame, so it waits for them and they wait for it. The report also has the load of the computer.

## Results

2026-12-28, Apple M5 Max, built-in display at 120 Hz (8.3 ms for a frame), Electron 45.8.2, load 9 to 20. *Before* is `7c2f1f2`. Median of five rounds in turns, with the lowest and the highest.

| Handle and content | Way | Build | Interval p50 | Interval p95 | Missed | Work | Style | Layout | Paint | Script | Renders |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sidebar: long discussion | right | before | 8.3 | 9.2 (8.5–9.3) | 0 | 5.76 (5.41–6.02) | 0.03 | 0.73 (0.67–0.73) | 3.88 (3.69–4.08) | 1.12 (1.02–1.18) | 712.5 (711.9–727.0) |
|  |  | after | 8.3 | 9.1 (9.0–9.2) | 0 | 2.38 (2.32–2.43) | 0.03 | 0.61 (0.61–0.64) | 1.52 (1.49–1.61) | 0.19 (0.18–0.21) | 1.0 |
| Sidebar: long discussion | left | before | 8.3 | 9.3 | 0 | 5.48 (5.30–5.94) | 0.03 | 0.70 (0.69–0.73) | 3.78 (3.64–4.02) | 1.01 (0.94–1.17) | 712.5 (712.2–727.0) |
|  |  | after | 8.3 | 9.3 (9.3–9.4) | 0 | 2.40 (2.38–2.48) | 0.03 | 0.63 (0.63–0.68) | 1.55 (1.52–1.62) | 0.20 (0.17–0.21) | 1.0 |
| Studio: Studio preview, long discussion | right | before | 8.3 (8.3–8.4) | 16.7 (16.3–17.4) | 15 (7–23) | 8.10 (7.71–9.77) | 0.09 (0.08–0.09) | 4.10 (3.98–4.85) | 3.60 (3.37–4.50) | 0.27 (0.24–0.33) | 2.7 (2.4–2.9) |
|  |  | after | 8.3 (8.3–8.4) | 16.7 (8.9–17.2) | 17 (1–20) | 4.19 (4.00–4.37) | 0.12 (0.10–0.14) | 1.57 (1.49–1.68) | 2.24 (2.15–2.29) | 0.25 (0.22–0.27) | 3.0 (2.9–3.0) |
| Studio: Studio preview, long discussion | left | before | 8.3 (8.3–8.4) | 16.7 (16.6–16.7) | 11 (7–17) | 9.06 (7.63–9.91) | 0.09 (0.08–0.10) | 4.61 (3.99–4.95) | 4.09 (3.29–4.56) | 0.28 (0.24–0.30) | 2.9 (2.5–3.0) |
|  |  | after | 8.3 (8.3–8.4) | 16.7 (8.9–17.3) | 16 (1–27) | 4.28 (4.24–4.35) | 0.13 (0.12–0.14) | 1.65 (1.61–1.67) | 2.25 (2.22–2.29) | 0.28 (0.25–0.29) | 3.0 |
| Review: large diff, long discussion | right | before | 16.1 (15.8–16.6) | 25.0 (24.9–25.2) | 48 (45–53) | 12.60 (11.80–13.16) | 0.29 (0.28–0.32) | 9.00 (8.36–9.42) | 3.13 (2.84–3.24) | 0.21 (0.19–0.24) | 123.7 (116.8–140.1) |
|  |  | after | 8.3 | 9.3 (9.3–9.4) | 5 (1–5) | 7.23 (6.74–7.33) | 0.21 (0.20–0.22) | 4.37 (4.13–4.45) | 2.38 (2.20–2.42) | 0.24 (0.21–0.27) | 54.6 (53.2–59.0) |
| Review: large diff, long discussion | left | before | 9.2 (8.7–9.3) | 25.0 (24.6–25.0) | 44 (42–45) | 11.63 (11.37–11.84) | 0.22 (0.08–0.27) | 8.26 (7.96–8.49) | 2.97 (2.92–3.08) | 0.21 (0.20–0.23) | 131.3 (123.6–131.3) |
|  |  | after | 8.3 | 9.3 (8.9–15.9) | 4 (3–9) | 6.95 (6.50–7.49) | 0.14 (0.13–0.17) | 4.18 (3.91–4.43) | 2.35 (2.22–2.60) | 0.27 (0.22–0.31) | 56.0 (49.6–60.7) |
| Files: large diff | right | before | 15.8 (9.3–15.9) | 25.4 (25.1–25.8) | 54 (51–58) | 13.46 (13.10–14.22) | 5.64 (5.54–5.92) | 4.81 (4.64–5.04) | 2.31 (2.26–2.55) | 0.71 (0.61–0.72) | 980.7 (972.5–1042.0) |
|  |  | after | 8.3 | 9.4 (9.2–16.5) | 3 (2–7) | 7.21 (6.99–7.80) | 2.42 (2.40–2.67) | 2.23 (2.14–2.27) | 2.39 (2.28–2.63) | 0.18 (0.15–0.30) | 1.0 |
| Files: large diff | left | before | 9.4 (9.1–16.2) | 25.3 (25.0–25.8) | 52 (48–55) | 13.24 (12.77–13.78) | 5.50 (5.46–5.66) | 4.82 (4.55–4.92) | 2.36 (2.11–2.51) | 0.67 (0.61–0.74) | 1042.0 (980.7–1042.0) |
|  |  | after | 8.3 | 15.7 (9.3–16.7) | 6 (1–8) | 7.63 (7.16–7.80) | 2.49 (2.39–2.55) | 2.24 (2.12–2.37) | 2.59 (2.48–2.78) | 0.18 (0.18–0.23) | 24.1 (23.2–24.7) |
| Project sidebar width: New Discussion project list | right | before | 8.3 | 9.2 (8.9–9.3) | 0 | 2.21 (2.01–2.29) | 0.04 (0.03–0.05) | 0.27 (0.27–0.28) | 1.66 (1.52–1.75) | 0.20 (0.19–0.23) | 42.1 (42.1–43.0) |
|  |  | after | 8.3 | 9.3 (9.1–9.3) | 0 | 1.76 (1.74–1.88) | 0.03 | 0.28 (0.28–0.29) | 1.28 (1.25–1.38) | 0.18 (0.17–0.18) | 1.0 |
| Project sidebar width: New Discussion project list | left | before | 8.3 | 9.2 (9.0–9.3) | 0 | 2.12 (2.07–2.22) | 0.04 (0.03–0.04) | 0.27 (0.25–0.27) | 1.62 (1.57–1.70) | 0.21 (0.19–0.23) | 42.1 (42.1–43.0) |
|  |  | after | 8.3 | 9.3 (9.2–9.3) | 0 | 1.85 (1.80–1.90) | 0.03 | 0.29 (0.29–0.30) | 1.32 (1.30–1.43) | 0.18 (0.15–0.21) | 1.0 |

Review misses 44 to 48 frames before and 4 to 5 after, and the file tree 52 to 54 before and 3 to 6 after, far beyond the differences between rounds. The sidebar and the project list never missed frames, and take less work now. Studio takes half the work in this comparison, but misses as many frames as before within the differences between rounds. The fourth cause below is about that.

The preview was changed after this. Studio again, five rounds in turns, load 13 to 22. *Before* is `0e4ceb5`, which has everything else.

| Way | Build | Interval p95 | Missed | Work | Layout | Paint | Renders |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| right | before | 9.3 (9.0–16.7) | 0 (0–18) | 3.77 (3.55–3.93) | 1.63 (1.59–1.75) | 1.75 (1.61–1.80) | 3.0 (2.9–3.0) |
| | after | 9.0 (8.9–9.3) | 0 | 1.78 (1.72–1.88) | 0.51 (0.47–0.53) | 0.88 (0.87–0.94) | 1.0 |
| left | before | 17.0 (16.0–17.5) | 22 (7–25) | 3.82 (3.79–3.95) | 1.72 (1.65–1.80) | 1.69 (1.66–1.71) | 3.0 |
| | after | 9.1 (8.7–9.2) | 0 | 1.86 (1.82–1.92) | 0.54 (0.53–0.57) | 0.88 (0.85–0.90) | 1.0 |

## What made frames slow

1. **The file tree.** With it hidden, both dividers in Review missed no frames at all. Each width gave every row other container units, so the browser looked up styles for 240 files and laid them out, although about 25 are in view. It cost about 10 of 13 ms for the file tree, and part of the layout for the Review divider. Rows out of view are now skipped with `content-visibility`. They have a fixed height, so scrolling stays exact.
2. **The whole discussion wrapped again.** Beside a pane, each width laid out all 125 turns. While a divider is held, turns out of view keep the height they had. After the release, everything is laid out once, and the thread returns to the same place.
3. **React rendered what does not depend on the width.** Each move rendered about 700 components of the sidebar and 1,000 of the review. The width now lives in a ref of the pane, and the handle writes it to the element. Only the handle renders. This is about 1 ms of a frame, so it alone would not have been enough.
4. **The preview in the Studio got a new size for each width.** It is a page in a process of its own. With the preview hidden or at a fixed size, no frame was missed, although the window itself had time left. Now it keeps its size while a divider is held, and adapts on release. The approved mockup beside an implementation does the same.

What did not help was left out: strict containment of the tree, and folders without their grid.

## What remains

- Review still lays out the visible part of the diff for each width, which is what the drag is for. Its other renders come from the change between the wide and the narrow layout at 700 px, once in each direction.
- The numbers are from hidden windows on one fast computer. A visible window and a slower computer were not measured.

## A width that was not saved

A quick release could save the width before the last move. The pane showed 766 px and came back with 726 px. The old handler saved the width of its last render, and the release arrived before React had rendered the last move. The handle now shows and saves the last move at the release. [`resize.spec.ts`](../tests/scenarios/resize.spec.ts) failed three of three times on `7c2f1f2` and covers all four dividers.
