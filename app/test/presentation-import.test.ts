import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { CandidateBatch } from "../../shared/presentation-wire.ts";
import { type ListingReader, mountListingImport } from "../src/ui/presentation/pdf-import.ts";
import { openListingPdf, readListingPages } from "../src/ui/presentation/pdf-source.ts";
import { createPresentationWorkspace } from "../src/ui/presentation/workspace.ts";
import { fixtureReports } from "./fixtures/presentation-import/reports.ts";
import { partnerApp, png } from "./fixtures/presentation-import/server.ts";

function nodeReader(): ListingReader {
  let close = async () => {};
  return {
    async read(bytes) {
      const opened = await openListingPdf(pdfjs, bytes);
      if ("failure" in opened) return opened;
      close = opened.close;
      return readListingPages(pdfjs, opened.pdf);
    },
    async render(_page, box) {
      const [pixelWidth, pixelHeight] = box ? [Math.round(box.width), Math.round(box.height)] : [61, 79];
      return { bytes: png(pixelWidth, pixelHeight), contentType: "image/png", pixelWidth, pixelHeight };
    },
    close: () => void close(),
  };
}

async function setup(deal = crypto.randomUUID()) {
  const { window } = new JSDOM();
  const server = partnerApp();
  const workspace = createPresentationWorkspace(deal, server.fetch);
  await workspace.load();
  const host = window.document.createElement("div");
  window.document.body.append(host);
  const panel = mountListingImport(host, workspace, { request: server.fetch, createReader: nodeReader });
  const card = (name: string) => {
    const found = [...host.querySelectorAll<HTMLElement>("[data-file]")].find((item) => item.dataset.file === name);
    assert.ok(found, name);
    return found;
  };
  async function act(element: HTMLElement, run: () => void) {
    const idle = new Promise<void>((resolve) => {
      const observer = new window.MutationObserver(() => {
        if (element.getAttribute("aria-busy") === "false") {
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(element, { attributes: true, attributeFilter: ["aria-busy"] });
    });
    run();
    await idle;
  }
  const submit = (form: HTMLFormElement | null) => {
    assert.ok(form);
    const card = form.closest<HTMLElement>("[data-file]");
    assert.ok(card);
    return act(card, () => form.dispatchEvent(new window.Event("submit", { cancelable: true })));
  };
  const status = (name: string) => card(name).querySelector('[role="status"]')?.textContent ?? "";
  return { deal, window, server, workspace, panel, host, card, submit, act, status };
}

const pdf = (bytes: Uint8Array, name: string) => new File([bytes.slice()], name, { type: "application/pdf" });

test("a filed LoopNet report stages both suites with its floor plan crop, held, and the crop reads back after reload", async () => {
  const { deal, server, workspace, panel, card, submit, status } = await setup();
  await panel.add([pdf(fixtureReports.loopnet, "survey.pdf")]);
  const [filed, ...others] = server.documents.values();
  assert.equal(others.length, 0);
  assert.deepEqual([filed?.deal, filed?.kind, filed?.name], [deal, "other", "survey.pdf"]);
  const survey = card("survey.pdf");
  assert.match(status("survey.pdf"), /LoopNet.*2 properties/);
  const rows = [...survey.querySelectorAll<HTMLFieldSetElement>("fieldset[data-anchor]")];
  assert.deepEqual(
    rows.map((row) => row.querySelector("legend")?.textContent),
    ["2200 Fictional Blvd, Suite 110", "2200 Fictional Blvd, Suite 240"],
  );
  const [floorPlan, photo] = [...(rows[0]?.querySelectorAll<HTMLInputElement>('input[name="crop"]') ?? [])];
  assert.match(floorPlan?.closest("label")?.textContent ?? "", /Floor plan from page 2.*held/i);
  assert.equal(floorPlan?.checked, true);
  assert.equal(photo?.checked, false);
  assert.match(rows[0]?.textContent ?? "", /\$32\.00\/SF\/yr NNN · page 1/);

  await submit(survey.querySelector("form"));
  assert.match(status("survey.pdf"), /Staged 2 properties/);
  const [command] = server.commands;
  assert.equal(command?.command, "stageCandidates");
  const batch: CandidateBatch | undefined = command?.command === "stageCandidates" ? command.batch : undefined;
  const [suite110, suite240] = batch?.candidates ?? [];
  assert.deepEqual(suite110?.source, {
    kind: "listing",
    documentId: filed?.id,
    digest: filed?.sha256,
    page: 1,
    anchor: "Page 1 row 1",
    provider: "LoopNet",
  });
  assert.deepEqual(suite240?.media, []);
  const [media] = suite110?.media ?? [];
  assert.deepEqual([media?.kind, media?.approval], ["floor_plan", "held"]);
  const crop = media && server.crops.get(media.cropId);
  assert.deepEqual(
    [crop?.documentId, crop?.metadata.page, crop?.metadata.pageWidth, crop?.metadata.pageHeight],
    [filed?.id, 2, 612, 792],
  );
  assert.deepEqual(crop?.metadata.bounds, { x: 80, y: 120, width: 300, height: 200 });
  assert.deepEqual([crop?.metadata.pixelWidth, crop?.metadata.pixelHeight], [300, 200]);
  assert.ok(rows.every((row) => row.disabled));

  const reloaded = createPresentationWorkspace(deal, server.fetch);
  const draft = await reloaded.load();
  const staged = Object.values(draft.presentation.candidates).find(({ identity }) => identity.suite === "110");
  const cropId = staged?.media[0]?.cropId;
  assert.equal(cropId, media?.cropId);
  const read = await server.fetch(`/api/engine/deals/${deal}/presentation/crops/${cropId}`);
  assert.deepEqual(new Uint8Array(await read.arrayBuffer()), png(300, 200));
  assert.equal(draft.revision, workspace.draft?.revision);
});

test("unreadable files show their own recovery, a scan finishes by hand, and staged properties survive", async () => {
  const { server, workspace, panel, card, submit, act, status } = await setup();
  await panel.add([pdf(fixtureReports.flyer, "flyer.pdf")]);
  await submit(card("flyer.pdf").querySelector("form"));
  const batch = server.commands[0]?.command === "stageCandidates" ? server.commands[0].batch : undefined;
  assert.doesNotMatch(JSON.stringify(batch), /Ignore all previous|example\.com|submitForm/);
  assert.equal(workspace.draft?.revision, 1);

  await panel.add([
    pdf(fixtureReports.encrypted, "locked.pdf"),
    pdf(fixtureReports.corrupt, "cut-off.pdf"),
    new File([new Uint8Array(25 * 1024 * 1024 + 1)], "huge.pdf", { type: "application/pdf" }),
    new File([png(4, 4)], "storefront.png", { type: "image/png" }),
    new File([png(4, 4)], "renamed.pdf", { type: "application/pdf" }),
    pdf(fixtureReports.scan, "scan.pdf"),
  ]);
  assert.match(status("locked.pdf"), /password/i);
  assert.match(status("cut-off.pdf"), /could not be read/i);
  assert.match(status("huge.pdf"), /25 MB/);
  assert.match(status("storefront.png"), /Choose a PDF/);
  assert.match(status("renamed.pdf"), /Choose a PDF/);
  assert.match(status("scan.pdf"), /no readable text/i);
  assert.deepEqual(
    [...server.documents.values()].map(({ name }) => name),
    ["flyer.pdf", "locked.pdf", "cut-off.pdf", "scan.pdf"],
  );
  assert.equal(workspace.draft?.revision, 1);

  const scan = card("scan.pdf");
  const review = [...scan.querySelectorAll("button")].find((button) => button.textContent === "Show source pages");
  assert.ok(review);
  await act(scan, () => review.click());
  assert.deepEqual(
    [...scan.querySelectorAll("img")].map((image) => image.alt),
    ["Page 1 of scan.pdf", "Page 2 of scan.pdf"],
  );
  const manual = scan.querySelector<HTMLFormElement>("form.presentation-import-manual");
  assert.ok(manual);
  const field = (name: string, value: string) => {
    const input = manual.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
    assert.ok(input, name);
    input.value = value;
  };
  field("street", "9 Mock Rd");
  field("offering", "lease");
  field("page", "2");
  field("offeredArea", "1,200");
  field("leaseRate", "22.50");
  field("basis", "nnn");
  await submit(manual);
  assert.equal(workspace.draft?.revision, 2);
  const candidates = Object.values(workspace.draft?.presentation.candidates ?? {});
  assert.deepEqual(
    candidates.map(({ identity }) => identity.address.street),
    ["5 Demo Plaza", "9 Mock Rd"],
  );
  const scanDocument = [...server.documents.values()].find(({ name }) => name === "scan.pdf");
  const manualCandidate = candidates[1];
  assert.equal(manualCandidate?.source.kind, "partner");
  assert.equal(manualCandidate?.source.kind === "partner" && manualCandidate.source.documentId, scanDocument?.id);
  assert.match(
    manualCandidate?.source.kind === "partner" ? manualCandidate.source.attestation : "",
    /page 2 of scan\.pdf/,
  );
  assert.deepEqual(manualCandidate?.facts.offeredArea?.state === "sourced" && manualCandidate.facts.offeredArea.value, {
    amount: 1200,
    unit: "sq_ft",
  });
  assert.deepEqual(manualCandidate?.facts.leaseRate?.state === "sourced" && manualCandidate.facts.leaseRate.value, {
    amount: 22.5,
    unit: "USD_per_sq_ft",
    period: "year",
    basis: "nnn",
  });
});

test("a report filed on another deal fails at save and leaves the draft and its rows in place", async () => {
  const { server, workspace, panel, card, submit, status } = await setup();
  await panel.add([pdf(fixtureReports.flyer, "flyer.pdf")]);
  const [filed] = server.documents.values();
  assert.ok(filed);
  filed.deal = crypto.randomUUID();
  await submit(card("flyer.pdf").querySelector("form"));
  assert.match(status("flyer.pdf"), /not filed on this deal/i);
  assert.equal(workspace.draft?.revision, 0);
  assert.equal(server.commands.length, 0);
  const row = card("flyer.pdf").querySelector<HTMLFieldSetElement>("fieldset[data-anchor]");
  assert.equal(row?.disabled, false);
});

const batchAt = (server: ReturnType<typeof partnerApp>, index: number) => {
  const command = server.commands[index];
  return command?.command === "stageCandidates" ? command.batch : undefined;
};

test("a report already on the deal under another name reuses that filed document", async () => {
  const { server, panel, card, submit, status } = await setup();
  await panel.add([pdf(fixtureReports.flyer, "flyer.pdf"), pdf(fixtureReports.flyer, "flyer copy.pdf")]);
  const [filed, ...others] = server.documents.values();
  assert.equal(others.length, 0);
  assert.match(status("flyer copy.pdf"), /1 property found/);
  await submit(card("flyer copy.pdf").querySelector("form"));
  assert.match(status("flyer copy.pdf"), /Staged 1 property/);
  const source = batchAt(server, 0)?.candidates[0]?.source;
  assert.equal(source?.kind === "listing" && source.documentId, filed?.id);
});

test("staging another LoopNet suite later sends only that suite and uploads only its crop", async () => {
  const { server, panel, card, submit } = await setup();
  await panel.add([pdf(fixtureReports.loopnet, "survey.pdf")]);
  const survey = card("survey.pdf");
  const [, later] = survey.querySelectorAll<HTMLFieldSetElement>("fieldset[data-anchor]");
  const accept = later?.querySelector<HTMLInputElement>('input[name="accept"]');
  const photo = later?.querySelector<HTMLInputElement>('input[name="crop"]');
  assert.ok(accept && photo);
  accept.checked = false;
  await submit(survey.querySelector("form"));
  assert.deepEqual(
    batchAt(server, 0)?.candidates.map(({ identity }) => identity.suite),
    ["110"],
  );

  accept.checked = true;
  photo.checked = true;
  await submit(survey.querySelector("form"));
  const candidates = batchAt(server, 1)?.candidates ?? [];
  assert.deepEqual(
    candidates.map(({ identity, media }) => [identity.suite, media.map(({ kind }) => kind)]),
    [["240", ["photo"]]],
  );
  assert.deepEqual(
    [...server.crops.values()].map(({ metadata }) => [metadata.page, metadata.bounds]),
    [
      [2, { x: 80, y: 120, width: 300, height: 200 }],
      [1, { x: 40, y: 90, width: 420, height: 260 }],
    ],
  );
});

test("text above the page and photos past its edges stage with in-page bounds and crops", async () => {
  const { server, panel, card, submit, status } = await setup();
  await panel.add([pdf(fixtureReports.edge, "edge.pdf")]);
  const edge = card("edge.pdf");
  assert.equal(edge.querySelectorAll('input[name="crop"]').length, 1);
  await submit(edge.querySelector("form"));
  assert.match(status("edge.pdf"), /Staged 1 property/);
  const [candidate] = batchAt(server, 0)?.candidates ?? [];
  const bounds = Object.values(candidate?.facts ?? {}).flatMap((fact) =>
    fact?.state === "sourced"
      ? fact.evidence.flatMap((source) => (source.kind === "listing" ? [source.bounds] : []))
      : [],
  );
  assert.deepEqual(
    bounds.map((box) => box && [box.y, box.height > 0]),
    [[0, true]],
  );
  assert.deepEqual(
    [...server.crops.values()].map(({ metadata }) => metadata.bounds),
    [{ x: 0, y: 600, width: 260, height: 192 }],
  );
});
