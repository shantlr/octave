const style = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f1eee8;color:#34382b;font:5vw system-ui}main{width:82%;display:flex;flex-direction:column;gap:4vw}h1{margin:0;font:bold 10vw Georgia}i{display:block;width:100%;height:22vw;border-radius:2vw;background:linear-gradient(145deg,transparent 45%,#879569 45% 65%,#435643 65%),radial-gradient(circle at 28% 42%,#fae3a9 9%,transparent 10%),#e2af81}p{margin:0;font-size:4vw}`;
const split = `body{background:#263f35;color:white}main{display:grid;grid-template-columns:1fr 1fr}i{grid-row:span 2;height:46vw}`;
const centered = `main{align-items:center;text-align:center}i{width:30vw;height:30vw;border-radius:50%}`;
const page = (title: string, more = "") => `<!doctype html><title>${title}</title><style>${style}${more}</style><main><i></i><h1>Out here</h1><p>Find your next trail →</p></main>`;

/** Three alternatives for one made-up screen, with the pictures of the approved mockup. */
export const variantPages = [
  { path: "a-wide/v1", title: "Wide image", html: page("Wide image") },
  { path: "b-split/v1", title: "Split layout", parent: "a-wide/v1", html: page("Split layout", split) },
  { path: "c-centered/v1", title: "Centered", parent: "a-wide/v1", html: page("Centered", centered) },
];
/** The same without a parent, so that each has a card in the flow. */
export const separatePages = variantPages.map(({ parent: _, ...page }) => page);
