import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { uiBundle } from "../scripts/ui-bundle.ts";
import {
  type CallPresence,
  joinWeeklyCall,
  mountLiveChannel,
  mountLiveRefresh,
  mountQuietLiveRefresh,
  nextLiveTick,
} from "../src/ui/live-channel.ts";

class FakeSocket {
  readyState = 0;
  bufferedAmount = 0;
  sent: string[] = [];
  closeCode?: number;

  readonly url: string;
  onmessage?: (event: MessageEvent<unknown>) => void;
  onclose?: () => void;
  autoPong = false;

  constructor(url: string) {
    this.url = url;
  }

  open() {
    this.readyState = 1;
  }

  send(data: string) {
    assert.equal(this.readyState, 1);
    this.sent.push(data);
    if (data === "ping" && this.autoPong) this.receive("pong");
  }

  close(code: number) {
    this.closeCode = code;
    this.readyState = 2;
  }

  closed() {
    this.readyState = 3;
    this.onclose?.();
  }

  receive(frame: unknown) {
    this.onmessage?.(new MessageEvent("message", { data: typeof frame === "string" ? frame : JSON.stringify(frame) }));
  }
}

function tab(t: TestContext, random = 0, initiallyHidden = false) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(Math, "random", () => random);
  const { window } = new JSDOM('<footer id="appStatusLine"></footer>', { url: "https://app.example.test/deals" });
  const { document } = window;
  const bar = document.getElementById("appStatusLine");
  assert.ok(bar);
  const sockets: FakeSocket[] = [];
  let hidden = initiallyHidden;
  let online = true;
  let refusals = 0;

  Object.defineProperties(window, {
    WebSocket: {
      value: class extends FakeSocket {
        constructor(url: string) {
          if (refusals > 0) {
            refusals--;
            throw new DOMException("fixture refusal", "SecurityError");
          }
          super(url);
          sockets.push(this);
        }
      },
    },
    setTimeout: { value: setTimeout },
    clearTimeout: { value: clearTimeout },
  });
  Object.defineProperty(document, "hidden", { get: () => hidden });
  Object.defineProperty(window.navigator, "onLine", { get: () => online });

  t.after(() => window.close());
  return {
    document,
    bar,
    sockets,
    mount: () => mountLiveChannel(document, bar),
    latest: (): FakeSocket => {
      const socket = sockets.at(-1);
      assert.ok(socket);
      return socket;
    },
    tick: (ms: number) => t.mock.timers.tick(ms),
    visibility(value: boolean) {
      hidden = value;
      document.dispatchEvent(new window.Event("visibilitychange"));
    },
    network(value: boolean) {
      online = value;
      window.dispatchEvent(new window.Event(value ? "online" : "offline"));
    },
    event: (name: string) => window.dispatchEvent(new window.Event(name)),
    refuse() {
      refusals++;
    },
  };
}

const hello = { type: "hello", epoch: "first", seq: 3 };
const deal = { type: "notice", seq: 5, topic: "deal", id: "synthetic-deal", version: 9 };

test("live notices preserve optional deal scope and refuse malformed scope before advancing the cursor", (t) => {
  const page = tab(t);
  const read = t.mock.fn();
  mountLiveRefresh(page.document, ["pipeline"], read);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);

  socket.receive({ ...deal, seq: 8, deal_id: 42 });
  const scoped = { ...deal, deal_id: "synthetic-deal" };
  const unscoped = { ...deal, seq: 6, deal_id: null };
  const legacy = { ...deal, seq: 7 };
  for (const frame of [scoped, unscoped, legacy]) socket.receive(frame);
  assert.deepEqual(
    read.mock.calls.map(({ arguments: args }) => args),
    [[scoped], [unscoped], [legacy]],
  );
});

