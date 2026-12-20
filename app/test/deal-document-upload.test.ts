import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { uiBundle } from "../scripts/ui-bundle.ts";

type Filed = { id: string; name: string; kind: string | null; version: number };
type Props = {
  dealId: string;
  documents: Filed[];
  request(path: string, init: RequestInit): Promise<Response>;
  refreshDocuments(): Promise<Filed[]>;
};
type Panel = { hasUnsavedChanges(): boolean; confirmLeave(): boolean; dispose(): void };
type Mount = (element: HTMLElement, props: Props) => Panel;
type Call = { path: string; init: RequestInit; respond(response: Response): void };

const bundle = await uiBundle(
  (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8"),
  "src/ui/deal-documents.tsx",
);
const ui: unknown = await import(`data:text/javascript;base64,${bundle.toString("base64")}`);
function isUploadModule(value: unknown): value is { mountDealDocumentUpload: Mount } {
  return typeof value === "object" && value !== null && "mountDealDocumentUpload" in value;
}
if (!isUploadModule(ui)) throw new Error("Missing deal documents bundle export");
const { mountDealDocumentUpload } = ui;

const dealId = "00000000-0000-4000-8000-000000000001";
const lease: Filed = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Example Lease.pdf",
  kind: "lease",
  version: 1,
};
const loi: Filed = { id: "10000000-0000-4000-8000-000000000002", name: "Example LOI.pdf", kind: "loi", version: 2 };
const pdf = (name: string, body = "%PDF synthetic") => new File([`${body} ${name}`], name, { type: "application/pdf" });
// Files hash and upload side by side, so filings compare in name order, not arrival order.
const byName = (filings: Record<string, unknown>[]) =>
  filings.toSorted((a, b) => String(a.name).localeCompare(String(b.name)));
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function until(check: () => boolean, label: string) {
  for (let turn = 0; turn < 2000; turn++) {
    if (check()) return;
    await settle();
  }
  assert.fail(`never happened: ${label}`);
}

/** Every request waits until the test answers it, so the test sees what is in flight. */
function heldEngine() {
  const calls: Call[] = [];
  const open: Call[] = [];
  const request = (path: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const call = {
        path,
        init,
        respond(response: Response) {
          open.splice(open.indexOf(call), 1);
          resolve(response);
        },
      };
      init.signal?.addEventListener("abort", () => {
        open.splice(open.indexOf(call), 1);
        reject(init.signal?.reason);
      });
      calls.push(call);
      open.push(call);
    });
  return { calls, open, request };
}

/** Answers at once: every PUT stores, every filing goes through `file`. */
function engine(file: (body: Record<string, unknown>, attempt: number) => Response = filed) {
  const filings: Record<string, unknown>[] = [];
  const puts: string[] = [];
  async function request(path: string, init: RequestInit) {
    init.signal?.throwIfAborted();
    if (init.method === "PUT") {
      puts.push(path);
      return Response.json({ sha256: path.split("/").at(-1) }, { status: 201 });
    }
    const body: unknown = JSON.parse(String(init.body));
    assert.ok(typeof body === "object" && body !== null && !Array.isArray(body));
    const fields = Object.fromEntries(Object.entries(body));
    filings.push(fields);
    return file(fields, filings.filter(({ name }) => name === fields.name).length);
  }
  return { filings, puts, request };
}
function filed(body: Record<string, unknown>) {
  return Response.json({ document_id: `doc-${String(body.name)}`, deal_id: dealId }, { status: 201 });
}

const fileDrop = (files: File[]) => ({ types: ["Files"], files, items: [] });

