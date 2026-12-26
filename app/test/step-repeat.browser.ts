import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";
import { directoryFixture, vendorRoster } from "./fixtures/vendor-directory.synthetic.ts";
import { detail, emptyQuietFollowUps, id, lead, workspace } from "./leads-workspace-fixture.ts";

const dealId = "00000000-0000-4000-8000-000000000301";
const directoryId = "00000000-0000-4000-8000-000000000001";
const stepId = "00000000-0000-4000-8000-000000000302";
const successorId = "00000000-0000-4000-8000-000000000303";
const leadRow = lead(1);
const due = "2026-11-25";
const later = "2027-11-25";
const cadence = [
  ["every_week", "Every week"],
  ["every_2_weeks", "Every 2 weeks"],
  ["every_month", "Every month"],
  ["every_quarter", "Every quarter"],
  ["every_year", "Every year"],
] as const;
type Step = { id: string; what: string; due_on: string | null; repeat_cadence: string | null; change_id: number };
const stepAnswer = ({ id, what, due_on, repeat_cadence, change_id }: Step, party: string) => ({
  id,
  what,
  party: { id: party, name: "Demo Dental" },
  due: due_on,
  status: "open",
  cadence: repeat_cadence,
  change_id,
});
const assets = appAssetSnapshot();
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };

