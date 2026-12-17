import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { type GuidanceLessons, mountPresentationGuidance, type StagedLesson } from "../src/ui/presentation/guidance.ts";

const alias = {
  kind: "heading_alias",
  provider: "Example Listing Co",
  heading: "Space available",
  field: "offeredArea",
  unit: "sq_ft",
} as const;
const lessons: GuidanceLessons = {
  suggestions: [{ body: alias, deals: 2, corrections: 3 }],
  reviews: [
    {
      itemId: crypto.randomUUID(),
      version: 2,
      status: "proposed",
      scope: "shared",
      body: { kind: "presentation_copy", text: "Lead each card with the parking ratio." },
    },
    {
      itemId: crypto.randomUUID(),
      version: 1,
      status: "approved",
      scope: "personal",
      body: alias,
    },
  ],
};

function mount(stage: (lesson: StagedLesson) => Promise<void>, view = lessons) {
  const { window } = new JSDOM();
  const host = window.document.createElement("div");
  mountPresentationGuidance(host, view, stage);
  return { window, host };
}

function until(host: HTMLElement, ready: () => boolean) {
  const view = host.ownerDocument.defaultView;
  assert.ok(view);
  return new Promise<void>((resolve) => {
    if (ready()) return resolve();
    const observer = new view.MutationObserver(() => {
      if (!ready()) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(host, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}

test("a suggested lesson shows its source and scope and stages once on an explicit save", async () => {
  const staged: StagedLesson[] = [];
  const { host } = mount(async (lesson) => {
    staged.push(lesson);
  });
  const suggestion = host.querySelector("[data-suggestion]");
  assert.ok(suggestion);
  assert.match(
    suggestion.textContent ?? "",
    /Read “Space available” from Example Listing Co as offered area \(sq ft\)/,
  );
  assert.match(suggestion.textContent ?? "", /From your accepted corrections on 2 deals \(3 edits\)/);
  const scope = suggestion.querySelector<HTMLSelectElement>('select[name="scope"]');
  const save = suggestion.querySelector("button");
  assert.ok(scope && save);
  assert.equal(scope.value, "personal");
  assert.deepEqual(
    [...scope.options].map(({ textContent }) => textContent),
    ["Personal preference", "Shared standard (needs partner approval)"],
  );
  scope.value = "shared";
  save.click();
  save.click();
  await until(host, () => /Staged for partner approval/.test(suggestion.textContent ?? ""));
  assert.deepEqual(staged, [{ body: alias, scope: "shared" }]);
  assert.equal(save.disabled, true);
  assert.match(suggestion.textContent ?? "", /Staged for partner approval/);
});

test("review rows name version, state and scope", () => {
  const { host } = mount(async () => {});
  const rows = [...host.querySelectorAll("[data-review]")].map((row) => row.textContent);
  assert.deepEqual(rows, [
    "Lead each card with the parking ratio.Shared standard · Version 2 · Waiting for approval",
    "Read “Space available” from Example Listing Co as offered area (sq ft)Personal preference · Version 1 · Approved",
  ]);
});

test("Remember for future presentations stages typed copy guidance in the chosen scope", async () => {
  const staged: StagedLesson[] = [];
  const { window, host } = mount(async (lesson) => {
    staged.push(lesson);
  });
  const form = host.querySelector<HTMLFormElement>("form[data-remember]");
  const text = form?.querySelector<HTMLTextAreaElement>('textarea[name="text"]');
  const scope = form?.querySelector<HTMLSelectElement>('select[name="scope"]');
  assert.ok(form && text && scope);
  assert.equal(text.maxLength, 2400);
  text.value = "  Lead with parking.  ";
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await until(host, () => /Staged for your approval/.test(host.textContent ?? ""));
  assert.deepEqual(staged, [{ body: { kind: "presentation_copy", text: "Lead with parking." }, scope: "personal" }]);
  assert.equal(text.value, "");
  text.value = "   ";
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  assert.equal(staged.length, 1, "blank text is not staged");
});

test("a refused save stays retryable and names the reason", async () => {
  let calls = 0;
  const { host } = mount(async () => {
    calls++;
    throw new Error("Remove client facts before saving this lesson.");
  });
  const save = host.querySelector<HTMLButtonElement>("[data-suggestion] button");
  assert.ok(save);
  const alert = host.querySelector('[role="alert"]');
  save.click();
  await until(host, () => !save.disabled && Boolean(alert?.textContent));
  assert.equal(alert?.textContent, "Remove client facts before saving this lesson.");
  save.click();
  assert.equal(calls, 2);
  await until(host, () => !save.disabled);
});

test("provider text renders as text, never markup", () => {
  const heading = '<img src="x" onerror="alert(1)">';
  const { host } = mount(async () => {}, {
    suggestions: [{ body: { ...alias, heading, provider: "<b>Example</b>" }, deals: 2, corrections: 2 }],
    reviews: [],
  });
  assert.equal(host.querySelector("img, b"), null);
  assert.match(host.textContent ?? "", /<img src="x" onerror="alert\(1\)">/);
  assert.match(host.textContent ?? "", /No reviewed lessons yet/);
});
