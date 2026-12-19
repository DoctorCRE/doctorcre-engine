import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { ownedServer } from "../../test/fixture-probe.ts";

test("the deal workspace pairs the ordinary action with its own date", async ({ page }) => {
  const server = await ownedServer();
  try {
    const seed = JSON.parse(await readFile(new URL("../../data/board-seed.json", import.meta.url), "utf8"));
    const what = "Confirm the sample layout";
    const ordinaryDay = "2031-05-08";
    const unrelatedDay = "2031-05-13";
    const deal = seed.deals.find((row: { id: string }) => row.id === "d14");
    Object.assign(deal, {
      next_step: what,
      next_date: unrelatedDay,
      items: [],
      email_actions: [
        { id: "example-ordinary", owner: "joe", description: what, status: "open", due_on: ordinaryDay },
        {
          id: "example-resolved",
          owner: "joe",
          description: "Fixture hidden text",
          status: "done",
          due_on: unrelatedDay,
        },
      ],
    });
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === server.url ? route.continue() : route.abort(),
    );
    await page.route("**/data/board-seed.json", (route) => route.fulfill({ json: seed }));
    await page.clock.install({ time: new Date("2031-05-06T17:00:00Z") });
    await page.goto(`${server.url}/deals`);
    const card = page.locator('.kanban-column [data-id="d14"] .card-open');
    await expect(card).toBeVisible();
    await page.evaluate(
      async ({ what, ordinaryDay }) => {
        const pipelineUrl = "/js/ui-pipeline.generated.js";
        const { state } = await import(pipelineUrl);
        const read = state.client.getDeal.bind(state.client);
        state.client.getDeal = async (id: string) => {
          const detail = await read(id);
          return id !== "d14"
            ? detail
            : {
                ...detail,
                email_follow_ups: [],
                next_actions: [
                  { id: "example-ordinary", owner: "joe", description: what, status: "open", due_on: ordinaryDay },
                ],
              };
        };
      },
      { what, ordinaryDay },
    );
    await card.click();
    const snapshot = page.getByRole("region", { name: "Deal snapshot" });
    await expect(snapshot.getByText(what, { exact: true })).toBeVisible();
    await expect(snapshot.locator(`time[datetime="${ordinaryDay}"]`)).toHaveCount(1);
    await expect(snapshot.locator(`time[datetime="${unrelatedDay}"]`)).toHaveCount(0);
    await expect(snapshot.getByText("Fixture hidden text")).toHaveCount(0);
  } finally {
    await server.stop();
  }
});