async function open(t: TestContext, request: Props["request"], documents: Filed[] = [], refreshed = documents) {
  const dom = new JSDOM(
    '<section role="tabpanel" id="workspace-documents"><div id="files"><button>Open</button><textarea></textarea></div><div id="deal-document-upload"></div></section>',
  );
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element };
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: dom.window });
  globalThis.document = dom.window.document;
  globalThis.Element = dom.window.Element;
  const host = dom.window.document.getElementById("deal-document-upload");
  const pane = dom.window.document.getElementById("workspace-documents");
  assert.ok(host && pane);
  let refreshes = 0;
  const panel: Panel = mountDealDocumentUpload(host, {
    dealId,
    documents,
    request,
    async refreshDocuments() {
      refreshes++;
      return refreshed;
    },
  });
  const drag = (type: string, data: object, target: Element = pane) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { dropEffect: "none", ...data } });
    target.dispatchEvent(event);
    return event;
  };
  t.after(async () => {
    panel.dispose();
    try {
      await until(
        () => !host.querySelector(".deal-file-drop") && !drag("dragover", fileDrop([])).defaultPrevented,
        "the upload panel unmounts",
      );
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: previous.window });
      globalThis.document = previous.document;
      globalThis.Element = previous.Element;
    }
  });
  // React attaches the pane's drag, drop and paste listeners in a passive effect after commit; probe dragover instead of assuming one turn.
  await until(
    () => Boolean(host.querySelector(".deal-file-drop")) && drag("dragover", fileDrop([])).defaultPrevented,
    "the drop zone is ready",
  );
  const rows = () => [...host.querySelectorAll(".deal-upload-queue li")];
  const row = (name: string) => {
    const found = rows().find((node) => node.querySelector("strong")?.textContent === name);
    assert.ok(found, `row for ${name}`);
    return found;
  };
  return {
    dom,
    host,
    pane,
    panel,
    rows,
    row,
    refreshes: () => refreshes,
    phases: () => rows().map((node) => node.getAttribute("data-phase")),
    summary: () => host.querySelector('.deal-upload-queue [role="status"]')?.textContent ?? "",
    statusOf: (name: string) => row(name).querySelector(".deal-upload-status")?.textContent ?? "",
    click(label: string, scope: Element = host) {
      const button = [...scope.querySelectorAll("button")].find(
        (node) => node.getAttribute("aria-label") === label || node.textContent === label,
      );
      assert.ok(button, `button ${label}`);
      button.click();
    },
    pick(files: File[]) {
      const input = host.querySelector('input[type="file"]');
      assert.ok(input);
      Object.defineProperty(input, "files", { configurable: true, value: files });
      input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    },
    drag,
  };
}
type Opened = Awaited<ReturnType<typeof open>>;
async function drop(view: Opened, files: File[]) {
  const before = view.rows().length;
  const event = view.drag("drop", fileDrop(files));
  await until(() => view.rows().length === before + files.length, "the dropped files are queued");
  return event;
}

function entry(name: string, children?: object[], file = pdf(name)) {
  return children
    ? {
        name,
        isFile: false,
        isDirectory: true,
        createReader() {
          let read = false;
          return {
            readEntries(resolve: (entries: object[]) => void) {
              resolve(read ? [] : children);
              read = true;
            },
          };
        },
      }
    : { name, isFile: true, isDirectory: false, file: (resolve: (file: File) => void) => resolve(file) };
}

test("dropping several files anywhere on the pane files each one", async (t) => {
  const { filings, puts, request } = engine();
  const view = await open(t, request);
  const event = await drop(view, [pdf("Example LOI v3.pdf"), pdf("Example invoice.pdf"), pdf("Site plan.pdf")]);
  assert.equal(event.defaultPrevented, true, "the browser does not open the dropped file");
  await until(() => view.phases().every((phase) => phase === "added"), "all added");
  assert.equal(view.rows().length, 3);
  assert.equal(puts.length, 3);
  assert.deepEqual(
    byName(filings).map(({ name, kind, supersedes_id }) => [name, kind, supersedes_id]),
    [
      ["Example invoice.pdf", "invoice", undefined],
      ["Example LOI v3.pdf", "loi", undefined],
      ["Site plan.pdf", "other", undefined],
    ],
  );
  assert.equal(new Set(filings.map(({ idempotency_key }) => idempotency_key)).size, 3);
  assert.equal(view.summary(), "3 added");
  assert.ok(view.refreshes() >= 1, "the filed list refreshes");
  assert.equal(view.panel.hasUnsavedChanges(), false);
});