test("a live refresh reports failed readers while the other views still refresh", async (t) => {
  const page = tab(t);
  const warn = t.mock.method(console, "warn", () => {});
  const healthy = t.mock.fn();
  mountLiveRefresh(page.document, ["deal"], () => {
    throw new TypeError("fixture private response");
  });
  mountLiveRefresh(page.document, ["deal"], async () => {
    throw Object.assign(new Error("fixture private response"), { name: "fixture private name" });
  });
  mountLiveRefresh(page.document, ["deal"], async () => {
    throw new DOMException("fixture cancellation", "AbortError");
  });
  mountLiveRefresh(page.document, ["deal"], healthy);

  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.receive(deal);
  await Promise.resolve();
  assert.equal(healthy.mock.callCount(), 1);
  assert.deepEqual(
    warn.mock.calls.map(({ arguments: args }) => args),
    [
      ["Could not refresh a live view.", { name: "TypeError" }],
      ["Could not refresh a live view.", { name: "Error" }],
    ],
  );
  warn.mock.resetCalls();
  socket.receive("{fixture malformed frame");
  socket.receive({ ...deal, seq: 6 });
  await Promise.resolve();
  assert.equal(healthy.mock.callCount(), 2);
  assert.equal(warn.mock.callCount(), 2);
});

test("a quiet view gathers a burst of notices into one read with the last notice and when it was heard", (t) => {
  const page = tab(t);
  const read = t.mock.fn<(notice: unknown, heardAt: number) => void>();
  t.after(mountQuietLiveRefresh(page.document, ["home-inbox"], 2_000, read));
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.receive({ ...deal, seq: 4 });
  page.tick(1_000);
  socket.receive({ type: "notice", seq: 5, topic: "proposal", id: "synthetic-new-proposal", version: 2 });
  const beforeLast = nextLiveTick();
  socket.receive({ type: "notice", seq: 6, topic: "home_update", id: "synthetic-new-update", version: 3 });
  page.tick(999);
  assert.equal(read.mock.callCount(), 0, "the burst waits for its window");
  page.tick(1);
  assert.equal(read.mock.callCount(), 1, "one read for the whole burst");
  const [notice, heardAt] = read.mock.calls[0]?.arguments ?? [];
  assert.deepEqual(notice, { type: "notice", seq: 6, topic: "home_update", id: "synthetic-new-update", version: 3 });
  assert.ok(heardAt !== undefined && heardAt > beforeLast, "the read carries when the newest notice was heard");

  socket.receive({ type: "notice", seq: 7, topic: "email", id: "synthetic-email", version: 4 });
  page.tick(2_000);
  assert.equal(read.mock.callCount(), 2, "a later notice opens a new window");
  socket.receive({ type: "notice", seq: 8, topic: "critical_date", id: "synthetic-date", version: 5 });
  page.tick(2_000);
  assert.equal(read.mock.callCount(), 2, "topics Home does not show never read it");
});

test("a new day or a full reread skips the quiet window and replaces the gathered read", (t) => {
  const page = tab(t);
  const read = t.mock.fn<(notice: unknown, heardAt: number) => void>();
  t.after(mountQuietLiveRefresh(page.document, ["home-inbox"], 2_000, read));
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.receive(deal);
  const day = { type: "notice", seq: 6, topic: "day", id: "2026-11-30", version: null };
  socket.receive(day);
  assert.equal(read.mock.callCount(), 1);
  assert.deepEqual(read.mock.calls[0]?.arguments[0], day);
  page.tick(2_000);
  assert.equal(read.mock.callCount(), 1, "the day read already covered the gathered notice");

  socket.receive({ ...deal, seq: 7 });
  socket.receive({ type: "reset", epoch: "second", seq: 1 });
  assert.equal(read.mock.callCount(), 2);
  assert.equal(read.mock.calls[1]?.arguments[0], undefined);
  page.tick(2_000);
  assert.equal(read.mock.callCount(), 2);
});

test("leaving a quiet view or signing out cancels its gathered read", (t) => {
  const page = tab(t);
  const left = t.mock.fn();
  const signedOut = t.mock.fn();
  const leave = mountQuietLiveRefresh(page.document, ["home-inbox"], 2_000, left);
  t.after(mountQuietLiveRefresh(page.document, ["home-deals"], 2_000, signedOut));
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.receive(deal);
  leave();
  page.event("doctorcre-session-invalidated");
  page.tick(2_000);
  assert.equal(left.mock.callCount(), 0);
  assert.equal(signedOut.mock.callCount(), 0);
});

