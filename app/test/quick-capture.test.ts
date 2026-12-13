import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { CaptureHost } from "../src/ui/quick-capture.ts";
import { capturePanel, createCaptureHost } from "../src/ui/quick-capture.ts";

const twins = {
  parties: ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"].map((id, index) => ({
    id,
    kind: "company" as const,
    name: "Twin Example Clinic",
    city: index ? "Example City" : null,
    lead_id: null,
    roles: ["client" as const],
    deals: [],
  })),
  deals: [],
};

function mount(overrides: Partial<CaptureHost> = {}) {
  const { window } = new JSDOM("<!doctype html><body></body>");
  const { document } = window;
  const saved: unknown[] = [];
  const host: CaptureHost = {
    active: () => null,
    find: async () => twins,
    save: async (plan) => {
      saved.push(plan.body);
      return { next_step_id: "33333333-3333-4333-8333-333333333333", change_id: 7 };
    },
    undo: async () => "undone",
    openCriticalDate: () => false,
    ...overrides,
  };
  const panel = capturePanel(document, host, () => {});
  document.body.append(panel);
  const field = <T extends Element>(selector: string) => {
    const found = panel.querySelector<T>(selector);
    assert.ok(found, selector);
    return found;
  };
  const type = (about: string, words: string) => {
    field<HTMLInputElement>("input").value = about;
    field<HTMLTextAreaElement>("textarea").value = words;
    panel.querySelector("form")?.dispatchEvent(new window.Event("submit", { cancelable: true }));
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const button = (label: string) =>
    [...panel.querySelectorAll("button")].find((control) => control.textContent === label);
  return { panel, saved, type, settle, button, field, window };
}

test("two records with one name need the partner's own choice before anything saves", async () => {
  const { saved, type, settle, button, panel, window } = mount();
  type("Twin Example Clinic", "Task: Send the example brochure");
  await settle();
  const save = button("Save");
  assert.ok(save?.disabled);
  assert.equal(panel.querySelectorAll("input[type=radio]").length, 2);
  panel.querySelectorAll<HTMLInputElement>("input[type=radio]")[1]?.dispatchEvent(new window.Event("change"));
  assert.equal(save.disabled, false);
  save.click();
  await settle();
  assert.deepEqual(saved, [{ what: "Send the example brochure", party_id: twins.parties[1]?.id }]);
});

test("a private reminder is kept private unless the partner files it", async () => {
  const one = { ...twins, parties: twins.parties.slice(0, 1) };
  const { saved, type, settle, button, panel, window } = mount({ find: async () => one });
  type("Twin Example Clinic", "Private: renew my example permit");
  await settle();
  button("Save")?.click();
  await settle();
  assert.deepEqual(saved, []);
  assert.match(panel.textContent ?? "", /Kept private/);
  const again = mount({ find: async () => one });
  again.type("Twin Example Clinic", "Private: renew my example permit");
  await again.settle();
  const file = [...again.panel.querySelectorAll("label")].find((label) => label.textContent === "File on the record");
  assert.ok(file);
  file.click();
  again.button("Save")?.click();
  await again.settle();
  assert.deepEqual(again.saved, [{ what: "renew my example permit", party_id: twins.parties[0]?.id }]);
  assert.ok(window);
});

test("Undo that meets a newer edit leaves the edit alone and says so", async () => {
  const one = { ...twins, parties: twins.parties.slice(0, 1) };
  const { type, settle, button, panel } = mount({ find: async () => one, undo: async () => "changed" });
  type("Twin Example Clinic", "1. Call the example lender");
  await settle();
  button("Save")?.click();
  await settle();
  button("Undo")?.click();
  await settle();
  assert.match(panel.textContent ?? "", /edited this since/);
});

test("a second task on a record that already has an open step is reported, not lost", async () => {
  const one = { ...twins, parties: twins.parties.slice(0, 1) };
  const attempts: string[] = [];
  const { type, settle, button, panel } = mount({
    find: async () => one,
    save: async (plan) => {
      assert.equal(plan.route, "next-steps");
      attempts.push(plan.body.what);
      return attempts.length === 2 ? "open-step" : {};
    },
  });
  type("Twin Example Clinic", "1. Call the example lender\n2. Send the lease draft");
  await settle();
  button("Save")?.click();
  await settle();
  assert.match(panel.textContent ?? "", /already have an open step/);
  button("Save")?.click();
  await settle();
  assert.deepEqual(attempts, ["Call the example lender", "Send the lease draft", "Send the lease draft"]);
  assert.doesNotMatch(panel.textContent ?? "", /already have an open step/);
});

test("a partial save retries only the repeating task after the partner adds its due date", async () => {
  const { type, settle, button, panel, saved, field } = mount({
    find: async () => ({ ...twins, parties: twins.parties.slice(0, 1) }),
  });
  type("Twin Example Clinic", "Note: Sent the brochure\nTask: Call weekly");
  await settle();
  const save = button("Save");
  assert.ok(save);
  save.click();
  await settle();
  assert.equal(saved.length, 1);
  assert.match(panel.textContent ?? "", /Add a due date/);
  assert.equal(save.disabled, false);
  button("Review")?.click();
  await settle();
  const note = field<HTMLInputElement>('[aria-label="Save note"]');
  assert.ok(note.disabled && !note.checked);
  field<HTMLInputElement>('input[type="date"]').value = "2031-02-03";
  save.click();
  await settle();
  assert.deepEqual(saved, [
    { kind: "note", summary: "Sent the brochure", about: [{ party_id: twins.parties[0]?.id }] },
    { what: "Call weekly", party_id: twins.parties[0]?.id, repeat_cadence: "every_week", due_on: "2031-02-03" },
  ]);
  assert.doesNotMatch(panel.textContent ?? "", /Add a due date/);
  assert.ok(save.disabled);
});

test("capture reports lookup, save and undo failures without logging private text", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const fail = async () => {
    throw new TypeError("Example private dictation");
  };
  const lookup = mount({ find: fail });
  lookup.type("Twin Example Clinic", "Note: Example private dictation");
  await lookup.settle();
  assert.match(lookup.panel.textContent ?? "", /Could not look up/);

  const { type, settle, button, panel } = mount({
    find: async () => ({ ...twins, parties: twins.parties.slice(0, 1) }),
    save: async (plan) => (plan.route === "activities" ? fail() : { next_step_id: "step", change_id: 7 }),
    undo: fail,
  });
  type("Twin Example Clinic", "Note: Example private dictation\nTask: Call the example lender");
  await settle();
  button("Save")?.click();
  await settle();
  assert.match(panel.textContent ?? "", /Could not save.*Saved\./);
  button("Undo")?.click();
  await settle();
  assert.match(panel.textContent ?? "", /Could not undo/);
  assert.deepEqual(
    warn.mock.calls.map(({ arguments: args }) => args),
    [
      ["Could not look up a Quick Add record.", { name: "TypeError" }],
      ["Could not save a Quick Add item.", { name: "TypeError" }],
      ["Could not undo a Quick Add item.", { name: "TypeError" }],
    ],
  );
});