test("the picker takes several files and the default type tags them all", async (t) => {
  const { filings, request } = engine();
  const view = await open(t, request);
  const input = view.host.querySelector('input[type="file"]');
  assert.equal(input?.hasAttribute("multiple"), true);
  const type = view.host.querySelector<HTMLSelectElement>(".deal-document-upload select");
  assert.ok(type);
  assert.equal(type.value, "", "Auto-detect is the default");
  type.value = "lease";
  type.dispatchEvent(new view.dom.window.Event("change", { bubbles: true }));
  await settle();
  view.pick([pdf("Scan one.pdf"), pdf("Scan two.pdf")]);
  await until(() => filings.length === 2, "both filed");
  assert.deepEqual(
    filings.map(({ kind }) => kind),
    ["lease", "lease"],
  );
});

test("a dropped folder is opened all the way down and system files are left out", async (t) => {
  const { filings, request } = engine();
  const view = await open(t, request);
  const folder = entry("Deal folder", [
    entry("Example LOI.pdf"),
    entry(".DS_Store"),
    entry("Thumbs.db"),
    entry("desktop.ini"),
    entry("__MACOSX", [entry("Example LOI.pdf")]),
    entry("Leases", [entry("Example Lease.pdf"), entry(".hidden.pdf")]),
  ]);
  view.drag("drop", {
    types: ["Files"],
    files: [],
    items: [{ kind: "file", webkitGetAsEntry: () => folder }],
  });
  await until(() => filings.length === 2, "two filed");
  assert.deepEqual(
    view.rows().map((node) => node.querySelector(".deal-upload-file small")?.textContent?.split(" · ")[0]),
    ["In Deal folder", "In Deal folder/Leases"],
  );
  assert.deepEqual(
    byName(filings).map(({ name }) => name),
    ["Example Lease.pdf", "Example LOI.pdf"],
  );
});

test("no more than three files upload at once, and files added mid-batch join the queue", async (t) => {
  const engine = heldEngine();
  const view = await open(t, engine.request);
  await drop(
    view,
    Array.from({ length: 6 }, (_, index) => pdf(`Example file ${index + 1}.pdf`)),
  );
  await until(() => engine.open.length === 3, "three uploads started");
  view.pick([pdf("Example file 7.pdf"), pdf("Example file 8.pdf")]);
  await until(() => view.rows().length === 8, "the new files join the running batch");
  assert.equal(view.summary(), "Uploading… 0 of 8 done");
  let most = 0;
  while (view.phases().some((phase) => phase !== "added")) {
    most = Math.max(most, view.phases().filter((phase) => phase === "sending").length);
    const call = engine.open[0];
    if (call)
      call.respond(
        call.init.method === "PUT"
          ? Response.json({}, { status: 201 })
          : Response.json({ document_id: crypto.randomUUID(), deal_id: dealId }, { status: 201 }),
      );
    await settle();
    await settle();
  }
  assert.equal(most, 3);
  assert.equal(engine.calls.filter(({ init }) => init.method === "POST").length, 8);
  assert.equal(view.summary(), "8 added");
});

test("refused files show why on their own row while the rest still file", async (t) => {
  const { filings, puts, request } = engine((body) =>
    body.name === "Server refused.pdf" ? Response.json({ error: "too_large" }, { status: 413 }) : filed(body),
  );
  const view = await open(t, request);
  const cloud = pdf("Cloud copy.pdf");
  Object.defineProperty(cloud, "arrayBuffer", { value: async () => new ArrayBuffer(0) });
  const huge = new File([new Uint8Array(25 * 1024 * 1024 + 1)], "Huge plan.pdf");
  const good = pdf("Good plan.pdf");
  await drop(view, [
    good,
    huge,
    pdf("Phone photo.jpg"),
    new File([], "Empty.pdf"),
    cloud,
    pdf("Server refused.pdf"),
    good,
  ]);
  await until(() => !view.panel.hasUnsavedChanges(), "batch settled");
  assert.equal(view.statusOf("Huge plan.pdf"), "Choose a file no larger than 25 MB.");
  assert.equal(view.statusOf("Phone photo.jpg"), "Choose a PDF, Word, Excel or PowerPoint file.");
  assert.equal(view.statusOf("Empty.pdf"), "Choose a file that is not empty.");
  assert.match(view.statusOf("Cloud copy.pdf"), /^This file is not on this computer yet\./);
  assert.equal(view.statusOf("Server refused.pdf"), "Choose a file no larger than 25 MB.");
  assert.deepEqual(view.phases(), ["added", "failed", "failed", "failed", "failed", "failed", "repeated"]);
  assert.equal(view.rows().at(-1)?.querySelector(".deal-upload-status")?.textContent, "Already in this upload");
  assert.equal(puts.length, 2, "only the good file and the server's refusal were sent");
  assert.equal(filings.filter(({ name }) => name === "Server refused.pdf").length, 1, "a refusal is not retried");
  assert.equal(view.summary(), "1 added · 1 skipped · 5 failed");
  assert.equal(view.host.querySelector(".deal-upload-queue")?.textContent?.includes("Retry all failed"), false);
  view.click("Clear finished");
  await until(() => !view.host.querySelector(".deal-upload-queue"), "clearing leaves the slim drop zone");
});

