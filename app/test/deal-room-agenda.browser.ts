import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

test("agenda rendering preserves text, commands, focus, pending state and recoverable suggestions", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${server.origin}/deals?mode=fixture&view=national`);
  await page.locator(".account-card").first().waitFor();
  const result = await page.evaluate(async () => {
    const { mountDealRoomAgenda }: typeof import("../src/ui/deal-room-agenda.tsx") = await import(
      String("/js/ui-agenda.generated.js")
    );
    const host = document.createElement("div");
    document.body.append(host);
    host.innerHTML = "<button></button><aside></aside><div></div>";
    const [button, panel, dock] = host.children;
    if (!(button instanceof HTMLButtonElement && panel instanceof HTMLElement && dock instanceof HTMLElement))
      throw Error("Missing agenda targets");
    const actions: string[] = [];
    const view = mountDealRoomAgenda({ button, panel, dock }, (action) => actions.push(action));
    const props = {
      buttonHidden: false,
      disabled: false,
      review: {
        title: "<Synthetic>",
        index: 0,
        total: 2,
        deal: {
          id: "sample",
          name: "<Sample>",
          context: "Austin",
          reason: "Needs clarity",
          phase: "Research",
          nextStep: "Call broker",
          nextDate: "Not set",
          marketAgent: "Unassigned",
        },
      },
      confirms: [{ id: "proposal", label: "<Suggestion>" }],
      confirmError: null,
    };
    view.render(props);
    const reviewed = panel.querySelector<HTMLButtonElement>("#agendaReviewed");
    if (!reviewed) throw Error("Missing review button");
    reviewed.focus();
    reviewed.click();
    view.render({
      ...props,
      review: { ...props.review, index: 1, deal: { ...props.review.deal, nextStep: "Updated step" } },
    });
    const focused = document.activeElement === reviewed;
    const text = panel.textContent;
    const progress = panel.querySelector<HTMLProgressElement>("#agendaMeter")?.value;
    view.render({ ...props, disabled: true });
    const disabled =
      [
        ...host.querySelectorAll<HTMLButtonElement>(
          "#agendaReviewed,#agendaSkip,#agendaEnd,#agendaClose,[data-confirm]",
        ),
      ].every((node) => node.disabled) && button.disabled;
    view.render({ ...props, review: null, confirms: [], confirmError: "unavailable" });
    const retry = dock.querySelector("[data-confirms-retry]")?.textContent;
    const closed = panel.hidden;
    view.render({ ...props, buttonHidden: true, review: null, confirms: [], confirmError: "denied" });
    const signin = dock.querySelector("a")?.getAttribute("href");
    const hidden = button.hidden;
    view.dispose();
    host.remove();
    return { actions, focused, text, progress, disabled, retry, closed, signin, hidden };
  });
  assert.deepEqual(result.actions, ["reviewed"]);
  assert.equal(result.focused, true);
  assert.match(result.text, /<Sample>.*Austin.*Updated step/s);
  assert.match(result.text, /Assigned market agent.*Unassigned/s);
  assert.equal(result.progress, 1);
  assert.equal(result.disabled, true);
  assert.equal(result.retry, "Retry suggestions");
  assert.equal(result.closed, true);
  assert.equal(result.signin, "/auth/login");
  assert.equal(result.hidden, true);
});