test("the tab owns one socket, including while its previous socket is closing", (t) => {
  const page = tab(t, 0, true);
  page.mount();
  assert.equal(page.sockets.length, 0);
  page.visibility(false);
  page.mount();
  page.event("focus");
  assert.equal(page.sockets.length, 1);
  const socket = page.latest();
  assert.equal(socket.url, "wss://app.example.test/api/engine/live");
  socket.open();
  socket.receive(hello);
  page.visibility(true);
  assert.equal(socket.closeCode, 1000);
  page.tick(60_000);
  assert.equal(page.sockets.length, 1);
  page.visibility(false);
  assert.equal(page.sockets.length, 1);
  socket.closed();
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "first:3");
  assert.equal(page.sockets.length, 2);
});

test("idle input extends the 30-minute window and the next input wakes the tab", (t) => {
  const page = tab(t);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.autoPong = true;
  page.tick(1_799_999);
  assert.equal(socket.closeCode, undefined);
  page.event("pointerdown");
  page.tick(1_799_999);
  assert.equal(socket.closeCode, undefined);
  page.tick(1);
  assert.equal(socket.closeCode, 1000);
  socket.closed();
  page.tick(60_000);
  assert.equal(page.sockets.length, 1);
  page.event("keydown");
  assert.equal(page.sockets.length, 2);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "first:3");
});

test("only subscribed reconnect callbacks run when a socket resumes without replay", (t) => {
  const page = tab(t);
  const read = t.mock.fn();
  const onResume = t.mock.fn();
  const leave = mountLiveRefresh(page.document, ["doc-turn"], read, { onResume });
  const otherRead = t.mock.fn();
  mountLiveRefresh(page.document, ["deals-board"], otherRead);

  page.mount();
  const first = page.latest();
  first.open();
  first.receive(hello);
  assert.equal(onResume.mock.callCount(), 0);
  first.closed();
  page.tick(1000);

  const second = page.latest();
  assert.equal(new URL(second.url).searchParams.get("after"), "first:3");
  second.open();
  second.receive(hello);
  second.receive(hello);
  assert.equal(onResume.mock.callCount(), 1);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(otherRead.mock.callCount(), 0);
  leave();
  second.closed();
  page.tick(2000);
  page.latest().open();
  page.latest().receive(hello);
  assert.equal(onResume.mock.callCount(), 1);
});

test("a clean first hello only records the cursor, notices target matching keys, and reset rereads once", (t) => {
  const page = tab(t);
  const board = t.mock.fn();
  const home = t.mock.fn();
  const doc = t.mock.fn();
  mountLiveRefresh(page.document, ["deals-board"], board);
  mountLiveRefresh(page.document, ["home-inbox", "home-deals"], home);
  const leaveDoc = mountLiveRefresh(page.document, ["doc-turn"], doc);

  page.mount();
  let socket = page.latest();
  socket.open();
  socket.receive(hello);
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [0, 0, 0]);
  socket.receive(deal);
  socket.receive(deal);
  socket.receive({ ...deal, topic: "reply_delivery", seq: 6 });
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [1, 1, 0]);
  assert.deepEqual(board.mock.calls.at(-1)?.arguments, [deal]);

  leaveDoc();
  socket.closed();
  page.tick(1000);
  socket = page.latest();
  assert.equal(new URL(socket.url).searchParams.get("after"), "first:6");
  socket.open();
  socket.receive({ ...deal, seq: 8 });
  socket.receive({ ...hello, seq: 9 });
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [2, 2, 0]);
  socket.closed();
  page.tick(2000);
  socket = page.latest();
  assert.equal(new URL(socket.url).searchParams.get("after"), "first:9");
  socket.open();
  socket.receive({ type: "reset", epoch: "second", seq: 1 });
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [3, 3, 0]);
  socket.receive({ ...deal, seq: 2, topic: "day" });
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [4, 4, 0]);
  socket.closed();
  page.tick(4000);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "second:2");
});