test("a file already on the deal says so by name and does not hold up the batch", async (t) => {
  const { request } = engine((body) =>
    body.name === "Copy of lease.pdf"
      ? Response.json({ error: "already_filed", document_id: lease.id }, { status: 409 })
      : filed(body),
  );
  const view = await open(t, request, [lease]);
  await drop(view, [pdf("Copy of lease.pdf"), pdf("Site plan.pdf")]);
  await until(() => !view.panel.hasUnsavedChanges(), "batch settled");
  assert.equal(view.statusOf("Copy of lease.pdf"), "Already on this deal as Example Lease.pdf");
  assert.equal(view.statusOf("Site plan.pdf"), "Added");
  assert.equal(view.summary(), "1 added · 1 already on this deal");
});

test("a newer version of a filed document waits for the partner while the rest file", async (t) => {
  const { filings, request } = engine();
  const view = await open(t, request, [lease, loi]);
  await drop(view, [pdf("Example Lease v2.pdf"), pdf("Example LOI redline.pdf"), pdf("Example invoice.pdf")]);
  await until(() => view.statusOf("Example invoice.pdf") === "Added", "the unrelated file filed");
  assert.deepEqual(
    filings.map(({ name }) => name),
    ["Example invoice.pdf"],
    "nothing replaces a filed version on its own",
  );
  assert.equal(view.statusOf("Example Lease v2.pdf"), "Needs choice");
  assert.equal(view.panel.hasUnsavedChanges(), true, "an open choice keeps the leave warning");
  assert.match(view.summary(), /^2 need a choice · 1 added$/);
  const choices = view.row("Example Lease v2.pdf").querySelectorAll(".deal-upload-choice button");
  assert.deepEqual(
    [...choices].map((button) => button.textContent),
    ["Replace Example Lease.pdf v1", "Add as new file"],
  );
  view.click("Add as new file", view.row("Example LOI redline.pdf"));
  await until(() => view.statusOf("Example LOI redline.pdf") === "Added", "LOI added as new");
  assert.equal(view.statusOf("Example Lease v2.pdf"), "Needs choice", "the other choice still waits");
  view.click("Replace Example Lease.pdf v1", view.row("Example Lease v2.pdf"));
  await until(() => !view.panel.hasUnsavedChanges(), "batch settled");
  assert.deepEqual(
    filings.map(({ name, supersedes_id }) => [name, supersedes_id]),
    [
      ["Example invoice.pdf", undefined],
      ["Example LOI redline.pdf", undefined],
      ["Example Lease v2.pdf", lease.id],
    ],
  );
});

test("Apply to all conflicts answers every waiting file at once", async (t) => {
  const { filings, request } = engine();
  const view = await open(t, request, [lease, loi]);
  await drop(view, [pdf("Example Lease v2.pdf"), pdf("Example LOI v3.pdf")]);
  await until(() => view.phases().every((phase) => phase === "choice"), "both wait");
  const apply = view.host.querySelector<HTMLInputElement>('.deal-upload-queue header input[type="checkbox"]');
  assert.equal(apply?.parentElement?.textContent, "Apply to all conflicts");
  apply.click();
  view.click("Replace Example Lease.pdf v1");
  await until(() => filings.length === 2, "both filed");
  assert.deepEqual(
    byName(filings).map(({ supersedes_id }) => supersedes_id),
    [lease.id, loi.id],
  );
});

