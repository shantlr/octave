import type { AgentSelection } from "@octave/contracts";
import type { Locator, Page } from "@playwright/test";

/** A field that opens a list of options, found by its label. The name of a field without room for its text goes on with the choice. */
export const field = (page: Page | Locator, label: string) => page.getByRole("combobox", { name: new RegExp(`^${label.replace(/[^\w ]/g, "\\$&")}(: .*)?$`) });

/** The list of a model picker, which opens from a field of the same name. */
export const modelPicker = (page: Page | Locator, label: string) => page.locator(".model-picker").and(page.getByRole("dialog", { name: label, exact: true }));

/** Chooses by the name on screen, or by value where the name comes from an agent and can change. */
export async function choose(page: Page | Locator, label: string, option: string | { value: string }, timeout = 10_000) {
  await field(page, label).click({ timeout });
  const list = page.getByRole("listbox", { name: label, exact: true });
  const target = typeof option === "string" ? list.getByRole("option", { name: option, exact: true }) : list.locator(`[role="option"][data-value=${JSON.stringify(option.value)}]`);
  await target.click({ timeout });
}

/** Chooses in a model picker, by the name on screen. */
export async function chooseModel(page: Page | Locator, label: string, model: string) {
  await field(page, label).click();
  await modelPicker(page, label).getByRole("button", { name: model, exact: true }).click();
}

/** Chooses by value, where the names come from an agent and can change. Waits for an agent that is still being asked. */
export async function chooseAgent(page: Page | Locator, label: string, { backendId, modelId, thinkingId }: AgentSelection, timeout = 60_000) {
  await field(page, label).click();
  const list = modelPicker(page, label);
  const model = `[data-model=${JSON.stringify(JSON.stringify([backendId, modelId]))}] .model`;
  await list.locator(`${model}:enabled`).waitFor({ state: "attached", timeout });
  if (!(await list.locator(model).isVisible())) await list.getByText("All models", { exact: true }).click();
  await list.locator(model).click();
  // The thinking level belongs to the model that was saved. The list is closed by now, and hidden elements have no role.
  await page.locator(`.model-picker[aria-label=${JSON.stringify(label)}] ${model}[aria-pressed="true"]`).waitFor({ state: "attached" });
  if (thinkingId) await choose(page, "Thinking level", { value: thinkingId });
}
