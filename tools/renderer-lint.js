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
  "handoff/suggestions-panel.tsx": ["Add all"],
  "ideas/ideas-view.tsx": ["New idea"],
  "implementation/implementation-view.tsx": ["nameChoice(choice, implementation)"],
  "implementation/process-warning.tsx": ["View {count}"],
  "markdown.tsx": ["Open in browser"],
  "runner-setup.tsx": ["Open in browser"],
  "studio/map/map-header.tsx": ["reviewLabel(items)"],
  "session-selection.tsx": ["Close {count} sessions"],
  "studio/studio.tsx": ["Ask for a mockup", "Approve ${label}"],
  "updates/updates-page.tsx": ["Rebuild &amp; Restart"],
};

const renderer = "/apps/desktop/src/renderer/";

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
        const path = context.filename.replaceAll("\\", "/");
        const allowed = submitsNothing[path.slice(path.lastIndexOf(renderer) + renderer.length)] ?? [];
        return {
          JSXElement(node) {
            const { name, attributes } = node.openingElement;
            if (name.name !== "button") return;
            const className = attributes.find(attribute => attribute.name?.name === "className");
            if (!className || !/(?<![\w.-])primary(?![\w-])/.test(context.sourceCode.getText(className))) return;
            const source = context.sourceCode.getText(node);
            if (allowed.some(part => source.includes(part))) return;
            context.report({ node: node.openingElement, message: "Use SubmitButton from apps/desktop/src/renderer/ui/submit-button.tsx, which adds Cmd+Enter and shows it. If this button submits nothing, add it to submitsNothing in tools/renderer-lint.js." });
          },
        };
      },
    },
  },
};
