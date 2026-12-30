// @vitest-environment jsdom

import type { AgentCatalog, AgentDefault } from "@octave/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ModelLabel } from "../../src/renderer/model-label.tsx";

const levels = [{ id: "high", name: "High" }];
const catalog: AgentCatalog = { backends: [{
  id: "claude-code", name: "Claude Code", kind: "live", availability: { status: "available" }, thinkingLevels: levels, defaults: { modelId: "default", thinkingId: null },
  models: [{ id: "default", name: "Default (recommended)", thinkingLevels: levels }, { id: "haiku", name: "Haiku", thinkingLevels: levels }],
}] };
type Options = Partial<Parameters<typeof ModelLabel>[0]>;
const label = (modelId: string | null, options: Options = {}) => renderToStaticMarkup(<ModelLabel catalog={catalog} agent={{ backendId: "claude-code", modelId, thinkingId: null }} {...options} />);

test("Claude's default is short, and its badge steps aside for another one", () => {
  expect(label("default")).toBe('Claude<em class="default-badge">Default</em>');
  expect(label(null)).toBe('Claude<em class="default-badge">Default</em>');
  expect(label("default", { hasBadge: true })).toBe("Claude");
  expect(label("haiku")).toBe("Haiku");
});

test("a choice that is gone stays on the button, with the reason where nothing else says it", () => {
  const off: AgentCatalog = { backends: [{ ...catalog.backends[0]!, isOff: true }] };
  expect(label("old")).toBe("old");
  expect(label("old", { showsNote: true })).toBe("old (no longer offered)");
  expect(label("haiku", { catalog: off, showsNote: true })).toBe("Haiku (turned off)");
  const none: AgentDefault = null;
  expect(label(null, { agent: none })).toBe("Choose model");
  expect(label(null, { agent: none, none: "Ask each time" })).toBe("Ask each time");
});