test("the first hello rereads every view when the tab missed time before its first cursor", async (t) => {
  const interruptions: [string, (page: ReturnType<typeof tab>) => void][] = [
    ["a socket that closed before its hello", (page) => page.latest().closed()],
    [
      "a tab parked while hidden",
      (page) => {
        page.visibility(true);
        page.latest().closed();
        page.visibility(false);
      },
    ],
    [
      "a tab that went offline",
      (page) => {
        page.network(false);
        page.latest().closed();
        page.network(true);
      },
    ],
  ];
  for (const [name, interrupt] of interruptions) {
    await t.test(name, (t) => {
      const page = tab(t);
      const read = t.mock.fn();
      mountLiveRefresh(page.document, ["home-inbox"], read);
      page.mount();
      interrupt(page);
      page.tick(2000);
      const socket = page.latest();
      assert.equal(new URL(socket.url).searchParams.get("after"), null);
      socket.open();
      socket.receive(hello);
      assert.equal(read.mock.callCount(), 1);
    });
  }
});

test("a tab whose first socket the browser refused rereads on its first hello", (t) => {
  const page = tab(t);
  const read = t.mock.fn();
  mountLiveRefresh(page.document, ["home-inbox"], read);
  page.refuse();
  page.mount();
  assert.equal(page.sockets.length, 0);
  page.tick(2000);
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  assert.equal(read.mock.callCount(), 1);
});

test("a tab that opened hidden rereads on its first hello", (t) => {
  const page = tab(t, 0, true);
  const read = t.mock.fn();
  mountLiveRefresh(page.document, ["home-inbox"], read);
  page.mount();
  page.visibility(false);
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  assert.equal(read.mock.callCount(), 1);
});

test("a clean first hello records the cursor without rereading or resuming", (t) => {
  const page = tab(t);
  const read = t.mock.fn();
  const onResume = t.mock.fn();
  mountLiveRefresh(page.document, ["home-inbox"], read, { onResume });
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  assert.deepEqual([read.mock.callCount(), onResume.mock.callCount()], [0, 0]);
  socket.receive({ ...deal, seq: 3 });
  assert.equal(read.mock.callCount(), 0, "a notice at the cursor was already read");
  socket.receive({ ...deal, seq: 4, topic: "email" });
  assert.equal(read.mock.callCount(), 1);
  socket.closed();
  page.tick(1000);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "first:4");
});

test("a reset on an open socket rereads the active view and replaces the cursor", (t) => {
  const page = tab(t);
  const read = t.mock.fn();
  mountLiveRefresh(page.document, ["home-inbox"], read);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.receive({ type: "reset", epoch: "second", seq: 1 });
  assert.equal(read.mock.callCount(), 1);
  socket.closed();
  page.tick(1000);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "second:1");
});

test("contact hold notices refresh outreach and relationship views only", (t) => {
  const page = tab(t);
  const home = t.mock.fn();
  const relationships = t.mock.fn();
  const leads = t.mock.fn();
  const calendar = t.mock.fn();
  mountLiveRefresh(page.document, ["home-inbox"], home);
  mountLiveRefresh(page.document, ["relationships"], relationships);
  mountLiveRefresh(page.document, ["leads"], leads);
  mountLiveRefresh(page.document, ["calendar"], calendar);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);

  for (const seq of [4, 5]) socket.receive({ ...deal, seq, topic: "do_not_contact" });
  assert.deepEqual(
    [home, relationships, leads, calendar].map((read) => read.mock.callCount()),
    [2, 2, 2, 0],
  );
});

