import type { Locator, Page } from "playwright";

/** Opens the deal's Suggested steps: a lone suggestion opens from the attention bar, several through its list. */
export async function openSuggestions(page: Page | Locator) {
  const bar = page.getByRole("region", { name: "Needs attention" });
  await bar.waitFor();
  const count = bar.getByRole("button", { name: /to review$/ });
  if (!(await count.count())) return bar.getByRole("button").click();
  await count.click();
  await page.getByRole("dialog", { name: "To review" }).getByRole("button", { name: "Suggested steps" }).click();
}
