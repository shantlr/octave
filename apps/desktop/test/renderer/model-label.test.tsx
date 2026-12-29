// @vitest-environment jsdom

import type { AgentCatalog, AgentSelection } from "@octave/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { AgentLabel } from "../../src/renderer/agent-choice.tsx";

const levels = [{ id: "high", name: "High" }];
const catalog: AgentCatalog = { backends: [{
  id: "claude-code", name: "Claude Code", kind: "live", availability: { status: "available" }, thinkingLevels: levels, defaults: { modelId: "default", thinkingId: null },
  models: [{ id: "default", name: "Default (recommended)", thinkingLevels: levels }, { id: "haiku", name: "Haiku", thinkingLevels: levels }],
}] };
const label = (agent: Omit<AgentSelection, "backendId">, from = catalog) => renderToStaticMarkup(<AgentLabel catalog={from} agent={{ backendId: "claude-code", ...agent }} />);

test("Claude's default is short in the composer and keeps its thinking level", () => {
  const short = 'Claude<em class="default-badge">Default</em>';
  expect(label({ modelId: "default", thinkingId: null })).toBe(short);
  expect(label({ modelId: "default", thinkingId: "high" })).toBe(`${short} · High`);
  expect(label({ modelId: "default", thinkingId: "high" }, { backends: [] })).toBe(`${short} · high`);
  expect(label({ modelId: "haiku", thinkingId: "high" })).toBe("Claude Code · Haiku · High");
  expect(label({ modelId: null, thinkingId: null })).toBe("Claude Code");
});