test("tab topics refresh the views that read their records", (t) => {
  const page = tab(t);
  const examples = [
    ["deal", "leads"],
    ["client", "leads"],
    ["do_not_contact", "leads"],
    ["activity", "leads"],
    ["party_company", "leads"],
    ["party_email", "leads"],
    ["party_phone", "leads"],
    ["party_specialty", "leads"],
    ["specialty", "leads"],
    ["outside_id", "leads"],
    ["party", "relationships"],
    ["deal", "relationships"],
    ["client", "relationships"],
    ["lead", "relationships"],
    ["party", "home-meetings"],
    ["party_company", "home-meetings"],
    ["party_email", "home-meetings"],
    ["deal", "home-meetings"],
    ["commission_payment", "home-meetings"],
    ["party", "home-inbox"],
    ["party", "pipeline"],
    ["client", "pipeline"],
    ["activity", "pipeline"],
    ["email", "pipeline"],
    ["proposal", "pipeline"],
    ["document", "pipeline"],
    ["party", "calendar"],
    ["party_company", "calendar"],
    ["party_email", "calendar"],
    ["client", "calendar"],
    ["activity", "contact-reasons"],
    ["next_step", "calendar"],
    ["next_step", "home-deals"],
    ["email", "home-inbox"],
    ["meeting", "home-meetings"],
    ["calendar_agenda", "calendar"],
    ["calendar_review_dismissal", "home-meetings"],
    ["weekly_review", "home-deals"],
    ["critical_date", "home-coming-up"],
    ["invoice", "invoices"],
    ["deal", "invoices"],
    ["deal", "home-coming-up"],
    ["deal", "home-tours"],
    ["deal", "calendar"],
    ["deal", "weekly-call"],
    ["commission_payment", "home-coming-up"],
    ["commission_payment", "home-tours"],
    ["commission_payment", "calendar"],
    ["commission_payment", "home-deals"],
    ["commission_payment", "search"],
    ["document", "search"],
    ["party_specialty", "search"],
    ["specialty", "search"],
    ["outside_id", "search"],
    ["lead", "home-deals"],
    ["activity", "home-deals"],
    ["client_brand", "home-deals"],
    ["client_brand", "search"],
    ["national_account", "home-deals"],
    ["national_account", "search"],
    ["client_brand", "national-accounts"],
    ["national_account", "national-accounts"],
    ["national_account_owner", "national-accounts"],
    ["national_account_owner", "home-deals"],
    ["national_account_owner", "search"],
    ["email", "home-deals"],
    ["critical_date", "home-deals"],
    ["proposal", "home-deals"],
    ["home_mark", "covered-home"],
    ["user_preference", "calendar"],
    ["home_mark", "calendar"],
    ["doc_turn", "doc-turn"],
    ["call_report", "call-report"],
    ["phone_transfer", "phone-transfer"],
  ] as const;
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.receive({ ...deal, seq: 999, topic: "constructor", version: "invalid" });
  for (const [index, [topic, key]] of examples.entries()) {
    const read = t.mock.fn();
    const leave = mountLiveRefresh(page.document, [key], read);
    socket.receive({ ...deal, seq: index + 4, topic });
    assert.equal(read.mock.callCount(), 1, `${topic} refreshes ${key}`);
    leave();
  }
});

test("Clients and Vendors refresh on the notices for records they show, and only those", (t) => {
  const page = tab(t);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  const clients = t.mock.fn();
  const vendors = t.mock.fn();
  mountLiveRefresh(page.document, ["clients"], clients);
  mountLiveRefresh(page.document, ["vendors"], vendors);
  const expected = {
    party: [1, 1],
    party_company: [1, 1],
    party_email: [1, 1],
    party_phone: [1, 1],
    party_link: [1, 1],
    introduction: [1, 1],
    activity: [1, 1],
    next_step: [1, 1],
    deal: [1, 1],
    do_not_contact: [1, 1],
    client: [1, 0],
    critical_date: [1, 0],
    party_specialty: [1, 0],
    specialty: [1, 0],
    client_vertical: [1, 0],
    client_brand: [1, 0],
    national_account: [1, 0],
    national_account_owner: [1, 0],
    vendor_loan_program: [0, 1],
    party_territory: [0, 1],
    vendor_vertical: [0, 1],
    invoice: [0, 0],
    meeting: [0, 0],
    proposal: [0, 0],
  };
  for (const [index, [topic, counts]] of Object.entries(expected).entries()) {
    clients.mock.resetCalls();
    vendors.mock.resetCalls();
    socket.receive({ ...deal, seq: index + 4, topic });
    assert.deepEqual([clients.mock.callCount(), vendors.mock.callCount()], counts, `${topic} [clients, vendors]`);
  }
});

