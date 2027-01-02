function isCheckbox(attribute) {
  if (attribute.name?.name !== "type") return false;
  const value = attribute.value?.expression ?? attribute.value;
  const type = value?.type === "TemplateLiteral" && !value.expressions.length
    ? value.quasis[0].value.cooked
    : value?.value;
  return typeof type === "string" && type.toLowerCase() === "checkbox";
}

/** Primary buttons that submit nothing, by file. Each entry is a part of the button's source. */
export const submitsNothing = {
  "app.tsx": ["Create your first project", "Show projects"],
  "brief/destination.tsx": ["change({ kind: value })"],
  "brief/feature-merge.tsx": ["setIsAsking(true)"],
  "completion/completion-bar.tsx": ["Squash<kbd", "Merge<span>into {name}</span>"],
  "completion/outcome.tsx": ["Check again", "Retry cleanup"],
  "conversation/message-thread.tsx": ["Allow once", "Allow for session"],
  "conversation/pane-button.tsx": ["header-action pane-button"],
  "file-preview.tsx": ["Preview anyway"],
  "handoff/suggestions-panel.tsx": ["Add all"],
  "ideas/idea-editor.tsx": ["Start discussion"],
  "ideas/ideas-view.tsx": ["New idea"],
  "implementation/implementation-view.tsx": ["nameChoice(choice, implementation)"],
  "implementation/process-warning.tsx": ["View {count}"],
  "linked-session/linked-session.tsx": ["Open discussion"],
  "markdown.tsx": ["Open in browser"],
  "runner-setup.tsx": ["Open in browser"],
  "studio/map/map-header.tsx": ["reviewLabel(items)"],
  "session-selection.tsx": ["Close {count} sessions"],
  "studio/studio.tsx": ["Ask for a mockup", "Approve ${label}"],
  "updates/updates-page.tsx": ["Rebuild &amp; Restart"],
};

/** Buttons whose click nobody waits for, although it starts something, by file. Each entry is a part of what the click does. */
export const waitsForNothing = {
  "editors/open-worktree.tsx": ["lookForEditors()"],
  "files/path-tip.tsx": ["copy()"],
  "implementation/approved-brief.tsx": ["copy()"],
  "markdown.tsx": ["copy()"],
  "model-picker.tsx": ["pin(option"],
  "review/local-snapshot.tsx": ["copyText(path)"],
  "runner-settings.tsx": ['select(open ? "" : id)'],
  "studio/comment-chips.tsx": ["comments.reveal(comment)"],
  "studio/comment-layer.tsx": ["control.open(comment)"],
};

const buttons = new Set(["button", "Button", "SubmitButton"]);

const renderer = "/apps/desktop/src/renderer/";

const allowedIn = (list, context) => {
  const path = context.filename.replaceAll("\\", "/");
  return list[path.slice(path.lastIndexOf(renderer) + renderer.length)] ?? [];
};

export default {
  meta: { name: "octave" },
  rules: {
    "no-native-checkbox": {
      create(context) {
        const controls = context.filename.replaceAll("\\", "/").endsWith("/apps/desktop/src/renderer/controls.tsx");
        return {
          JSXOpeningElement(node) {
            if (node.name.name !== "input" || !node.attributes.some(isCheckbox)) return;
            if (controls && context.sourceCode.getAncestors(node).some(parent =>
              parent.type === "FunctionDeclaration" && parent.id?.name === "Checkbox"
            )) return;
            context.report({ node, message: "Use Checkbox from apps/desktop/src/renderer/controls.tsx." });
          },
        };
      },
    },
    "submit-button": {
      create(context) {
        const allowed = allowedIn(submitsNothing, context);
        return {
          JSXElement(node) {
            const { name, attributes } = node.openingElement;
            if (name.name !== "button" && name.name !== "Button") return;
            const className = attributes.find(attribute => attribute.name?.name === "className");
            if (!className || !/(?<![\w.-])primary(?![\w-])/.test(context.sourceCode.getText(className))) return;
            const source = context.sourceCode.getText(node);
            if (allowed.some(part => source.includes(part))) return;
            context.report({ node: node.openingElement, message: "Use SubmitButton from apps/desktop/src/renderer/ui/submit-button.tsx, which adds Cmd+Enter and shows it. If this button submits nothing, add it to submitsNothing in tools/renderer-lint.js." });
          },
        };
      },
    },
    "waiting-button": {
      create(context) {
        const allowed = allowedIn(waitsForNothing, context);
        return {
          JSXOpeningElement(node) {
            if (!buttons.has(node.name.name)) return;
            const click = node.attributes.find(attribute => attribute.name?.name === "onClick");
            const source = click ? context.sourceCode.getText(click) : "";
            if (!/(?<![\w.])void\s/.test(source) || allowed.some(part => source.includes(part))) return;
            context.report({ node, message: "Return the promise to Button from apps/desktop/src/renderer/ui/button.tsx, which then turns off and shows the light until that ends. If nobody waits for this click, add it to waitsForNothing in tools/renderer-lint.js." });
          },
        };
      },
    },
  },
};
