import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { docLaunch } from "../src/ui/doc-companion.ts";

type LaunchState = Record<string, unknown>;
type PanelLaunch = ReturnType<typeof docLaunch>;
type TestedExports = {
  askBody(attempt: { ask: object; files?: readonly File[] }): unknown;
  chatHref(id: string | null, shareId: string | undefined, currentHref: string): string;
  chatTime(at: string, now: Date): unknown;
  DocRequestFailed: new (status: number, payload: unknown, retryAfter?: string) => Error;
  editPath(chatId: string, turnId: string, context: object | undefined): string;
  elapsed(from: string, now: number): string;
  homeReplyDraft(chatId: string | null, saved: string, launch: PanelLaunch): unknown;
  InvalidDocResponse: new () => Error;
  liveReadDelay(error: unknown): number | undefined;
  questionFileRefusal(files: readonly File[]): string | undefined;
  questionKey(start: LaunchState, workspace: string | null): string | null;
  questionUploadRefusal(error: unknown): string | undefined;
  readDocLaunch(url: URL): LaunchState;
  readOpinionKeys(storage: { read(): string; write(text: string): void } | undefined): unknown;
  recordHref(href: string): string | undefined;
  safeEmailQuoteHref(href: string, origin: string): string | null;
  startingQuestion(
    start: LaunchState,
    hash: string,
    chatId: string | null,
    saved: string,
    launch?: PanelLaunch,
  ): { question: string };
  validQuestion(question: string): boolean;
};

