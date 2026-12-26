import type { Locator, Page } from "@playwright/test";

/** A field that opens a list of options, found by its label. */
export const field = (page: Page | Locator, label: string) => page.getByRole("combobox", { name: label, exact: true });

/** Chooses by the name on screen, or by value where the name comes from an agent and can change. */
export async function choose(page: Page | Locator, label: string, option: string | { value: string }, timeout = 10_000) {
  await field(page, label).click({ timeout });
  const list = page.getByRole("listbox", { name: label, exact: true });
  const target = typeof option === "string" ? list.getByRole("option", { name: option, exact: true }) : list.locator(`[role="option"][data-value=${JSON.stringify(option.value)}]`);
  await target.click({ timeout });
}
