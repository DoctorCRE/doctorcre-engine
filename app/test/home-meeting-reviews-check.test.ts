import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { type DOMWindow, JSDOM } from "jsdom";
import { loadFixtureClient, type MeetingActivity, moduleExports, required } from "./home-check-support.ts";

type BoardAnswer = {
  board_id: string;
  question_id: string;
  base_version: number;
  answer_text: string;
  idempotency_key: string;
};
type MeetingClient = {
  logActivity(args: MeetingActivity & { calendar_event_key: string }): Promise<unknown>;
  answerBoardQuestion(args: BoardAnswer): Promise<unknown>;
};
const { meetingReviews, mountHomeMeetingReviews } = moduleExports<{
  meetingReviews(calendar: unknown): { key: string }[];
  mountHomeMeetingReviews(options: {
    document: Document;
    host: HTMLElement;
    client?: MeetingClient;
    engine?: boolean;
    onAnswer?(): void;
  }): {
    update(view: { calendar: unknown; deals: typeof deals; actor: string; signedOut: boolean }): void;
    dispose(): void;
  };
}>(await import(import.meta.resolve("../src/ui/js/home-meeting-reviews.ts")), {
  meetingReviews: "function",
  mountHomeMeetingReviews: "function",
});

const { createFixtureClient } = await loadFixtureClient();

const review = {
  key: "a1b2c3d4e5f60718",
  title: "Demo site tour",
  start: "2026-10-27T19:00:00+00:00",
  end: "2026-10-27T20:00:00+00:00",
  state: "needs_review",
  prompt: "Confirm whether this meeting happened.",
};
const calendar = { state: "partial", items: [], notes: [], follow_up_reviews: [review] };
const deals = [
  { id: "demo-other", name: "Demo other deal", owner: "dell" },
  { id: "demo-deal", name: "Demo deal", owner: "joe" },
];
const ready = { calendar, deals, actor: "joe", signedOut: false };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function mount(
  logActivity: MeetingClient["logActivity"] = async () => ({ ok: true, activity_id: "demo-activity" }),
  answerBoardQuestion: MeetingClient["answerBoardQuestion"] = async (args) => ({
    ok: true,
    answer: { question_id: args.question_id, answer_text: args.answer_text },
  }),
  observeStorage: (window: DOMWindow) => void = () => {},
) {
  const dom = new JSDOM('<a id="homePrimaryAction" href="/deals">Deals</a><section id="reviews" hidden></section>', {
    url: "https://fixture.example/",
  });
  observeStorage(dom.window);
  const host = required(dom.window.document.getElementById("reviews"));
  const controller = mountHomeMeetingReviews({
    document: dom.window.document,
    client: { logActivity, answerBoardQuestion },
    host,
  });
  controller.update(ready);
  const choose = (id: string) => {
    const select = required(host.querySelector("select"));
    select.value = id;
    select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  };
  return {
    dom,
    host,
    controller,
    choose,
    close() {
      controller.dispose();
      dom.window.close();
    },
  };
}

test("only well-formed reviews are listed, newest first", () => {
  const older = { ...review, key: "0000000000000001", end: "2026-10-27T19:30:00+00:00" };
  assert.deepEqual(
    meetingReviews({
      follow_up_reviews: [
        older,
        review,
        { ...review, key: "BAD" },
        { ...review, key: "ffffffffffffffff", state: "done" },
        { ...review, key: "eeeeeeeeeeeeeeee", end: review.start },
      ],
    }).map((row) => row.key),
    [review.key, older.key],
  );
  assert.deepEqual(meetingReviews({ items: [] }), []);
  assert.deepEqual(meetingReviews(null), []);
});

test("confirming a meeting logs one meeting activity on the chosen deal and hides it", async () => {
  const writes: Parameters<MeetingClient["logActivity"]>[0][] = [],
    h = mount(async (args) => {
      writes.push(args);
      return { ok: true, activity_id: "demo-activity" };
    });
  assert.equal(h.host.hidden, false);
  assert.equal(h.host.querySelector(".work-card-title")?.textContent, "Demo site tour");
  assert.equal(h.host.querySelector(".work-card-status"), null);
  assert.match(required(h.host.textContent), /Did these meetings happen\?/);
  assert.deepEqual(
    [...h.host.querySelectorAll("option")].map((o) => o.value),
    ["", "demo-deal", "demo-other"],
    "the partner’s own deals come first",
  );
  assert.equal(
    required(h.host.querySelector<HTMLButtonElement>("[data-review-log]")).disabled,
    true,
    "a deal must be chosen first",
  );
  h.choose("demo-deal");
  required(h.host.querySelector<HTMLButtonElement>("[data-review-log]")).click();
  await settle();
  assert.equal(writes.length, 1);
  const { idempotency_key, ...args } = required(writes[0]);
  assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
  assert.deepEqual(args, {
    ref: "demo-deal",
    kind: "meeting",
    summary: "Meeting: Demo site tour",
    occurred_at: "2026-10-27T19:00:00.000Z",
    calendar_event_key: review.key,
  });
  assert.equal(h.host.querySelector("[data-review]"), null);
  assert.match(required(h.host.textContent), /Meeting logged on Demo deal/);
  h.controller.update(ready);
  assert.equal(h.host.querySelector("[data-review]"), null, "a logged meeting stays hidden on refresh");
  h.close();
});

