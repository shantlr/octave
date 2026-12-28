interface Node {
  type: string;
  tagName?: string;
  properties?: Record<string, never>;
  children?: Node[];
}

/** Puts everything after the opening paragraph into one `div`. Headings before it stay with it. Without anything after it, there is nothing to fold. */
export const foldPlugin = () => (root: Node) => {
  const children = root.children ?? [];
  const opening = children.findIndex(({ type, tagName = "" }) => type === "element" && !/^h[1-6]$/.test(tagName));
  const rest = children.slice(opening + 1);
  if (opening < 0 || !rest.some(({ type }) => type === "element")) return;
  root.children = [...children.slice(0, opening + 1), { type: "element", tagName: "div", properties: {}, children: rest }];
};