for (const topic of ["next_step", "critical_date"]) {
  test(`${topic} notices refresh the Deals board and List`, (t) => {
    const page = tab(t);
    page.mount();
    const socket = page.latest();
    socket.open();
    socket.receive(hello);

    const board = t.mock.fn();
    const list = t.mock.fn();
    mountLiveRefresh(page.document, ["deals-board"], board);
    mountLiveRefresh(page.document, ["pipeline"], list);

    const notice = { ...deal, topic, id: `synthetic-${topic}` };
    socket.receive(notice);
    assert.deepEqual(
      board.mock.calls.map((call) => call.arguments),
      [[notice]],
    );
    assert.deepEqual(
      list.mock.calls.map((call) => call.arguments),
      [[notice]],
    );
  });
}

test("a missing pong closes the socket after two heartbeat ticks and resumes with its cursor", (t) => {
  const page = tab(t);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  page.tick(29_999);
  assert.deepEqual(socket.sent, []);
  page.tick(1);
  assert.deepEqual(socket.sent, ["ping"]);
  socket.receive("pong");
  page.tick(30_000);
  assert.deepEqual(socket.sent, ["ping", "ping"]);
  page.tick(30_000);
  assert.equal(socket.readyState, 2);
  socket.closed();
  page.tick(1000);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "first:3");
});

const delays = [1250, 2500, 5000, 10000, 20000, 40000, 54000, 54000];

test("sockets that drop after hello give up after eight retries and reread once", (t) => {
  const page = tab(t, 0.5);
  const read = t.mock.fn();
  mountLiveRefresh(page.document, ["home-inbox"], read);
  page.mount();

  for (const [index, delay] of [...delays, 60_000].entries()) {
    const socket = page.latest();
    socket.open();
    socket.receive(hello);
    socket.closed();
    page.tick(delay - 1);
    assert.equal(page.sockets.length, index + 1);
    page.tick(1);
  }

  assert.equal(page.bar.textContent, "Not live");
  assert.equal(page.sockets.length, 9);
  assert.equal(read.mock.callCount(), 1);
});

test("only a pong to the heartbeat restores all eight retries", (t) => {
  const page = tab(t, 0.5);
  page.mount();
  page.latest().closed();
  page.tick(1250);

  const unproven = page.latest();
  unproven.open();
  unproven.receive({ ...hello, type: "reset" });
  unproven.receive("pong");
  unproven.closed();
  page.tick(1250);
  assert.equal(page.sockets.length, 2);
  page.tick(1250);
  assert.equal(page.sockets.length, 3);

  const healthy = page.latest();
  healthy.open();
  healthy.receive(hello);
  page.tick(30_000);
  assert.deepEqual(healthy.sent, ["ping"]);
  healthy.receive("pong");

  for (const [index, delay] of delays.entries()) {
    page.latest().closed();
    page.tick(delay - 1);
    assert.equal(page.sockets.length, index + 3);
    page.tick(1);
    assert.equal(page.sockets.length, index + 4);
  }
  assert.equal(page.bar.textContent, "");
  page.latest().closed();
  assert.equal(page.bar.textContent, "Not live");
});

for (const recovery of ["focus", "visibilitychange", "online"]) {
  test(`eight jittered retries give up once and ${recovery} starts a fresh budget`, (t) => {
    const page = tab(t, 0.5);
    const read = t.mock.fn();
    mountLiveRefresh(page.document, ["home-inbox"], read);
    page.mount();
    let attempts = 1;
    for (const delay of delays) {
      page.latest().open();
      page.latest().closed();
      page.tick(delay - 1);
      assert.equal(page.sockets.length, attempts);
      page.tick(1);
      assert.equal(page.sockets.length, ++attempts);
    }
    page.latest().closed();
    assert.equal(read.mock.callCount(), 1);
    assert.equal(page.bar.textContent, "Not live");
    assert.equal(
      page.bar.querySelector('[role="status"]')?.getAttribute("title"),
      "Changes show when you come back to this tab or reload",
    );
    page.tick(60_000);
    assert.equal(read.mock.callCount(), 1);
    assert.equal(page.sockets.length, 9);

    if (recovery === "visibilitychange") {
      page.visibility(true);
      assert.equal(page.bar.textContent, "Not live");
      page.visibility(false);
    } else if (recovery === "online") {
      page.network(false);
      page.network(true);
    } else page.event(recovery);

    assert.equal(page.bar.textContent, "");
    assert.equal(page.sockets.length, 10);
    page.latest().closed();
    page.tick(delays[0] ?? 0);
    assert.equal(page.sockets.length, 11);
  });
}