test("dismissing saves a server answer and never touches browser storage", async () => {
  const writes: BoardAnswer[] = [];
  const accesses: { area: string; method: "getItem" | "setItem"; args: string[] }[] = [];
  const observeStorage = (window: DOMWindow) => {
    const prototype = window.Storage.prototype;
    const { getItem, setItem } = prototype;
    prototype.getItem = function (key) {
      accesses.push({
        area: this === window.localStorage ? "localStorage" : "sessionStorage",
        method: "getItem",
        args: [key],
      });
      return getItem.call(this, key);
    };
    prototype.setItem = function (key, value) {
      accesses.push({
        area: this === window.localStorage ? "localStorage" : "sessionStorage",
        method: "setItem",
        args: [key, value],
      });
      setItem.call(this, key, value);
    };
  };
  const h = mount(
    undefined,
    async (args) => {
      writes.push(args);
      return { ok: true, answer: { question_id: args.question_id, answer_text: "Dismiss" } };
    },
    observeStorage,
  );
  h.dom.window.localStorage.setItem("spy-probe", "local");
  h.dom.window.sessionStorage.setItem("spy-probe", "session");
  assert.deepEqual(
    accesses.map(({ area }) => area),
    ["localStorage", "sessionStorage"],
  );
  accesses.length = 0;
  required(h.host.querySelector<HTMLButtonElement>("[data-review-dismiss]")).click();
  await settle();
  assert.equal(writes.length, 1);
  const { idempotency_key, ...args } = required(writes[0]);
  assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
  assert.deepEqual(args, {
    board_id: "calendar-agenda",
    question_id: review.key,
    base_version: 1,
    answer_text: "Dismiss",
  });
  assert.equal(h.host.hidden, true);
  h.close();
  const again = mount(undefined, undefined, observeStorage);
  again.controller.update({ ...ready, calendar: { ...calendar, follow_up_reviews: [{ ...review, dismissed: true }] } });
  assert.equal(again.host.hidden, true, "a fresh browser honors the server answer");
  again.close();
  const logged = mount(undefined, undefined, observeStorage);
  logged.choose("demo-deal");
  required(logged.host.querySelector<HTMLButtonElement>("[data-review-log]")).click();
  await settle();
  logged.close();
  assert.equal(
    accesses.filter(
      ({ method, args }) =>
        method === "setItem" &&
        [review.title, review.prompt, review.key].some((value) => args.some((arg) => String(arg).includes(value))),
    ).length,
    0,
    "meeting content and review key never enter browser storage",
  );
});

test("an unanswered log keeps the same request and blocks dismissal until it is checked", async () => {
  const writes: Parameters<MeetingClient["logActivity"]>[0][] = [];
  const h = mount(async (args) => {
    writes.push(args);
    if (writes.length === 1) throw new TypeError("Synthetic response loss");
    return { ok: true, activity_id: "demo-activity" };
  });
  h.choose("demo-deal");
  required(h.host.querySelector<HTMLButtonElement>("[data-review-log]")).click();
  await settle();
  assert.match(required(h.host.textContent), /Not confirmed yet/);
  assert.equal(required(h.host.querySelector<HTMLButtonElement>("[data-review-dismiss]")).disabled, true);
  assert.equal(required(h.host.querySelector<HTMLButtonElement>("select")).disabled, true);
  required(h.host.querySelector<HTMLButtonElement>("[data-review-log]")).click();
  await settle();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0], "the retry replays the original request");
  assert.equal(h.host.querySelector("[data-review]"), null);
  h.close();
});