test("Change holds a queued file so its type can be set before it uploads", async (t) => {
  const engine = heldEngine();
  const view = await open(t, engine.request, [lease]);
  await drop(
    view,
    ["One.pdf", "Two.pdf", "Three.pdf", "Signed lease.pdf"].map((name) => pdf(name)),
  );
  await until(() => engine.open.length === 3, "three started");
  assert.equal(view.statusOf("Signed lease.pdf"), "Queued");
  view.click("Change Signed lease.pdf");
  await settle();
  assert.equal(view.statusOf("Signed lease.pdf"), "Needs choice");
  const type = view.row("Signed lease.pdf").querySelector("select");
  assert.ok(type);
  type.value = "amendment";
  type.dispatchEvent(new view.dom.window.Event("change", { bubbles: true }));
  await settle();
  assert.equal(view.statusOf("Signed lease.pdf"), "Needs choice", "a new type does not release the held file");
  view.click("Add as new file", view.row("Signed lease.pdf"));
  const answer = async () => {
    for (const call of [...engine.open])
      call.respond(
        Response.json(call.init.method === "PUT" ? {} : { document_id: crypto.randomUUID(), deal_id: dealId }, {
          status: 201,
        }),
      );
    await settle();
    await settle();
  };
  while (view.phases().some((phase) => phase !== "added")) await answer();
  const filing = engine.calls.at(-1);
  assert.equal(filing?.init.method, "POST");
  assert.deepEqual(
    [JSON.parse(String(filing?.init.body)).name, JSON.parse(String(filing?.init.body)).kind],
    ["Signed lease.pdf", "amendment"],
  );
});

test("Cancel stops one file and leaves the others uploading", async (t) => {
  const engine = heldEngine();
  const view = await open(t, engine.request);
  await drop(view, [pdf("Keep.pdf"), pdf("Stop.pdf")]);
  await until(() => engine.open.length === 2, "both uploading");
  view.click("Cancel Stop.pdf");
  await until(() => view.statusOf("Stop.pdf") === "Cancelled", "cancelled");
  assert.equal(engine.calls.filter(({ init }) => init.signal?.aborted).length, 1, "only the cancelled upload stops");
  engine.open[0]?.respond(Response.json({}, { status: 201 }));
  await until(() => engine.open.length === 1, "filing sent");
  engine.open[0]?.respond(Response.json({ document_id: "doc-keep", deal_id: dealId }, { status: 201 }));
  await until(() => view.statusOf("Keep.pdf") === "Added", "kept file added");
  assert.equal(view.summary(), "1 added · 1 cancelled");
});

test("a failed file retries with its own key, alone or with every failed file", async (t) => {
  let failing = true;
  const { filings, request } = engine((body) =>
    failing ? Response.json({ error: "file_not_uploaded" }, { status: 409 }) : filed(body),
  );
  const view = await open(t, request);
  await drop(view, [pdf("First.pdf"), pdf("Second.pdf"), pdf("Third.pdf")]);
  await until(() => view.phases().every((phase) => phase === "failed"), "all failed");
  assert.equal(view.statusOf("First.pdf"), "The file upload did not finish. Try again.");
  assert.equal(view.summary(), "3 failed");
  failing = false;
  view.click("Retry First.pdf");
  await until(() => view.statusOf("First.pdf") === "Added", "first retried");
  assert.equal(view.statusOf("Second.pdf"), "The file upload did not finish. Try again.");
  view.click("Retry all failed");
  await until(() => !view.panel.hasUnsavedChanges(), "all retried");
  assert.equal(view.summary(), "3 added");
  for (const name of ["First.pdf", "Second.pdf", "Third.pdf"]) {
    const keys = filings.filter((body) => body.name === name).map(({ idempotency_key }) => idempotency_key);
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1], `${name} keeps its key`);
  }
});