test("a stalled handshake times out and sign-out retires the socket and its pending retries", (t) => {
  const page = tab(t);
  page.mount();
  page.tick(30_000);
  const stalled = page.latest();
  assert.equal(stalled.readyState, 2);
  stalled.closed();
  page.tick(1000);
  const socket = page.latest();
  page.event("doctorcre-session-invalidated");
  assert.equal(socket.closeCode, 1000);
  socket.closed();
  page.event("focus");
  page.tick(60_000);
  assert.equal(page.sockets.length, 2);
});

const call = "00000000-0000-4000-8000-000000000101";
const clinic = "00000000-0000-4000-8000-000000000011";
const dental = "00000000-0000-4000-8000-000000000012";
const at = (x: number) => ({ dealId: clinic, anchor: "note" as const, x, y: 0.5 });
const sentCalls = (socket: FakeSocket) =>
  socket.sent.filter((frame) => frame !== "ping").map((frame) => JSON.parse(frame));

function callTab(t: TestContext) {
  const page = tab(t);
  const views: CallPresence[] = [];
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  const reads = { count: 0 };
  mountLiveRefresh(page.document, ["deal"], () => {
    reads.count++;
  });
  const joined = joinWeeklyCall(page.document, call, (view) => views.push(view));
  return { ...page, socket, views, joined, reads, shown: () => views.at(-1) };
}

test("a weekly call joins on the shell socket, renews while visible and throttles motion to the latest sample", (t) => {
  const page = callTab(t);
  page.joined.focus(clinic, "row");
  assert.deepEqual(sentCalls(page.socket), [
    { type: "call_join", sessionId: call },
    { type: "call_focus", sessionId: call, dealId: null, field: null },
    { type: "call_focus", sessionId: call, dealId: clinic, field: "row" },
  ]);
  page.socket.sent.length = 0;
  page.joined.move(at(0.1));
  page.tick(0);
  for (const [wait, x] of [
    [10, 0.2],
    [20, 0.3],
    [20, 0.4],
  ] as const) {
    page.tick(wait);
    page.joined.move(at(x));
  }
  page.tick(10);
  page.socket.bufferedAmount = 1;
  page.joined.move(at(0.6));
  page.tick(60);
  page.socket.bufferedAmount = 0;
  page.joined.move(at(0.7));
  page.tick(60);
  assert.deepEqual(
    sentCalls(page.socket).map(({ x }) => x),
    [0.1, 0.4, 0.7],
    "one sample per 60 ms and none while the socket is backed up",
  );
  page.joined.move(null);
  assert.deepEqual(sentCalls(page.socket).at(-1), { type: "call_clear", sessionId: call });
  page.socket.sent.length = 0;
  page.tick(20_000);
  assert.deepEqual(sentCalls(page.socket), [{ type: "call_renew", sessionId: call }]);
  page.visibility(true);
  assert.equal(page.socket.closeCode, 1000);
  page.socket.closed();
  page.tick(20_000);
  assert.deepEqual(sentCalls(page.socket), [{ type: "call_renew", sessionId: call }], "no renewal while hidden");
  page.visibility(false);
  const next = page.latest();
  next.open();
  next.receive({ ...hello, seq: 4 });
  assert.deepEqual(sentCalls(next), [
    { type: "call_join", sessionId: call },
    { type: "call_focus", sessionId: call, dealId: clinic, field: "row" },
  ]);
  assert.equal(page.reads.count, 0, "call frames never reread views");
});