test("a refused log can be retried on another deal", async () => {
  const writes: Parameters<MeetingClient["logActivity"]>[0][] = [];
  const h = mount(async (args) => {
    writes.push(args);
    if (writes.length === 1) throw Object.assign(Error("refused"), { payload: { error: "not_a_deal" } });
    return { ok: true, activity_id: "demo-activity" };
  });
  h.choose("demo-deal");
  required(h.host.querySelector<HTMLButtonElement>("[data-review-log]")).click();
  await settle();
  assert.match(required(h.host.textContent), /The meeting was not logged/);
  h.choose("demo-other");
  required(h.host.querySelector<HTMLButtonElement>("[data-review-log]")).click();
  await settle();
  assert.equal(required(writes[1]).ref, "demo-other");
  assert.notEqual(required(writes[1]).idempotency_key, required(writes[0]).idempotency_key);
  h.close();
});

test("signing out or switching partner clears the card", () => {
  const h = mount();
  h.controller.update({ ...ready, signedOut: true });
  assert.equal(h.host.hidden, true);
  h.controller.update({ ...ready, actor: "dell" });
  assert.equal(h.host.hidden, false);
  h.controller.update({ ...ready, calendar: null });
  assert.equal(h.host.hidden, true);
  h.close();
});

test("the fixture client logs a meeting on a known deal, and the verb is pinned", async () => {
  const seed = await readFile(new URL("../data/board-seed.json", import.meta.url));
  const client = await createFixtureClient({ seedUrl: `data:application/json;base64,${seed.toString("base64")}` });
  const deal = required((await client.getBoard()).deals[0]);
  const args = {
    ref: deal.id,
    kind: "meeting",
    summary: "Meeting: Demo",
    occurred_at: "2026-10-27T19:00:00Z",
    idempotency_key: "00000000-0000-4000-8000-000000000001",
  };
  const receipt = await client.logActivity(args);
  assert.equal(receipt.ok, true);
  assert.deepEqual(await client.logActivity(args), receipt);
});

test("an uncertain dismissal retries the retained server answer and blocks logging", async () => {
  const writes: BoardAnswer[] = [];
  const h = mount(undefined, async (args) => {
    writes.push(args);
    if (writes.length === 1) throw new TypeError("Synthetic response loss");
    return { ok: true, answer: { question_id: args.question_id, answer_text: "Dismiss" } };
  });
  h.choose("demo-deal");
  required(h.host.querySelector<HTMLButtonElement>("[data-review-dismiss]")).click();
  await settle();
  assert.equal(required(h.host.querySelector<HTMLButtonElement>("[data-review-log]")).disabled, true);
  assert.match(required(h.host.textContent), /Check dismissal/);
  required(h.host.querySelector<HTMLButtonElement>("[data-review-dismiss]")).click();
  await settle();
  assert.deepEqual(writes[1], writes[0]);
  assert.equal(h.host.hidden, true);
  h.close();
});

test("a refused dismissal leaves the meeting available to log", async () => {
  const h = mount(undefined, async () => {
    throw Object.assign(Error("refused"), { payload: { error: "board_version_conflict" } });
  });
  h.choose("demo-deal");
  required(h.host.querySelector<HTMLButtonElement>("[data-review-dismiss]")).click();
  await settle();
  assert.match(required(h.host.textContent), /not dismissed/);
  assert.equal(required(h.host.querySelector<HTMLButtonElement>("[data-review-log]")).disabled, false);
  h.close();
});

test("a Home meeting review card carries a Meeting tag and the whole card opens its decision", () => {
  const dom = new JSDOM('<section id="reviews" hidden></section>', { url: "https://fixture.example/" });
  const host = required(dom.window.document.getElementById("reviews"));
  const controller = mountHomeMeetingReviews({ document: dom.window.document, host, engine: true, onAnswer: () => {} });
  controller.update(ready);
  const decision = () => required(host.querySelector<HTMLElement>(".home-meeting-decision"));
  assert.equal(host.querySelector(".home-meeting-review .home-tag")?.textContent, "Meeting");
  assert.equal(decision().hidden, true);
  required(host.querySelector(".home-meeting-review time")).dispatchEvent(
    new dom.window.MouseEvent("click", { bubbles: true }),
  );
  assert.equal(decision().hidden, false, "a click on the card body opens the decision");
  required(host.querySelector("[data-review-log]")).dispatchEvent(
    new dom.window.MouseEvent("click", { bubbles: true }),
  );
  assert.equal(decision().hidden, false, "a control inside the card keeps the decision open");
  required(host.querySelector(".home-meeting-review .work-card-meta")).dispatchEvent(
    new dom.window.MouseEvent("click", { bubbles: true }),
  );
  assert.equal(decision().hidden, true, "a second click on the card closes it");
  controller.dispose();
  dom.window.close();
});
