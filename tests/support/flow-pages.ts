import type { MapPage } from "./map-pages.ts";

const style = `*{box-sizing:border-box}body{margin:0;height:100vh;color:#25243a;background:#fff;font:30px/1.45 system-ui}header{padding:30px 44px;background:#fbfbfe;border-bottom:1px solid #eeeef5}header small{color:#70718a}main{padding:44px}p{margin:20px 0 30px}.warn{margin-top:32px;padding:28px 32px;border:1px solid #eed9ac;border-radius:20px;background:#fff6e3}.ok{color:#237755}button{padding:14px 24px;border:0;border-radius:16px;color:#fff;background:#604ad5;font:inherit;font-weight:550}.warn button{display:block;margin-top:20px}`;
const page = (where: string, body: string) => `<!doctype html><html lang="en"><head><title>${where}</title><style>${style}</style></head><body><header><b>Atlas</b><small> / ${where}</small></header><main>${body}</main></body></html>`;
const flow = (order: number, action = "", change = "") => [{ name: "Resolve conflicts", order, action, change }];

/** Four steps around one change. Everything except the button in the notice is as it was. */
export const conflictFlow: MapPage[] = [
  { path: "notice/v1", html: page("Briefs", `<b>feature/search</b><p>5 briefs complete</p><div class="warn" data-label="Conflict warning">5 files conflict with main<button data-label="Ask agent" data-goes-to="session">Ask agent to resolve</button></div>`), design: { title: "Conflict notice", screen: "Conflict notice", purpose: "See what blocks the merge.", flows: flow(1, "Ask agent to resolve", "The session opens."), review: { title: "New · Ask agent to resolve", reason: "The warning leads on.", changes: [{ part: "Ask agent", text: "A button asks the agent to resolve the conflicts" }] } } },
  { path: "session/v1", html: page("Implementation", `<b>Resolve conflicts with main</b><p class="ok">✓ 5 conflicts resolved<br>✓ Checks passed</p><p>Ready to review</p><button data-goes-to="review">Review changes</button>`), design: { title: "Implementation", screen: "Implementation", role: "context", purpose: "Follow the agent.", flows: flow(2, "Review changes", "The changes open.") } },
  { path: "review/v1", html: page("Review", `<b>5 files changed</b><p>Merge commit · Preserve history</p><p class="ok">✓ All checks passed</p><button data-goes-to="merge">Merge into feature/search</button>`), design: { title: "Review", screen: "Review", role: "context", purpose: "Check the result.", flows: flow(3, "Merge into feature/search", "The feature has no conflicts.") } },
  { path: "merge/v1", html: page("Briefs", `<b>feature/search</b><p>5 briefs complete</p><p class="ok" id="state">✓ No conflicts with main</p><button onclick="state.textContent='✓ Merged into main'">Merge into main</button>`), design: { title: "Final merge", screen: "Final merge", role: "context", purpose: "Finish the feature.", flows: flow(4) } },
];

/** The same steps with nothing proposed. */
export const walkthrough: MapPage[] = conflictFlow.map(({ design: { review: _review, ...design }, ...each }) => ({ ...each, design: { ...design, role: "context" } }));