for (const [width, height] of [
  [1440, 900],
  [820, 1180],
  [390, 844],
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`Repeat step editors and direct Undo at ${width}x${height} in ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const touch = width < 1024;
      const page = await browser.newPage({
        viewport: { width, height },
        hasTouch: touch,
        isMobile: touch,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(5000);
      await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.addInitScript(() => {
        const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
        Object.defineProperty(Element.prototype, "innerHTML", {
          ...descriptor,
          set(this: Element, value: string) {
            if (this.hasAttribute("data-party-step")) throw new TypeError("Party steps require DOM nodes");
            descriptor?.set?.call(this, value);
          },
        });
      });
      const assetMap = await assets;
      for (const screen of ["deals", "leads", "clients", "vendors"] as const) {
        await t.test(screen, async (t) => {
          const party = screen === "leads" ? id(101) : directoryId;
          const target = screen === "deals" ? { deal_id: dealId } : { party_id: party };
          const url =
            screen === "deals"
              ? `/deals?deal=${dealId}`
              : screen === "leads"
                ? `/leads?lead=${leadRow.id}`
                : `/${screen}?record=${directoryId}`;
          let current: Step | null = null;
          let done: Step | null = null;
          let linkedCall = false;
          let change = 3;
          const writes: [string, Record<string, unknown>][] = [];
          const base = "/api/engine/next-steps";
          const exact = `${base}/${stepId}`;
          const deal = () => ({
            id: dealId,
            deal_id: dealId,
            name: "Sample Dental Lease",
            phase: "Negotiation",
            owner: "joe",
            seen: 4,
            kind: "lease",
            next_deal_saves: true,
            critical_dates: [],
            vendors: [],
            correspondence: [],
            documents: [],
            email_follow_ups: [],
            activities: done
              ? [
                  {
                    id: successorId,
                    kind: "note",
                    occurred_at: "2026-11-25T17:00:00Z",
                    summary: `Next repeating step due ${later}: Call the sample office`,
                  },
                ]
              : [],
            next_actions: [current && { ...current, status: "open" }, done && { ...done, status: "done" }].flatMap(
              (step) =>
                step
                  ? [{ ...step, description: step.what, owner: "joe", ...(linkedCall && { set_from: "call" }) }]
                  : [],
            ),
          });
          const engine = async (request: Request) => {
            const path = new URL(request.url).pathname;
            if (path === "/auth/session") return Response.json(session);
            if (path.startsWith(base) && request.method === "POST") {
              const { idempotency_key: key, ...fields } = await request.json();
              assert.match(key, /^[a-f0-9-]{36}$/i);
              writes.push([path, fields]);
              if (path === `${exact}/end` && current) {
                done = { ...current, change_id: ++change };
                if (current.repeat_cadence) {
                  current = { ...current, id: successorId, due_on: later, change_id: ++change };
                  return Response.json({
                    next_step_id: stepId,
                    status: "done",
                    change_id: done.change_id,
                    successor: { next_step_id: successorId, due_on: later, activity_id: successorId },
                  });
                }
                current = null;
                return Response.json({
                  next_step_id: stepId,
                  status: "done",
                  change_id: done.change_id,
                });
              }
              if (path === `${exact}/reopen` && done) {
                current = { ...done, change_id: ++change };
                done = null;
                return Response.json({ next_step_id: stepId, status: "open" });
              }
              if (path === base || path === `${exact}/changes`) {
                current = {
                  id: stepId,
                  what: fields.what ?? current?.what,
                  due_on: fields.due_on ?? current?.due_on,
                  repeat_cadence: fields.repeat_cadence,
                  change_id: ++change,
                };
                return Response.json({ next_step_id: stepId, change_id: current.change_id });
              }
            }
            if (path === "/api/engine/deals")
              return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal()] });
            if (path === `/api/engine/deals/${dealId}`) return Response.json(deal());
            if (path === "/api/engine/leads") return Response.json({ ...workspace(), detail: detail(leadRow) });
            if (path === "/api/engine/quiet-follow-ups") return Response.json(emptyQuietFollowUps());
            if (path === "/api/engine/home/inbox")
              return Response.json({
                ok: true,
                schema_version: "home-inbox.v5",
                truncated: false,
                limit: 1000,
                working_collapsed: true,
                items: current
                  ? [
                      {
                        item_id: `next_action:${current.id}`,
                        source_type: "next_action",
                        source_state: "needs_attention",
                        ...(screen === "vendors" && current.repeat_cadence === "every_week"
                          ? {
                              open_url: `/deals?deal=${dealId}&focus=next-step&step=${id(80)}`,
                              action_id: id(80),
                              covers: [{ action_id: id(80) }, { action_id: current.id }],
                            }
                          : {
                              open_url: `/relationships?node=party:${party}&step=${current.id}`,
                              action_id: current.id,
                            }),
                        action_version: current.change_id,
                      },
                    ]
                  : [],
              });
            if (current && path === `/api/engine/next-steps/${current.id}`)
              return Response.json(stepAnswer(current, party));
            return Response.json({ error: "not_found" }, { status: 404 });
          };
          const server = await startWorkerFixture({
            assets: assetMap,
            env: {
              PARTNER_SIGN_IN: "engine",
              WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
              GIT_SHA: "0".repeat(40),
              ENGINE_ROUTING: { get: async () => "on" },
              PARTNER_APP: { fetch: engine },
            },
          });
          t.after(() => server.close());
          await page.route("**/*", (route) =>
            route.request().url().startsWith(server.origin) ? route.continue() : route.abort(),
          );
          if (screen === "clients" || screen === "vendors") {
            const now = Date.parse("2026-11-25T17:00:00Z");
            const roster = vendorRoster();
            await page.route("**/api/v1/business/**", (route) =>
              route.fulfill({ json: directoryFixture(route.request().url(), { now, roster }) }),
            );
          }
          const failed: string[] = [];
          const watchResponse = (response: import("playwright").Response) => {
            if (response.status() >= 400) failed.push(`${response.status()} ${new URL(response.url()).pathname}`);
          };
          page.on("response", watchResponse);
          const recordUrl = `${server.origin}${url}&mode=live`;
          try {
            const navigation = await page.goto(recordUrl);
            assert.equal(navigation?.status(), 200);
            // A deal edits its step in the Log update dialog and shows it in the Command Center.
            const panel =
              screen === "deals"
                ? page.getByRole("dialog", { name: "Log update" })
                : page.locator(screen === "leads" ? "#leadDetail" : "#recordPanel");
            const shown = screen === "deals" ? page.locator(".dcc") : panel;
            const openEditor = async () => {
              if (screen === "deals" && !(await panel.isVisible()))
                await page.getByRole("button", { name: "Add note", exact: true }).click();
            };
            if (screen === "leads") await panel.getByRole("heading", { name: "Dr. Example 1" }).waitFor();
            if (screen === "clients" || screen === "vendors")
              await panel
                .getByRole("heading", { name: screen === "clients" ? "Demo Practice 01" : "Demo Partner 01" })
                .waitFor();
            await openEditor();
            const addStep = panel.getByText("Add step", { exact: true });
            if (screen === "clients" || screen === "vendors") {
              await expect(addStep).toHaveCSS("display", "list-item");
              await expect(addStep).toHaveCSS("list-style-type", "disclosure-closed");
              if (touch) {
                await addStep.scrollIntoViewIfNeeded();
                assert.ok(((await addStep.boundingBox())?.height ?? 0) >= 44);
              }
            }
            await addStep.click();
            const repeat = panel.getByLabel("Repeat", { exact: true });
            if (screen === "deals")
              assert.ok(
                await repeat.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius) > 0),
                "the Deal Repeat menu uses a styled field",
              );
            if (screen !== "deals") {
              assert.match(await repeat.locator("..").evaluate((el) => getComputedStyle(el).display), /^(grid|flex)$/);
              for (const label of ["Your next step", "Next date", "Repeat"]) {
                const field = panel.getByLabel(label, { exact: true });
                const layout = await field.evaluate((el) => {
                  if (
                    !(
                      el instanceof HTMLInputElement ||
                      el instanceof HTMLSelectElement ||
                      el instanceof HTMLTextAreaElement
                    )
                  )
                    throw Error("Expected a step field");
                  const text = el.labels?.[0]?.firstChild;
                  if (!text) throw Error("Missing field label text");
                  const range = document.createRange();
                  range.selectNodeContents(text);
                  const box = el.getBoundingClientRect();
                  return {
                    gap: box.top - range.getBoundingClientRect().bottom,
                    height: box.height,
                    radius: parseFloat(getComputedStyle(el).borderTopLeftRadius),
                  };
                });
                assert.ok(layout.gap >= 2, `${label} sits above its field`);
                assert.ok(layout.radius > 0, `${label} has a styled field`);
                if (touch) assert.ok(layout.height >= 44, `${label} has a full touch target`);
              }
              assert.equal(await repeat.getAttribute("id"), `party-repeat-${party}`);
              assert.equal(
                await panel.getByLabel("Your next step", { exact: true }).getAttribute("maxlength"),
                "10000",
              );
            }
            assert.deepEqual(await repeat.locator("option").allTextContents(), [
              "Does not repeat",
              ...cadence.map(([, label]) => label),
            ]);
            assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
            await panel.getByLabel("Your next step", { exact: true }).fill("Call the sample office");
            await repeat.selectOption("every_week");
            await panel.getByRole("button", { name: "Save next step" }).click();
            await panel.getByText("Choose a due date for a repeating step.").waitFor();
            assert.equal(writes.length, 0);
            await panel.getByLabel("Next date", { exact: true }).fill(due);
            await panel.getByRole("button", { name: "Save next step" }).click();
            for (const [index, [value, label]] of cadence.entries()) {
              if (index > 0) {
                await panel.getByText("Edit step", { exact: true }).click();
                assert.equal(await repeat.inputValue(), cadence[index - 1]?.[0]);
                await repeat.selectOption(value);
                await panel.getByRole("button", { name: "Save next step" }).click();
              }
              await shown.getByText(`Repeats · ${label}`, { exact: true }).waitFor();
              const box = await shown.getByText(`Repeats · ${label}`, { exact: true }).boundingBox();
              assert.ok(box && box.x >= 0 && box.x + box.width <= width);
              const [path, payload] = writes[index] ?? [];
              assert.equal(path, index === 0 ? base : `${exact}/changes`);
              assert.equal(payload?.repeat_cadence, value);
              if (index === 0) {
                assert.equal(payload?.what, "Call the sample office");
                assert.equal(payload?.due_on, due);
                assert.equal(payload?.[screen === "deals" ? "deal_id" : "party_id"], Object.values(target)[0]);
              } else assert.equal(payload?.seen_change_id, 3 + index);
            }

            await page.goto(recordUrl);
            await shown.getByText("Repeats · Every year", { exact: true }).waitFor();
            await shown.getByRole("button", { name: screen === "deals" ? "Mark done" : "Done", exact: true }).click();
            await shown.getByText("Repeats · Every year", { exact: true }).waitFor();
            if (screen === "deals") await page.getByText("Repeating step marked done.", { exact: true }).waitFor();
            else await panel.locator(`time[datetime="${later}"]`).waitFor();
            assert.deepEqual(writes.at(-1), [`${exact}/end`, { resolution: "done", base_version: 8 }]);
            if (screen === "deals") {
              await page.getByRole("button", { name: "All activity", exact: true }).click();
              const activity = page.getByRole("dialog", { name: "Activity" });
              await activity.getByRole("button", { name: "Notes", exact: true }).click();
              const note = activity.getByText(`Next repeating step due ${later}: Call the sample office`, {
                exact: true,
              });
              await note.waitFor();
              assert.equal(await note.count(), 1);
              await activity.getByRole("button", { name: "Close", exact: true }).click();
            }
            await page.getByRole("button", { name: "Undo", exact: true }).click();
            if (screen === "deals") await expect.poll(() => writes.at(-1)?.[0]).toBe(`${exact}/reopen`);
            else await panel.locator(`time[datetime="${due}"]`).waitFor();
            assert.deepEqual(writes.at(-1), [`${exact}/reopen`, { base_version: 9 }]);
            await openEditor();
            await panel.getByText("Edit step", { exact: true }).click();
            await repeat.selectOption("");
            await panel.getByRole("button", { name: "Save next step" }).click();
            await shown.getByText("Repeats · Every year", { exact: true }).waitFor({ state: "hidden" });
            assert.equal(writes.at(-1)?.[1].repeat_cadence, null);
            if (screen === "deals") {
              linkedCall = true;
              await page.goto(recordUrl);
              await openEditor();
              await panel.getByText("Edit step", { exact: true }).click();
              assert.equal(await repeat.isVisible(), false);
            } else {
              await panel.getByRole("button", { name: "Done", exact: true }).click();
              await panel.locator("[data-step-summary]").waitFor({ state: "hidden" });
              await expect(panel.getByRole("button", { name: "Done", exact: true })).toBeHidden();
              const undoButton = panel.getByRole("button", { name: "Undo", exact: true });
              await undoButton.waitFor({ state: "visible" });
              assert.deepEqual(writes.at(-1), [`${exact}/end`, { resolution: "done", base_version: 12 }]);
              await undoButton.click();
              await panel.locator(`time[datetime="${due}"]`).waitFor({ state: "visible" });
              await panel.getByText("Call the sample office", { exact: true }).waitFor();
              await panel.getByText("Step reopened.", { exact: true }).waitFor();
              await expect(undoButton).toBeHidden();
              assert.deepEqual(writes.at(-1), [`${exact}/reopen`, { base_version: 13 }]);
            }
          } catch (error) {
            throw new Error(
              `${(await page.locator("body").textContent())?.trim().slice(0, 1000)}\n${failed.join("\n")}`,
              {
                cause: error,
              },
            );
          } finally {
            page.off("response", watchResponse);
            await page.unrouteAll({ behavior: "wait" });
          }
        });
      }
    });

test("Ordinary party step Undo retries on unknown outcome, clears on 409 conflict, and clears on new step", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
  const assetMap = await assets;
  const party = directoryId;
  const base = "/api/engine/next-steps";
  const exact = `${base}/${stepId}`;
  const replacementId = "00000000-0000-4000-8000-000000000304";
  let current: Step | null = {
    id: stepId,
    what: "Confirm suite tour",
    due_on: due,
    repeat_cadence: null,
    change_id: 4,
  };
  let done: Step | null = null;
  let change = 4;
  let nextReopenStatus: 200 | 409 | 500 = 500;
  const reopenCalls: { key: string; base_version: unknown }[] = [];

  const engine = async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === "/auth/session") return Response.json(session);
    if (path.startsWith(base) && request.method === "POST") {
      const { idempotency_key: key, ...fields } = await request.json();
      assert.match(key, /^[a-f0-9-]{36}$/i);
      if (path === `${exact}/end` && current) {
        done = { ...current, change_id: ++change };
        current = null;
        return Response.json({ next_step_id: stepId, status: "done", change_id: done.change_id });
      }
      if (path === `${exact}/reopen`) {
        reopenCalls.push({ key, base_version: fields.base_version });
        const status = nextReopenStatus;
        nextReopenStatus = 200;
        if (status === 500) return Response.json({ error: "temporary_error" }, { status: 500 });
        if (status === 409) {
          current = done ? { ...done, change_id: ++change } : current;
          done = null;
          return Response.json({ error: "version_conflict" }, { status: 409 });
        }
        assert.ok(done);
        current = { ...done, change_id: ++change };
        done = null;
        return Response.json({ next_step_id: stepId, status: "open" });
      }
      if (path === base) {
        current = {
          id: replacementId,
          what: fields.what,
          due_on: fields.due_on ?? null,
          repeat_cadence: fields.repeat_cadence ?? null,
          change_id: ++change,
        };
        return Response.json({ next_step_id: replacementId, change_id: current.change_id });
      }
    }
    if (path === "/api/engine/home/inbox")
      return Response.json({
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        items: current
          ? [
              {
                item_id: `next_action:${current.id}`,
                source_type: "next_action",
                source_state: "needs_attention",
                open_url: `/relationships?node=party:${party}&step=${current.id}`,
                action_id: current.id,
                action_version: current.change_id,
              },
            ]
          : [],
      });
    if (current && path === `/api/engine/next-steps/${current.id}`) return Response.json(stepAnswer(current, party));
    return Response.json({ error: "not_found" }, { status: 404 });
  };

  const server = await startWorkerFixture({
    assets: assetMap,
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      GIT_SHA: "0".repeat(40),
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: { fetch: engine },
    },
  });
  t.after(() => server.close());
  await page.route("**/*", (route) =>
    route.request().url().startsWith(server.origin) ? route.continue() : route.abort(),
  );
  const now = Date.parse("2026-11-25T17:00:00Z");
  const roster = vendorRoster();
  await page.route("**/api/v1/business/**", (route) =>
    route.fulfill({ json: directoryFixture(route.request().url(), { now, roster }) }),
  );
  try {
    const navigation = await page.goto(`${server.origin}/clients?record=${directoryId}&mode=live`);
    assert.equal(navigation?.status(), 200);
    const panel = page.locator("#recordPanel");
    await panel.getByText("Confirm suite tour", { exact: true }).waitFor();

    const doneButton = panel.locator("[data-step-done]");
    const undoButton = panel.locator("[data-step-undo]");
    const summary = panel.locator("[data-step-summary]");

    await doneButton.click();
    await summary.waitFor({ state: "hidden" });
    await expect(doneButton).toBeHidden();
    await expect(undoButton).toBeVisible();
    await expect(undoButton).toHaveText("Undo");

    await undoButton.click();
    await panel.getByText("Could not confirm this save. Check outcome.", { exact: true }).waitFor();
    await expect(undoButton).toBeVisible();
    await expect(undoButton).toHaveText("Check outcome");

    await undoButton.click();
    await summary.waitFor({ state: "visible" });
    await panel.getByText("Step reopened.", { exact: true }).waitFor();
    await expect(undoButton).toBeHidden();
    assert.equal(reopenCalls.length, 2);
    assert.equal(reopenCalls[0]?.key, reopenCalls[1]?.key);
    assert.equal(reopenCalls[0]?.base_version, 5);
    assert.equal(reopenCalls[1]?.base_version, 5);

    nextReopenStatus = 409;
    await doneButton.click();
    await summary.waitFor({ state: "hidden" });
    await expect(undoButton).toBeVisible();
    await undoButton.click();
    await panel.getByText("This step changed. Review the latest step.", { exact: true }).waitFor();
    await summary.waitFor({ state: "visible" });
    await expect(undoButton).toBeHidden();
    assert.equal(reopenCalls[2]?.base_version, 7);

    await doneButton.click();
    await summary.waitFor({ state: "hidden" });
    await expect(undoButton).toBeVisible();
    await panel.getByText("Add step", { exact: true }).click();
    await panel.getByLabel("Your next step", { exact: true }).fill("Follow up on signage");
    await panel.getByRole("button", { name: "Save next step" }).click();
    await panel.getByText("Follow up on signage", { exact: true }).waitFor();
    await expect(undoButton).toBeHidden();
  } finally {
    await page.unrouteAll({ behavior: "wait" });
  }
});
