import { expect, test } from "vitest";
import { chooseAlternative, describeSettings, fitSettings, InvalidCommandError, pageTweaks, parseCommand, parseTweaks, readTweak, renderTweak, startSettings } from "../src/index.ts";

const rows = {
  id: "rows",
  name: "Rows",
  selected: "roomy",
  alternatives: [{ id: "compact", name: "Compact", set: { "--padding": "6px", "--line": "none" } }, { id: "roomy", name: "Roomy (default)" }],
  sliders: [{ name: "Padding", variable: "--padding", min: 4, max: 30, step: 1, unit: "px", value: 15 }],
};
const [part] = parseTweaks([rows])!;

test("a description is read with its defaults, and a wrong one is refused as a whole", () => {
  expect(part).toMatchObject({ selected: "roomy", alternatives: [{ set: { "--padding": 6, "--line": "none" } }, { set: {} }] });
  expect(parseTweaks(undefined)).toEqual([]);
  expect(parseTweaks([{ id: "a", name: " A\nb ", alternatives: [{ id: "x", name: "X" }] }])).toEqual([{ id: "a", name: "A b", selected: "x", alternatives: [{ id: "x", name: "X", set: {} }], sliders: [] }]);
  // A name that is missing comes from the ID.
  expect(parseTweaks([{ id: "book-rows", alternatives: [{ id: "extra-wide" }], sliders: [{ variable: "--row-padding", min: 1, max: 9, value: 4 }] }])).toMatchObject([{ name: "Book rows", alternatives: [{ name: "Extra wide" }], sliders: [{ name: "Row padding" }] }]);
  const slider = rows.sliders[0]!;
  const withPreset = (set: object) => [{ id: "compact", name: "Compact", set }, rows.alternatives[1]];
  expect(parseTweaks([{ ...rows, alternatives: withPreset({ "--padding": 30 }) }])).toBeDefined();
  const wrong: unknown[] = [
    null,
    "rows",
    [{ id: "rows", name: "Rows" }],
    [{ ...rows, id: "Rows" }],
    [{ ...rows, name: " " }],
    [{ ...rows, selected: "gone" }],
    [{ ...rows, alternatives: [rows.alternatives[1], rows.alternatives[1]] }],
    [{ ...rows, alternatives: withPreset({ "--padding": 90 }) }],
    [{ ...rows, alternatives: withPreset({ "--padding": "wide" }) }],
    [{ ...rows, alternatives: withPreset({ color: "red" }) }],
    [{ ...rows, sliders: [{ ...slider, value: 40 }] }],
    [{ ...rows, sliders: [{ ...slider, step: 0 }] }],
    [{ ...rows, sliders: [{ ...slider, unit: "px;" }] }],
    [{ ...rows, sliders: [slider, slider] }],
    [rows, rows],
    // Two parts that change the same variable.
    [rows, { ...rows, id: "other" }],
  ];
  for (const value of wrong) expect(parseTweaks(value), JSON.stringify(value)).toBeUndefined();
});

test("an alternative moves the sliders that it names, and the page gets both", () => {
  const start = startSettings(part!);
  const page = (settings: typeof start) => pageTweaks([{ part: part!, settings }]);
  expect(page(start)).toEqual({ attributes: { "data-tweak-rows": "roomy" }, variables: { "--padding": "15px" } });
  const compact = chooseAlternative(part!, start, "compact");
  expect(page(compact)).toEqual({ attributes: { "data-tweak-rows": "compact" }, variables: { "--padding": "6px", "--line": "none" } });
  // Fine-tuned after that, the slider counts.
  expect(page({ ...compact, sliders: { "--padding": 9 } }).variables["--padding"]).toBe("9px");
  expect(chooseAlternative(part!, { alternative: "compact", sliders: { "--padding": 9 } }, "roomy").sliders).toEqual({ "--padding": 9 });
});

test("settings follow a part that the agent changed", () => {
  const settings = { alternative: "compact", sliders: { "--padding": 28, "--old": 3 } };
  const [changed] = parseTweaks([{ ...rows, alternatives: [rows.alternatives[1]], sliders: [{ ...rows.sliders[0], max: 20 }, { name: "Size", variable: "--size", min: 1, max: 9, value: 4 }] }])!;
  expect(fitSettings(changed!, settings)).toEqual({ alternative: "roomy", sliders: { "--padding": 20, "--size": 4 } });
  expect(fitSettings(part!, undefined)).toEqual(startSettings(part!));
});

test("a message says what is settled or missed, and can be read back", () => {
  const settings = startSettings(part!);
  const text = renderTweak("commit", part!, settings);
  expect(text).toBe('Commit “Rows” (rows). These settings are final for this version:\n\n- Roomy (default) (data-tweak-rows="roomy")\n- Padding: 15px (--padding)');
  expect(readTweak(text)).toEqual({ action: "commit", name: "Rows", settings: ["Roomy (default)", "Padding: 15px"] });
  expect(readTweak(renderTweak("rethink", part!, settings))).toMatchObject({ action: "rethink", name: "Rows" });
  expect(readTweak(`${text}\n\nand more`)).toBeUndefined();
  expect(readTweak("Commit “Rows” to main")).toBeUndefined();
  expect(describeSettings(part!, settings)).toBe("Roomy (default) · 15 px padding");
});

test("a submitted message can settle one part", () => {
  const commit = { revisionId: "page", part: "rows", settings: { alternative: "roomy", sliders: { "--padding": 15 } } };
  const command = (value: unknown) => ({ type: "message.steer", discussionId: "d", runId: "r", submissionId: "s", text: "x", draft: { text: "", commentIds: [], commit: value } });
  expect(parseCommand(command(commit))).toMatchObject({ draft: { commit } });
  for (const wrong of [null, { ...commit, part: "Rows" }, { ...commit, settings: { alternative: 1, sliders: {} } }, { ...commit, settings: { alternative: null, sliders: { "--padding": "15" } } }, { ...commit, more: 1 }]) {
    expect(() => parseCommand(command(wrong))).toThrow(InvalidCommandError);
  }
});

test("project sizes constrain presets and stale drafts and keep units in the page and feedback", () => {
  const size = { variable: "--size", scale: [4, 8, 12, 16, 24], unit: "px", value: 8 };
  const parse = (scale: unknown, preset = 12) => parseTweaks([{ id: "card", sliders: [{ ...size, scale }], alternatives: [{ id: "large", set: { "--size": preset } }] }]);
  for (const invalid of [[], [8, 8, 12], [12, 8], [4, 12], [8, "10", 12]]) expect(parse(invalid)).toBeUndefined();
  expect(parse(size.scale, 10)).toBeUndefined();
  const part = parse(size.scale)![0]!;
  const settings = chooseAlternative(part, startSettings(part), "large");
  expect(pageTweaks([{ part, settings }]).variables["--size"]).toBe("12px");
  expect(renderTweak("commit", part, settings)).toContain("Size: 12px");
  expect(fitSettings(parse([6, 8, 16], 16)![0]!, settings).sliders["--size"]).toBe(8);
  expect(parseTweaks([{ id: "card", sliders: [{ variable: "--opacity", min: 0, max: 1, value: 0.5 }] }])![0]!.sliders[0]!.step).toBe(0.01);
});
