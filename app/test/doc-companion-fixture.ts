import type { Page } from "playwright";

type Conversation = { id: string; title: string; created_at: string };

/** Bookkeeping reads for a ready Doc panel. A test that sends a turn must arrange that response separately. */
export async function docCompanionReads(page: Page, conversations: Conversation[] = []) {
  await page.route("**/api/engine/doc/conversations", (route) =>
    route.fulfill({ json: { conversations, next_before: null } }),
  );
  await page.route("**/api/engine/doc/link", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/api/engine/doc/workflows", (route) => route.fulfill({ json: { workflows: [] } }));
  await page.route("**/api/engine/doc/shares", (route) => route.fulfill({ json: { shares: [] } }));
  await page.route("**/api/engine/doc/watches*", (route) => route.fulfill({ json: { items: [], choices: [] } }));
}
