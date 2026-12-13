import assert from "node:assert/strict";
import test from "node:test";
import { docLaunch, fullDocHref } from "../src/ui/doc-companion.ts";

const deal = "12345678-0000-4000-8000-000000000001";
const focus = { key: "deal:" + deal, href: "/doc-chats?deal=" + deal, label: "Example clinic", suggestions: [] };
const origin = "https://example.test";
const launch = (path: string) => docLaunch(new URL(path, origin), focus);

test("only a plain Ask Doc request picks up the workspace scope", () => {
  assert.equal(launch("/doc-chats").url.searchParams.get("deal"), deal);
  assert.equal(launch("/doc-chats?mode=live").url.searchParams.get("deal"), deal);
  for (const path of [
    "/doc-chats?chat=abc",
    "/doc-chats#question=Other",
    "/doc-chats?email=xyz",
    "/doc-chats?share=xyz",
  ]) {
    assert.equal(launch(path).url.searchParams.has("deal"), false);
    assert.equal(launch(path).label, undefined);
  }
});

test("only explicit submit carries permission to send a specific question", () => {
  const crafted = launch("/doc-chats?send=true#question=GO");
  assert.equal(crafted.send, undefined);
  const typed = docLaunch(new URL(focus.href, origin), focus, { question: " What changed? ", send: true });
  assert.equal(typed.question, "What changed?");
  assert.equal(typed.send, true);
  assert.equal(typed.url.hash, "");
  assert.equal(typed.label, focus.label);
});

test("expanding a conversation drops launch parameters and keeps local live mode", () => {
  const { url } = launch("/doc-chats?email=abc&mode=live#quote=private&question=Review");
  assert.equal(fullDocHref(url, "chat"), "/doc-chats?chat=chat&mode=live");
  assert.equal(fullDocHref(url, null), "/doc-chats?email=abc&mode=live#quote=private");
});

test("expanding after removing an email quote never reattaches source text or metadata", () => {
  const { url } = launch("/doc-chats?email=abc&deal=xyz#quote=private&sender=A&source_href=mail&subject=private");
  assert.equal(fullDocHref(url, null, { removedQuote: true }), "/doc-chats?deal=xyz");
  assert.equal(url.searchParams.get("email"), "abc");
});

test("an unlinked draft can follow expansion without carrying its text in the address", () => {
  const { url } = launch("/doc-chats#question=private");
  assert.equal(fullDocHref(url, null, { workspace: "page:home" }), "/doc-chats#workspace=page%3Ahome");
});
