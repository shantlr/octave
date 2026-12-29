function isCheckbox(attribute) {
  if (attribute.name?.name !== "type") return false;
  const value = attribute.value?.expression ?? attribute.value;
  const type = value?.type === "TemplateLiteral" && !value.expressions.length
    ? value.quasis[0].value.cooked
    : value?.value;
  return typeof type === "string" && type.toLowerCase() === "checkbox";
}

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
  },
};