const bundle = await build({
  stdin: {
    contents: `
      export * from "../src/ui/doc-chat-launch.ts";
      export { DocRequestFailed } from "../src/ui/doc-email-card.tsx";
    `,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const output = bundle.outputFiles[0];
assert.ok(output);
const {
  askBody,
  chatHref,
  chatTime,
  DocRequestFailed,
  editPath,
  elapsed,
  homeReplyDraft,
  InvalidDocResponse,
  liveReadDelay,
  questionFileRefusal,
  questionKey,
  questionUploadRefusal,
  readDocLaunch,
  readOpinionKeys,
  recordHref,
  safeEmailQuoteHref,
  startingQuestion,
  validQuestion,
}: TestedExports = await import(`data:text/javascript;base64,${Buffer.from(output.contents).toString("base64")}`);

const origin = "https://app.doctorcre.com";
const recordId = "00000000-0000-4000-8000-000000000101";
const chatId = "00000000-0000-4000-8000-000000000102";
const turnId = "00000000-0000-4000-8000-000000000103";
const deal = { kind: "deal", id: recordId } as const;
const launchUrl = (suffix = "") => new URL(`/doc-chats${suffix}`, origin);

test("email quote links keep app routes and card IDs", () => {
  for (const path of ["/", "/deals", "/leads", "/clients", "/vendors", "/updates", "/calendar", "/doc-chats"]) {
    assert.equal(safeEmailQuoteHref(`${path}?query=two%20words#ignored`, origin), `${path}?query=two+words`);
  }
  assert.equal(
    safeEmailQuoteHref("/inbox/card/reply_draft%3Aexample?view=1", origin),
    "/inbox/card/reply_draft%3Aexample?view=1",
  );
  for (const href of [
    "//app.doctorcre.com/deals",
    "/deals\\",
    "/deals?query=two words",
    "/settings",
    "/inbox/card/one/two",
    "https://elsewhere.test/deals",
  ]) {
    assert.equal(safeEmailQuoteHref(href, origin), null, href);
  }
});

test("legacy links open their chat and share links suppress private IDs", () => {
  const url = new URL(`/doc/conversations/${chatId}/turns/${turnId}?job=${recordId}`, origin);
  const legacy = readDocLaunch(url);
  assert.equal(legacy.legacyLink, true);
  assert.equal(legacy.initialId, chatId);
  assert.equal(legacy.initialJob, recordId);
  url.searchParams.set("turn", turnId);
  url.searchParams.set("question", recordId);
  const selected = readDocLaunch(url);
  assert.equal(selected.initialTurn, turnId);
  assert.equal(selected.initialQuestion, recordId);
  url.searchParams.set("share", "example-share");
  const shared = readDocLaunch(url);
  assert.equal(shared.initialShare, "example-share");
  assert.equal(shared.initialId, null);
  assert.equal(shared.initialTurn, undefined);
  assert.equal(shared.initialQuestion, undefined);
  assert.equal(shared.initialJob, undefined);
});

test("draft and awaiting invoice launches take precedence over ordinary deals", () => {
  const invoiceKey = `awaiting:${recordId}`;
  const suffix = `?deal=${recordId}&invoice=${invoiceKey}`;
  const invoice = readDocLaunch(launchUrl(suffix));
  assert.deepEqual(invoice.initialInvoice, { key: invoiceKey, deal });
  assert.deepEqual(invoice.initialContext, deal);
  assert.equal(invoice.recentRecord, undefined);
  assert.equal(questionKey(invoice, null), invoiceKey);
  const draft = readDocLaunch(launchUrl(`${suffix}&draft=${turnId}&version=2`));
  assert.deepEqual(draft.initialContext, { kind: "reply_draft", id: turnId, version: 2 });
  assert.equal(draft.initialInvoice, undefined);
  assert.equal(draft.recentRecord, undefined);
  assert.equal(questionKey(draft, null), turnId);
});

test("an email quote retains its source and takes precedence over deal follow-up", () => {
  const hash = new URLSearchParams({ quote: "An example excerpt", source_href: "/deals?view=board" });
  const start = readDocLaunch(launchUrl(`?email=${turnId}&deal=${recordId}&workflow=deal_follow_up#${hash}`));
  assert.deepEqual(start.initialEmailQuote, {
    context: { kind: "email", id: turnId, deal_id: recordId, quote: "An example excerpt" },
    href: "/deals?view=board",
    sender: null,
    subject: null,
  });
  assert.equal(start.initialEmail, undefined);
  assert.equal(start.initialDealFollowUp, undefined);
  assert.equal(start.recentRecord, undefined);
  assert.equal(questionKey(start, "deals"), `email-quote:${turnId}`);
});

test("deal follow-up and tour launches supply their own questions and draft keys", () => {
  const tour = `?deal=${recordId}&tour_turn=${turnId}&tour_stop=late_work`;
  const followUp = readDocLaunch(launchUrl(`${tour}&workflow=deal_follow_up`));
  assert.deepEqual(followUp.initialContext, { ...deal, workflow: "deal_follow_up" });
  assert.equal(followUp.initialTourAsk, undefined);
  assert.equal(followUp.recentRecord, undefined);
  assert.equal(questionKey(followUp, null), `deal_follow_up:${recordId}`);
  assert.equal(startingQuestion(followUp, "", null, "").question, "What needs attention on this deal?");
  const tourAsk = readDocLaunch(launchUrl(tour));
  assert.deepEqual(tourAsk.initialContext, { ...deal, tour_turn_id: turnId, tour_stop: "late_work" });
  assert.equal(tourAsk.recentRecord, undefined);
  assert.equal(questionKey(tourAsk, null), `tour:${recordId}:${turnId}:late_work`);
  assert.equal(
    startingQuestion(tourAsk, "", null, "").question,
    "Tell me more about the “Late work” stop on this deal.",
  );
});

test("ordinary records can resume recent chats while skill and email launches use separate drafts", () => {
  const plain = readDocLaunch(launchUrl(`?deal=${recordId}`));
  assert.deepEqual(plain.recentRecord, deal);
  assert.equal(questionKey(plain, "deals"), recordId);
  const existing = readDocLaunch(launchUrl(`?chat=${chatId}&deal=${recordId}`));
  assert.equal(existing.recentRecord, undefined);
  const vendor = readDocLaunch(launchUrl(`?vendor=${recordId}`));
  assert.deepEqual(vendor.initialContext, { kind: "vendor", id: recordId, skill: "vendor_outreach" });
  assert.equal(vendor.recentRecord, undefined);
  assert.equal(questionKey(vendor, "vendors"), `vendor_outreach:${recordId}`);
  const email = readDocLaunch(launchUrl(`?deal=${recordId}&email=${turnId}`));
  assert.deepEqual(email.initialContext, { kind: "email", id: turnId });
  assert.equal(email.recentRecord, undefined);
  assert.equal(questionKey(email, "deals"), turnId);
});

test("the composer resolves saved drafts, launch offers and Home shortcuts", () => {
  const url = launchUrl();
  const start = readDocLaunch(url);
  const hash = "#question=What+changed%3F";
  const saved = "My unfinished question";
  const question = "Review this reply.";
  const focus = { key: "home", label: "Home", href: "/doc-chats", suggestions: [] };
  const reply = docLaunch(url, focus, { question, send: false });
  const email = readDocLaunch(launchUrl(`?email=${recordId}`));
  assert.equal(questionKey(start, "home"), "workspace:home");
  assert.deepEqual(startingQuestion(start, hash, null, saved), {
    question: "What changed?",
    offered: "",
    consume: true,
  });
  assert.deepEqual(startingQuestion(email, hash, null, saved), { question: saved, offered: "", consume: true });
  assert.deepEqual(startingQuestion(start, hash, chatId, saved), { question: saved, offered: "", consume: false });
  assert.deepEqual(startingQuestion(start, "#home=catch-up", null, ""), {
    question: "Catch me up.",
    offered: "",
    consume: true,
  });
  assert.deepEqual(startingQuestion(start, "#home=next-step", null, saved), {
    question: saved,
    offered: "",
    consume: true,
  });
  assert.equal(startingQuestion(start, "#home=next-step", null, "").question, "Help me add a next step.");
  assert.deepEqual(startingQuestion(start, hash, null, saved, reply), {
    question: saved,
    offered: question,
    consume: false,
  });
  assert.deepEqual(homeReplyDraft(chatId, saved, reply), { question, offered: saved, consume: false });
  assert.deepEqual(homeReplyDraft(chatId, question, reply), { question, offered: "", consume: false });
  assert.equal(homeReplyDraft(null, saved, reply), undefined);
  assert.equal(homeReplyDraft(chatId, saved, { ...reply, send: true }), undefined);
});

test("chat links preserve live and popout navigation and encode IDs", () => {
  assert.equal(
    chatHref(
      "one/two",
      "read only",
      launchUrl("?mode=live&return_to=%2Fdeals%3Fview%3Dboard&popout=1&email=ignored").href,
    ),
    "/doc-chats?mode=live&chat=one%2Ftwo&share=read+only&return_to=%2Fdeals%3Fview%3Dboard&popout=1",
  );
  assert.equal(
    chatHref(null, undefined, launchUrl("?return_to=%2F%2Felsewhere.test").href),
    "/doc-chats?return_to=%2F",
  );
  assert.equal(chatHref(null, undefined, `${origin}/deals?return_to=/clients&popout=1`), "/doc-chats");
});

test("chat times use the Central calendar day and elapsed time keeps its display units", () => {
  const now = new Date("2026-01-02T05:45:00Z");
  assert.deepEqual(chatTime("2026-01-02T05:05:00Z", now), { full: "11:05 PM", short: "11:05p" });
  assert.deepEqual(chatTime("2025-12-31T18:00:00Z", now), { full: "Wed", short: "Wed" });
  assert.deepEqual(chatTime("2026-02-04T18:00:00Z", now), { full: "Feb 4", short: "Feb 4" });
  assert.deepEqual(chatTime("2025-12-25T18:00:00Z", now), { full: "Dec 25, 2025", short: "12/25/25" });
  const from = "2026-01-01T00:00:00Z";
  for (const [seconds, expected] of [
    [-1, "0s"],
    [12, "12s"],
    [185, "3m 05s"],
    [3840, "1h 04m"],
  ] as const) {
    assert.equal(elapsed(from, Date.parse(from) + seconds * 1000), expected);
  }
});

test("edit paths opt deals into debrief and record links stay relative", () => {
  const edit = "/conversations/chat%2F1/turns/turn%20one/edit?knowledge_draft=1";
  assert.equal(editPath("chat/1", "turn one", deal), `${edit}&debrief=1`);
  assert.equal(editPath("chat/1", "turn one", { kind: "lead", id: recordId }), edit);
  assert.equal(editPath("chat/1", "turn one", undefined), edit);
  assert.equal(recordHref("/deals?view=board"), "/deals?view=board");
  for (const href of ["https://elsewhere.test", "//elsewhere.test", "/\\elsewhere.test", "/has space"]) {
    assert.equal(recordHref(href), undefined, href);
  }
});

test("saved opinion keys read both storage shapes and discard invalid data", () => {
  const read = (text: string) => readOpinionKeys({ read: () => text, write() {} });
  assert.deepEqual(read(JSON.stringify({ example: recordId })), { example: recordId });
  assert.deepEqual(read(JSON.stringify({ choice: { provider: "codex", model: null, effort: null }, key: recordId })), {
    '["codex",null,null]': recordId,
  });
  assert.deepEqual(read("{"), {});
  assert.deepEqual(read('{"example":"invalid"}'), {});
  assert.deepEqual(readOpinionKeys(undefined), {});
});

test("question validation counts characters and rejects blank or null-containing text", () => {
  assert.equal(validQuestion("😀".repeat(4000)), true);
  assert.equal(validQuestion("😀".repeat(4001)), false);
  assert.equal(validQuestion(" \t"), false);
  assert.equal(validQuestion("Word\0word"), false);
});

test("attachments accept supported files within the count and total byte limits", () => {
  const pdf = new File([new Uint8Array(2_500_000)], "example.pdf", { type: "application/pdf" });
  const png = new File([new Uint8Array(2_500_000)], "example.png", { type: "image/png" });
  const text = new File(["a"], "example.txt", { type: "text/plain" });
  const jpeg = new File(["a"], "example.jpg", { type: "image/jpeg" });
  const webp = new File(["a"], "example.webp", { type: "image/webp" });
  assert.equal(questionFileRefusal([text]), "Choose a PDF, JPEG, PNG or WebP file.");
  assert.equal(questionFileRefusal([jpeg, webp, jpeg, webp]), undefined);
  assert.equal(questionFileRefusal([jpeg, webp, jpeg, webp, jpeg]), "Attach up to four files.");
  assert.equal(questionFileRefusal([pdf, png]), undefined);
  assert.equal(questionFileRefusal([pdf, png, jpeg]), "Choose files that total 5 MB or less.");
});

test("questions use JSON alone or multipart with the original attachments", () => {
  const ask = { question: "Summarize these files.", idempotency_key: turnId };
  assert.equal(askBody({ ask }), ask);
  assert.equal(askBody({ ask, files: [] }), ask);
  const first = new File(["first"], "first.pdf", { type: "application/pdf" });
  const second = new File(["second"], "second.pdf", { type: "application/pdf" });
  const form = askBody({ ask, files: [first, second] });
  assert.ok(form instanceof FormData);
  assert.equal(form.get("ask"), JSON.stringify(ask));
  assert.deepEqual(form.getAll("files"), [first, second]);
});

test("upload refusals explain unsupported files, size and reused attempts", () => {
  const refusal = (status: number, error: string) => questionUploadRefusal(new DocRequestFailed(status, { error }));
  assert.equal(
    refusal(422, "unsupported_file"),
    "Doc couldn’t read one of these files. Remove it and choose a valid PDF, JPEG, PNG or WebP.",
  );
  assert.equal(refusal(413, "too_large"), "Choose files that total 5 MB or less.");
  assert.equal(refusal(422, "too_large"), "Choose files that total 5 MB or less.");
  assert.equal(
    refusal(409, "key_reuse"),
    "This upload was already used for a different question. Send again to start a new attempt.",
  );
  assert.equal(refusal(400, "too_large"), undefined);
  assert.equal(questionUploadRefusal(new Error()), undefined);
});

test("live reads retry with the server delay or immediately for transient failures", () => {
  for (const status of [408, 429, 500]) {
    assert.equal(liveReadDelay(new DocRequestFailed(status, null, "3")), 3000);
  }
  assert.equal(liveReadDelay(new DocRequestFailed(400, null, "3")), undefined);
  for (const error of [
    new InvalidDocResponse(),
    new SyntaxError(),
    new TypeError(),
    new DOMException("cancelled", "AbortError"),
    new DOMException("deadline", "TimeoutError"),
    Object.assign(new Error(), { code: "request_budget_exhausted" }),
  ]) {
    assert.equal(liveReadDelay(error), 0);
  }
  assert.equal(liveReadDelay(new Error()), undefined);
});
