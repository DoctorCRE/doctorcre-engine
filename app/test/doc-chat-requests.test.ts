import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { z } from "zod";
import {
  createDocChatRequests,
  readBfcacheReload,
  verifyBfcacheSession,
  writeBfcacheReload,
} from "../src/ui/doc-chat-requests.ts";

const bundle = await build({
  stdin: {
    contents: `
      export { chatReadPath } from "../src/ui/doc-chat-list.tsx";
      export { ConversationUnavailable, InvalidDocResponse } from "../src/ui/doc-chat-launch.ts";
      export { conversationList, displayedFiledText } from "../src/ui/doc-chat-schemas.ts";
      export { DocRequestFailed, reportDocReadFailure } from "../src/ui/doc-email-card.tsx";
      export { templateReview } from "../src/ui/doc-quick-actions.tsx";
    `,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const output = bundle.outputFiles[0];
assert.ok(output);
const adapters: Parameters<typeof createDocChatRequests>[0] = await import(
  `data:text/javascript;base64,${Buffer.from(output.contents).toString("base64")}`
);

type LoadSession = NonNullable<Parameters<typeof createDocChatRequests>[1]>;
type Session = NonNullable<ReturnType<Awaited<ReturnType<LoadSession>>["privateSession"]>>;

const conversation = {
  id: "00000000-0000-4000-8000-000000000101",
  title: "Example lease",
  created_at: "2026-01-01T00:00:00Z",
};
const record: { kind: "deal"; id: string } = { kind: "deal", id: "00000000-0000-4000-8000-000000000102" };
const documentId = "00000000-0000-4000-8000-000000000103";
const extractionId = "00000000-0000-4000-8000-000000000104";
const filedText = { document_id: documentId, extraction_id: extractionId, pages: ["Example lease text"] };
const template = { deal_id: record.id, required: [], email: null, questions: ["Confirm the dates"] };
const answer = z.object({ answer: z.string() });
const example = { answer: "Example" };
const signInError = { message: "Sign in again to open your chats." };

function fixture(respond: () => Response = () => Response.json(example)) {
  const requests: Parameters<Session["fetch"]>[] = [];
  const verifications: Parameters<Session["verify"]>[0][] = [];
  const session: Session = {
    async fetch(...args) {
      requests.push(args);
      return respond();
    },
    async verify(options) {
      verifications.push(options);
      return { actor: { slug: "example" } };
    },
  };
  const loadSession = async () => ({ privateSession: () => session });
  return { ...createDocChatRequests(adapters, loadSession), loadSession, requests, verifications };
}

function reloadStorage() {
  const values = new Map<string, string>();
  return () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
}

test("Doc requests require a private session", async () => {
  const loadSignedOut = async () => ({ privateSession: () => null });
  const { docFetch, documentRequest } = createDocChatRequests(adapters, loadSignedOut);
  await assert.rejects(docFetch("/turns", answer), signInError);
  await assert.rejects(documentRequest("/api/engine/documents/example", {}), signInError);
  await assert.rejects(verifyBfcacheSession({ current: true }, { current: false }, loadSignedOut), signInError);
});

test("Doc reads prefix relative routes and preserve complete Engine routes", async () => {
  const { docFetch, requests } = fixture();
  assert.deepEqual(await docFetch("/turns", answer), example);
  await docFetch("/api/engine/deals/example", answer, { boundRead: true });
  assert.deepEqual(
    requests.map(([path, init, options]) => [path, init.method, options]),
    [
      ["/api/engine/doc/turns", undefined, { boundRead: false, waitForBudget: false }],
      ["/api/engine/deals/example", undefined, { boundRead: true, waitForBudget: false }],
    ],
  );
});

test("Doc JSON and multipart posts send the matching headers and wait for budget", async () => {
  const { docFetch, requests } = fixture();
  const form = new FormData();
  form.set("question", "Read the example");
  await docFetch("/turns", answer, { body: example });
  await docFetch("/turns", answer, { body: form });
  const [json, multipart] = requests;
  assert.ok(json && multipart);
  assert.equal(json[1].method, "POST");
  assert.deepEqual(json[1].headers, { "content-type": "application/json" });
  assert.equal(json[1].body, JSON.stringify(example));
  assert.equal(multipart[1].method, "POST");
  assert.deepEqual(multipart[1].headers, { "x-requested-with": "XMLHttpRequest" });
  assert.equal(multipart[1].body, form);
  assert.equal(json[2].waitForBudget, true);
  assert.equal(multipart[2].waitForBudget, true);
});

test("a conversation 404 forces fresh verification before raising ConversationUnavailable", async () => {
  const { docFetch, verifications } = fixture(() => new Response(null, { status: 404 }));
  const path = `/conversations/${conversation.id}`;
  await assert.rejects(docFetch(path, answer), adapters.ConversationUnavailable);
  await assert.rejects(docFetch(path, answer, { body: example }), adapters.ConversationUnavailable);
  assert.deepEqual(verifications, [
    { fresh: true, waitForBudget: false },
    { fresh: true, waitForBudget: true },
  ]);
});

test("Doc request errors preserve JSON payloads and retry delays", async () => {
  const payload = { error: "Example rate limit" };
  const { docFetch, verifications } = fixture(() =>
    Response.json(payload, { status: 429, headers: { "retry-after": "7" } }),
  );
  await assert.rejects(docFetch("/turns", answer), (error: unknown) => {
    assert.ok(error instanceof adapters.DocRequestFailed);
    assert.deepEqual({ ...error }, { status: 429, payload, retryAfterMs: 7000 });
    return true;
  });
  assert.deepEqual(verifications, []);
});

test("non-JSON Doc request errors keep their status with a null payload", async () => {
  const { docFetch, verifications } = fixture(() => new Response("Example answer", { status: 404 }));
  await assert.rejects(docFetch("/turns", answer), (error: unknown) => {
    assert.ok(error instanceof adapters.DocRequestFailed);
    assert.deepEqual({ ...error }, { status: 404, payload: null, retryAfterMs: 0 });
    return true;
  });
  assert.deepEqual(verifications, []);
});

test("Doc reads reject a successful response that fails validation", async () => {
  const { docFetch } = fixture(() => Response.json({ answer: 42 }));
  await assert.rejects(docFetch("/turns", answer), adapters.InvalidDocResponse);
});

test("an aborted Doc read never reaches fetch", async () => {
  const { docFetch, requests } = fixture();
  const reason = Error("Canceled example request");
  await assert.rejects(docFetch("/turns", answer, { signal: AbortSignal.abort(reason) }), reason);
  assert.deepEqual(requests, []);
});

test("a Doc read canceled during fetch drops the response", async () => {
  const controller = new AbortController();
  const { docFetch, requests } = fixture(() => {
    controller.abort();
    return Response.json(example);
  });
  await assert.rejects(docFetch("/turns", answer, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(requests[0]?.[1].signal.aborted, true);
});

test("the reload marker takes precedence over history navigation", () => {
  const getStorage = reloadStorage();
  assert.equal(
    readBfcacheReload(getStorage, () => false),
    false,
  );
  assert.equal(
    readBfcacheReload(getStorage, () => true),
    true,
  );
  writeBfcacheReload(true, getStorage);
  assert.equal(
    readBfcacheReload(getStorage, () => false),
    true,
  );
  writeBfcacheReload(false, getStorage);
  assert.equal(
    readBfcacheReload(getStorage, () => false),
    false,
  );
});

test("reload detection falls back to history navigation when storage is unavailable", () => {
  const unavailable = () => {
    throw new DOMException("Example storage denied", "SecurityError");
  };
  assert.equal(
    readBfcacheReload(unavailable, () => true),
    true,
  );
  assert.doesNotThrow(() => writeBfcacheReload(true, unavailable));
});

test("a page without a reload requirement skips session verification", async () => {
  const { loadSession, verifications } = fixture();
  assert.equal(await verifyBfcacheSession({ current: false }, { current: false }, loadSession), true);
  assert.deepEqual(verifications, []);
});

for (const retired of [false, true]) {
  test(`reload verification ${retired ? "keeps the retired page's marker" : "clears the verified page's marker"}`, async () => {
    const { loadSession, verifications } = fixture();
    const required = { current: true };
    const getStorage = reloadStorage();
    writeBfcacheReload(true, getStorage);
    assert.equal(await verifyBfcacheSession(required, { current: retired }, loadSession, getStorage), !retired);
    assert.deepEqual(verifications, [{ fresh: false }, { fresh: true }]);
    assert.equal(required.current, retired);
    assert.equal(
      readBfcacheReload(getStorage, () => false),
      retired,
    );
  });
}

test("an open chat already in the list needs no additional read", async () => {
  const { openedChat, requests } = fixture();
  assert.deepEqual(await openedChat(conversation.id, [conversation]), []);
  assert.deepEqual(requests, []);
});

test("an open chat outside the list reads and returns its row", async () => {
  const { openedChat, requests } = fixture(() => Response.json({ conversations: [conversation], next_before: null }));
  assert.deepEqual(await openedChat(conversation.id, []), [conversation]);
  assert.equal(requests[0]?.[0], `/api/engine/doc/conversations?ids=${conversation.id}`);
});

test("a failed open-chat read leaves the list usable", async () => {
  const { openedChat, requests } = fixture(() => new Response(null, { status: 401 }));
  assert.deepEqual(await openedChat(conversation.id, []), []);
  assert.equal(requests.length, 1);
});

test("template review uses a bounded read and returns null on failure", async () => {
  const signal = new AbortController().signal;
  const { loadTemplateReview, requests } = fixture(() => Response.json(template));
  assert.deepEqual(await loadTemplateReview(record.id, signal), template);
  assert.equal(requests[0]?.[0], `/api/engine/doc/workflows/prerequisites?deal_id=${record.id}`);
  assert.deepEqual(requests[0]?.[2], { boundRead: true, waitForBudget: false });
  const failed = fixture(() => new Response(null, { status: 403 }));
  assert.equal(await failed.loadTemplateReview(record.id, signal), null);
});

test("filed text requests the extraction or selects the exact extraction ID", async () => {
  const { readFiledText, requests } = fixture(() => Response.json(filedText));
  const signal = new AbortController().signal;
  assert.deepEqual(await readFiledText(record, documentId, signal), {
    ...filedText,
    pages: [{ number: 1, text: "Example lease text" }],
  });
  await readFiledText(record, documentId, signal, extractionId);
  const path = `/api/engine/deals/${record.id}/documents/${documentId}/text`;
  assert.deepEqual(
    requests.map(([url]) => url),
    [`${path}?include_extraction=true`, `${path}?extraction_id=${extractionId}`],
  );
  assert.deepEqual(requests[0]?.[2], { boundRead: false, waitForBudget: true });
});

test("filed text rejects unsuccessful and invalid responses", async () => {
  const signal = new AbortController().signal;
  const unsuccessful = fixture(() => new Response(null, { status: 503 }));
  const invalid = fixture(() => Response.json({ ...filedText, pages: [42] }));
  await assert.rejects(unsuccessful.readFiledText(record, documentId, signal), {
    message: "Document text could not be read",
  });
  await assert.rejects(invalid.readFiledText(record, documentId, signal), { name: "ZodError" });
});

test("filed text rejects a different document or a different requested extraction", async () => {
  const signal = new AbortController().signal;
  const wrongDocument = fixture(() => Response.json({ ...filedText, document_id: record.id }));
  const wrongExtraction = fixture(() => Response.json({ ...filedText, extraction_id: null }));
  const error = { message: "Document text does not match the filed version" };
  await assert.rejects(wrongDocument.readFiledText(record, documentId, signal), error);
  await assert.rejects(wrongExtraction.readFiledText(record, documentId, signal, extractionId), error);
});