test("a dropped connection or a 503 is retried quietly with the same key", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let drops = 1;
  const { filings, request } = engine((body, attempt) =>
    attempt === 1 ? Response.json({ error: "engine_unavailable" }, { status: 503 }) : filed(body),
  );
  const sent: string[] = [];
  const view = await open(t, async (path: string, init: RequestInit) => {
    sent.push(path);
    if (path.endsWith("/documents") && drops-- > 0) throw new TypeError("Failed to fetch");
    return request(path, init);
  });
  await drop(view, [pdf("Flaky.pdf")]);
  await until(() => drops === 0 && view.statusOf("Flaky.pdf") === "Filing", "the first filing lost its connection");
  t.mock.timers.tick(500);
  await until(() => filings.length === 1, "the second try answered 503");
  assert.equal(view.statusOf("Flaky.pdf"), "Filing", "no failure shows while it retries");
  t.mock.timers.tick(1500);
  await until(() => view.statusOf("Flaky.pdf") === "Added", "added on the third try");
  assert.equal(filings.length, 2);
  assert.equal(filings[0]?.idempotency_key, filings[1]?.idempotency_key);
  assert.equal(sent.filter((path) => path.endsWith("/documents")).length, 3);
});

test("a filing that keeps failing stops after two quiet retries and offers Retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { filings, request } = engine(() => Response.json({}, { status: 502 }));
  const view = await open(t, request);
  await drop(view, [pdf("Down.pdf")]);
  await until(() => filings.length === 1, "first try");
  t.mock.timers.tick(500);
  await until(() => filings.length === 2, "second try");
  t.mock.timers.tick(1500);
  await until(() => view.phases()[0] === "failed", "gave up");
  assert.equal(filings.length, 3);
  assert.equal(view.statusOf("Down.pdf"), "Could not confirm the upload. Try again.");
  assert.ok(view.host.querySelector('button[aria-label="Retry Down.pdf"]'));
});

test("dragging files over the pane shows where to drop; text and links do not", async (t) => {
  const view = await open(t, engine().request);
  const overlay = () => view.pane.querySelector(".deal-drop-overlay");
  const text = view.drag("dragover", { types: ["text/plain"], files: [], items: [] });
  view.drag("dragenter", { types: ["text/uri-list"], files: [], items: [] });
  await settle();
  assert.equal(text.defaultPrevented, false);
  assert.equal(overlay()?.className, undefined);
  const files = view.host.ownerDocument.getElementById("files");
  assert.ok(files);
  view.drag("dragenter", fileDrop([]), files);
  view.drag("dragenter", fileDrop([]), files.querySelector("button") ?? files);
  await until(() => Boolean(overlay()), "the overlay shows");
  assert.equal(overlay()?.textContent, "Drop files or folders to upload to this deal");
  assert.ok(view.host.querySelector(".deal-file-drop[data-dragging]"));
  view.drag("dragleave", fileDrop([]), files);
  await settle();
  assert.ok(overlay(), "moving between parts of the pane keeps the overlay");
  view.drag("dragleave", fileDrop([]), files);
  await until(() => !overlay(), "the overlay goes");
});

test("pasting files while Documents shows queues them from any focus, but not while typing or in a dialog", async (t) => {
  const { filings, request } = engine();
  const view = await open(t, request);
  const page = view.dom.window.document;
  const paste = (target: Element, files: File[]) => {
    const event = new view.dom.window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files } });
    target.dispatchEvent(event);
    return event;
  };
  const tab = page.createElement("button");
  tab.id = "tab-documents";
  page.body.prepend(tab);
  const textarea = view.pane.querySelector("textarea");
  assert.ok(textarea);
  assert.equal(paste(textarea, [pdf("Typed.pdf")]).defaultPrevented, false);
  const editor = page.createElement("div");
  editor.setAttribute("contenteditable", "");
  editor.append(page.createElement("p"));
  view.pane.append(editor);
  assert.equal(paste(editor.firstElementChild ?? editor, [pdf("Edited.pdf")]).defaultPrevented, false);
  const dialog = page.createElement("dialog");
  dialog.setAttribute("open", "");
  page.body.append(dialog);
  assert.equal(paste(page.body, [pdf("Behind dialog.pdf")]).defaultPrevented, false);
  dialog.remove();
  view.pane.hidden = true;
  assert.equal(paste(page.body, [pdf("Other tab.pdf")]).defaultPrevented, false);
  await settle();
  assert.equal(view.rows().length, 0);
  view.pane.hidden = false;
  assert.equal(paste(tab, [pdf("From tab.pdf")]).defaultPrevented, true);
  assert.equal(paste(page.body, [pdf("From page.pdf")]).defaultPrevented, true);
  assert.equal(paste(page.body, []).defaultPrevented, false, "a paste without files is left alone");
  await until(() => filings.length === 2, "pasted files filed");
  assert.deepEqual(
    byName(filings).map(({ name }) => name),
    ["From page.pdf", "From tab.pdf"],
  );
});