test("peer pointers follow the hub, clear when stale and never return on their own", (t) => {
  const page = callTab(t);
  const pointer = { type: "call_pointer", sessionId: call, partner: "dell", ...at(0.25) };
  page.socket.receive(pointer);
  assert.equal(page.views.length, 0, "no pointer from someone not present");
  page.socket.receive({
    type: "call_presence",
    sessionId: call,
    peers: [{ partner: "dell", dealId: dental, field: "note" }],
  });
  page.socket.receive(pointer);
  assert.deepEqual(page.shown(), {
    peers: [{ partner: "dell", dealId: dental, field: "note" }],
    pointers: [{ partner: "dell", ...at(0.25) }],
  });
  page.tick(3_000);
  assert.deepEqual(page.shown()?.pointers, [], "a still pointer hides after 3 s");
  page.socket.receive(pointer);
  page.socket.receive({ type: "call_clear", sessionId: call, partner: "dell" });
  assert.deepEqual(page.shown()?.pointers, []);
  page.socket.receive(pointer);
  page.socket.receive({ type: "call_presence", sessionId: "00000000-0000-4000-8000-000000000102", peers: [] });
  assert.equal(page.shown()?.pointers.length, 1, "another call's list is ignored");

  page.socket.sent.length = 0;
  page.socket.receive({ type: "call_resync" });
  assert.deepEqual(page.shown(), { peers: [{ partner: "dell", dealId: dental, field: "note" }], pointers: [] });
  assert.deepEqual(
    sentCalls(page.socket).map(({ type }) => type),
    ["call_join", "call_focus"],
  );
  page.tick(56_999);
  assert.equal(page.shown()?.peers.length, 1, "kept until its lease ends");
  page.tick(1);
  assert.deepEqual(page.shown(), { peers: [], pointers: [] });

  page.socket.receive({
    type: "call_presence",
    sessionId: call,
    peers: [{ partner: "dell", dealId: null, field: null }],
  });
  page.socket.receive(pointer);
  page.socket.receive({ type: "call_presence", sessionId: call, peers: [] });
  assert.deepEqual(page.shown(), { peers: [], pointers: [] });
  page.socket.receive({
    type: "call_presence",
    sessionId: call,
    peers: [{ partner: "dell", dealId: clinic, field: "row" }],
  });
  page.socket.receive(pointer);
  page.socket.close(4000);
  page.socket.closed();
  assert.deepEqual(page.shown()?.pointers, [], "a lost socket clears pointers");

  page.socket.receive({ type: "call_closed", sessionId: call });
  page.event("doctorcre-session-invalidated");
  page.joined.move(at(0.5));
  page.joined.leave();
  page.tick(60_000);
  assert.equal(page.socket.sent.filter((frame) => frame.includes("call_pointer")).length, 0);
});

test("leaving stops the call and its renewals", (t) => {
  const page = callTab(t);
  page.socket.sent.length = 0;
  page.joined.leave();
  assert.deepEqual(sentCalls(page.socket), [{ type: "call_leave", sessionId: call }]);
  page.socket.receive({ type: "call_resync" });
  page.tick(20_000);
  assert.deepEqual(sentCalls(page.socket), [{ type: "call_leave", sessionId: call }]);
});

test("a hidden tab does not answer a resync", (t) => {
  const other = callTab(t);
  other.socket.sent.length = 0;
  other.visibility(true);
  other.socket.receive({ type: "call_resync" });
  assert.deepEqual(sentCalls(other.socket), [], "only visible tabs rejoin");
  assert.equal(other.sockets.length, 1);
});

test("a page bundle reuses the shell's live channel module instead of a second tab map", async () => {
  const entry = "src/ui/synthetic-call-page";
  const read = async (path: string) => {
    if (path === `${entry}.tsx`) throw Error(`Missing generated module input ${path}`);
    if (path === `${entry}.ts`) return 'export { joinWeeklyCall } from "./live-channel";';
    return readFile(new URL(`../${path}`, import.meta.url), "utf8");
  };
  const page = (await uiBundle(read, entry)).toString();
  assert.match(page, /from"\.\/ui-live-channel\.generated\.js"/);
  assert.doesNotMatch(page, /WeakMap|Changes show when you come back/);
  const shell = (await uiBundle(read, "src/ui/live-channel.ts")).toString();
  assert.match(shell, /Changes show when you come back/);
});