test("the host posts steps and notes to their routes and maps an Engine version conflict to changed", async () => {
  const posts: [string, string, object][] = [];
  const host = createCaptureHost({
    active: () => null,
    openCriticalDate: () => false,
    find: async () => ({}),
    post: async (path, receipt, body) => {
      posts.push([path, receipt, body]);
      if ("what" in body && body.what === "Again") return { ok: false, error: "open_step_exists" };
      return path.endsWith("/end")
        ? { ok: false, error: "version_conflict" }
        : { ok: true, data: { next_step_id: "step", change_id: 4, activity_id: "note" } };
    },
  });
  assert.deepEqual(await host.save({ route: "next-steps", body: { what: "Call", deal_id: "deal" } }), {
    next_step_id: "step",
    change_id: 4,
  });
  await host.save({ route: "activities", body: { kind: "note", summary: "Hi", about: [{ deal_id: "deal" }] } });
  assert.equal(
    await host.undo({ path: "next-steps/step/end", body: { resolution: "cancelled", reason: "x", base_version: 4 } }),
    "changed",
  );
  assert.deepEqual(
    posts.map(([path, receipt]) => [path, receipt]),
    [
      ["/api/engine/next-steps", "next_step_id"],
      ["/api/engine/activities", "activity_id"],
      ["/api/engine/next-steps/step/end", "next_step_id"],
    ],
  );
});