test("closing or reloading the tab warns only while files are uploading or waiting", async (t) => {
  const engine = heldEngine();
  const view = await open(t, engine.request, [lease]);
  const unload = () => {
    const event = new view.dom.window.Event("beforeunload", { cancelable: true });
    view.dom.window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(unload(), false);
  await drop(view, [pdf("Slow.pdf"), pdf("Example Lease v2.pdf")]);
  await until(() => engine.open.length === 1, "uploading");
  assert.equal(unload(), true);
  engine.open[0]?.respond(Response.json({ sha256: "a".repeat(64) }, { status: 201 }));
  await until(() => engine.open.length === 1 && engine.open[0]?.init.method === "POST", "filing");
  engine.open[0]?.respond(filed({ name: "Slow.pdf" }));
  await until(() => view.statusOf("Slow.pdf") === "Added", "first file added");
  assert.equal(view.panel.hasUnsavedChanges(), true, "the newer lease waits for a choice");
  assert.equal(unload(), true);
  view.click("Cancel Example Lease v2.pdf");
  await until(() => !view.panel.hasUnsavedChanges(), "settled");
  assert.equal(unload(), false);
  await drop(view, [pdf("Late.pdf")]);
  await until(() => engine.open.length === 1, "uploading again");
  view.panel.dispose();
  assert.equal(unload(), false, "a closed deal page no longer holds the tab");
});

test("a cloud-only file downloaded and dropped again uploads without clearing the failed row", async (t) => {
  const { filings, request } = engine();
  const view = await open(t, request);
  const stamp = { type: "application/pdf", lastModified: 1_700_000_000_000 };
  const cloud = new File(["%PDF synthetic plan"], "Cloud plan.pdf", stamp);
  Object.defineProperty(cloud, "arrayBuffer", { value: async () => new ArrayBuffer(0) });
  await drop(view, [cloud]);
  await until(() => view.phases()[0] === "failed", "cloud-only refused");
  await drop(view, [new File(["%PDF synthetic plan"], "Cloud plan.pdf", stamp)]);
  await until(() => filings.length === 1, "downloaded copy filed");
  assert.deepEqual(view.phases(), ["failed", "added"]);
});

test("leaving warns only while files are uploading or waiting, and cancels them", async (t) => {
  const engine = heldEngine();
  const view = await open(t, engine.request);
  const asked: string[] = [];
  let answer = false;
  view.dom.window.confirm = (message?: string) => {
    asked.push(message ?? "");
    return answer;
  };
  assert.equal(view.panel.hasUnsavedChanges(), false);
  assert.equal(view.panel.confirmLeave(), true);
  await drop(view, [pdf("Slow.pdf")]);
  await until(() => engine.open.length === 1, "uploading");
  assert.equal(view.panel.hasUnsavedChanges(), true);
  assert.equal(view.panel.confirmLeave(), false);
  assert.deepEqual(asked, ["Leave this deal and cancel the uploads that have not finished?"]);
  answer = true;
  assert.equal(view.panel.confirmLeave(), true);
  await until(() => view.statusOf("Slow.pdf") === "Cancelled", "cancelled on leave");
  assert.equal(view.panel.hasUnsavedChanges(), false);
  assert.equal(view.panel.confirmLeave(), true);
  assert.equal(asked.length, 2);
});
