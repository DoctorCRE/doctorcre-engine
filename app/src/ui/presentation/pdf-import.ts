import type { CandidateInput, EvidenceRef, Fact, ListingFacts } from "../../../../shared/presentation-wire.ts";
import { dom } from "../dom.ts";
import {
  type Box,
  extractListings,
  type ListingCrop,
  type ListingExtraction,
  type ListingFile,
  type ListingRow,
  listingCandidate,
} from "./listing.ts";
import { listingLimits } from "./pdf-source.ts";
import type { ListingReply, ListingRequest, ReadResult, RenderedImage } from "./pdf-worker.ts";
import { PresentationRequestError, type PresentationWorkspace } from "./workspace.ts";

export type ListingReader = {
  read(bytes: Uint8Array): Promise<ReadResult>;
  render(page: number, box: Box | null): Promise<RenderedImage>;
  close(): void;
};
type Request = (path: string, init: RequestInit) => Promise<Response>;
type Offering = CandidateInput["offering"];
type Rate = Extract<NonNullable<ListingFacts["leaseRate"]>, { state: "sourced" }>["value"];

const offerings: [Offering, string][] = [
  ["lease", "Lease"],
  ["sale", "Sale"],
  ["sale_and_lease", "Sale and lease"],
];
const bases: [Rate["basis"], string][] = [
  ["nnn", "NNN"],
  ["all_in", "Full service"],
  ["base", "Base"],
];
const factLabels: [keyof ListingFacts, string][] = [
  ["offeredArea", "Offered area"],
  ["buildingArea", "Building area"],
  ["landArea", "Land area"],
  ["leaseRate", "Lease rate"],
  ["salePrice", "Sale price"],
  ["yearBuilt", "Year built"],
  ["use", "Use"],
  ["parking", "Parking"],
  ["availability", "Available"],
];
const basisNames = { nnn: "NNN", all_in: "full service", base: "base", cam: "CAM" };
const batchLimit = 100;
const handHint = "or enter its properties by hand below.";
const failures = {
  encrypted: `This PDF is password-protected. Save an unlocked copy from the listing site and add it again, ${handHint}`,
  corrupt: `This PDF could not be read. Download it again from the listing site, ${handHint}`,
  too_large: `This PDF has too many pages or too much text to read here. Split it and add the parts, ${handHint}`,
};

/** Reads listing PDFs in the dedicated worker; a stuck read ends the worker. */
export function workerListingReader(url: URL | string): ListingReader {
  const worker = new Worker(url, { type: "module", name: "listing-pdf" });
  const pending = new Map<number, (reply: ListingReply | undefined) => void>();
  let next = 0;
  const stop = () => {
    worker.terminate();
    for (const settle of pending.values()) settle(undefined);
    pending.clear();
  };
  worker.addEventListener("message", ({ data }: MessageEvent<ListingReply>) => {
    pending.get(data.id)?.(data);
    pending.delete(data.id);
  });
  worker.addEventListener("error", stop);
  function call(request: ListingRequest, transfer: Transferable[] = []) {
    return new Promise<ListingReply | undefined>((settle) => {
      // eslint-disable-next-line no-restricted-syntax -- One timer per request, cleared on reply; stop ends a read stuck past 60 seconds.
      const timer = setTimeout(stop, 60_000);
      pending.set(request.id, (reply) => {
        clearTimeout(timer);
        settle(reply);
      });
      worker.postMessage(request, transfer);
    });
  }
  return {
    async read(bytes) {
      const reply = await call({ id: next++, type: "read", bytes }, [bytes.buffer]);
      return reply?.type === "read" ? reply.result : { failure: "corrupt" };
    },
    async render(page, box) {
      const reply = await call({ id: next++, type: "render", page, box });
      if (reply?.type !== "render") throw new Error("Could not render the page");
      return reply.image;
    },
    close: stop,
  };
}

const money = (amount: number, digits = 0) =>
  `$${amount.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

type FactValue = Extract<NonNullable<ListingFacts[keyof ListingFacts]>, { state: "sourced" }>["value"];

function rateText({ amount, unit, period, basis }: Rate) {
  const amounts = [amount].flat().map((value) => money(value, 2));
  return `${amounts.join("–")}${unit === "USD_per_sq_ft" ? "/SF" : ""}/${period === "year" ? "yr" : "mo"} ${basisNames[basis]}`;
}

function valueText(value: FactValue) {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.join(", ");
  if ("period" in value) return rateText(value);
  if (value.unit === "USD") return money(value.amount);
  if (value.unit === "USD_per_sq_ft") return `${money(value.amount, 2)}/SF`;
  return `${value.amount.toLocaleString("en-US")} ${value.unit === "acre" ? "acres" : "sq ft"}`;
}

function factText(facts: ListingFacts, field: keyof ListingFacts) {
  const fact = facts[field];
  if (fact?.state !== "sourced") return;
  const pages = [...new Set(fact.evidence.flatMap((source) => (source.kind === "listing" ? [source.page] : [])))];
  return `${valueText(fact.value)}${pages.length ? ` · page ${pages.join(", ")}` : ""}`;
}

function title({ identity }: Pick<ListingRow, "identity">) {
  const { street } = identity.address;
  if (!street) return "Address needed";
  return identity.suite ? `${street}, Suite ${identity.suite}` : street;
}

function isPdf(bytes: Uint8Array) {
  return new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");
}

function refusalOf(file: File) {
  if (!file.size) return "Choose a file that is not empty.";
  if (file.size > listingLimits.bytes) return "Choose a PDF no larger than 25 MB.";
  if (!file.name.trim().toLowerCase().endsWith(".pdf")) return "Choose a PDF listing report.";
}

async function digestOf(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function stagingMessage(error: unknown) {
  if (error instanceof PresentationRequestError && error.status === 409)
    return "Another partner changed the draft. Check the staged list and stage again.";
  if (error instanceof PresentationRequestError && error.status === 422)
    return "Could not stage: the file or an image is not filed on this deal, or a value is out of range. Add the PDF again or correct the values.";
  return "Could not stage. Try again.";
}

export function mountListingImport(
  host: HTMLElement,
  workspace: PresentationWorkspace,
  { request, createReader }: { request: Request; createReader: () => ListingReader },
) {
  const { el } = dom(host.ownerDocument);
  const readers = new Set<ListingReader>();
  const input = el("input", { type: "file", accept: ".pdf,application/pdf", multiple: "" });
  const files = el("ol", { class: "presentation-import-files", "aria-label": "Listing PDFs" });
  const section = el(
    "section",
    { class: "presentation-import", "aria-label": "Bring in listing PDFs" },
    el("label", null, "Add listing PDFs", input),
    files,
  );

  async function busy(card: HTMLElement, run: () => Promise<void>) {
    card.setAttribute("aria-busy", "true");
    try {
      await run();
    } finally {
      card.setAttribute("aria-busy", "false");
    }
  }

  /** Files the report through the deal document routes as "other", so lease review never picks it up. */
  async function fileOnDeal(name: string, bytes: ArrayBuffer, digest: string) {
    const upload = await request(`/api/engine/files/${digest}`, {
      method: "PUT",
      body: bytes,
      headers: { "content-type": "application/octet-stream" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!upload.ok) return;
    const filed = await request(`/api/engine/deals/${encodeURIComponent(workspace.deal)}/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotency_key: crypto.randomUUID(), sha256: digest, name: name.trim(), kind: "other" }),
      signal: AbortSignal.timeout(15_000),
    });
    const body: { document_id?: unknown } = filed.ok ? await filed.json() : {};
    return typeof body.document_id === "string" ? body.document_id : undefined;
  }

  async function uploadCrop(file: ListingFile, reader: ListingReader, crop: ListingCrop) {
    const right = Math.min(crop.box.x + crop.box.width, crop.pageWidth);
    const bottom = Math.min(crop.box.y + crop.box.height, crop.pageHeight);
    const x = Math.max(0, crop.box.x);
    const y = Math.max(0, crop.box.y);
    const bounds = { x, y, width: right - x, height: bottom - y };
    const image = await reader.render(crop.page, bounds);
    const metadata = {
      documentId: file.documentId,
      documentDigest: file.digest,
      page: crop.page,
      pageWidth: crop.pageWidth,
      pageHeight: crop.pageHeight,
      bounds,
      contentType: image.contentType,
      sha256: await digestOf(image.bytes.slice().buffer),
      bytes: image.bytes.byteLength,
      pixelWidth: image.pixelWidth,
      pixelHeight: image.pixelHeight,
    };
    const form = new FormData();
    form.append("metadata", JSON.stringify(metadata));
    form.append("image", new File([image.bytes.slice()], `page-${crop.page}`, { type: image.contentType }));
    const response = await request(`/api/engine/deals/${encodeURIComponent(workspace.deal)}/presentation/crops`, {
      method: "POST",
      body: form,
    });
    if (!response.ok) throw new PresentationRequestError(response.status);
    const { cropId }: { cropId: string } = await response.json();
    return cropId;
  }

  async function stage(candidates: CandidateInput[]) {
    // eslint-disable-next-line no-restricted-syntax -- Saves each batch once, max 100 candidates per save.
    for (let start = 0; start < candidates.length; start += batchLimit)
      await workspace.stage({ schemaVersion: 1, candidates: candidates.slice(start, start + batchLimit) });
  }

  function rowEditor(row: ListingRow, crops: ListingCrop[]) {
    const street = el("input", { name: "street", maxlength: 300, value: row.identity.address.street });
    const suite = el("input", { name: "suite", maxlength: 300, value: row.identity.suite ?? "" });
    const offering = el(
      "select",
      { name: "offering" },
      el("option", { value: "" }, "Choose an offering"),
      offerings.map(([value, label]) => el("option", { value }, label)),
    );
    offering.value = row.offering ?? "";
    const accept = el("input", { type: "checkbox", name: "accept" });
    accept.checked = Boolean(row.identity.address.street && row.offering);
    const ordered = crops
      .map((crop, index) => ({ crop, index }))
      .filter(({ crop }) => crop.row === row.anchor || crop.row === null)
      .sort((a, b) => Number(b.crop.row === row.anchor) - Number(a.crop.row === row.anchor));
    const cropBoxes = ordered.map(({ crop, index }) => {
      const box = el("input", { type: "checkbox", name: "crop", "data-crop": index });
      box.checked = crop.row === row.anchor;
      return { box, index };
    });
    const facts = factLabels.flatMap(([field, label]) => {
      const text = factText(row.facts, field);
      return text ? [el("li", null, `${label}: ${text}`)] : [];
    });
    const fieldset = el(
      "fieldset",
      { "data-anchor": row.anchor },
      el("legend", null, title(row)),
      el("label", null, accept, " Stage this property"),
      el("label", null, "Street address", street),
      el("label", null, "Suite", suite),
      el("label", null, "Offering", offering),
      el("p", null, row.anchor),
      facts.length ? el("ul", { "aria-label": "Facts from the report" }, facts) : null,
      row.unresolved.length
        ? el(
            "div",
            null,
            el("p", null, "Not used; check the source:"),
            el(
              "ul",
              null,
              row.unresolved.map(({ label, text, page }) => el("li", null, `${label}: “${text}” · page ${page}`)),
            ),
          )
        : null,
      ordered.map(({ crop }, position) =>
        el(
          "label",
          null,
          cropBoxes[position]?.box,
          ` ${crop.kind === "floor_plan" ? "Floor plan" : "Photo"} from page ${crop.page} (held for client use until approved)`,
        ),
      ),
    );
    return {
      fieldset,
      selected() {
        const value = offerings.find(([option]) => option === offering.value)?.[0];
        const streetText = street.value.trim();
        if (!accept.checked || !value || !streetText) return;
        const suiteText = suite.value.trim();
        const identity = {
          ...row.identity,
          address: { ...row.identity.address, street: streetText },
          suite: suiteText || undefined,
        };
        return {
          row: { ...row, identity, offering: value },
          crops: cropBoxes.filter(({ box }) => box.checked).map(({ index }) => index),
        };
      },
    };
  }

  function manualCapture(card: HTMLElement, status: HTMLElement, name: string, file: ListingFile, pages: number) {
    const text = (field: string, label: string) =>
      el("label", null, label, el("input", { name: field, maxlength: 300 }));
    const select = (field: string, label: string, options: readonly (readonly [string, string])[]) =>
      el(
        "label",
        null,
        label,
        el(
          "select",
          { name: field },
          options.map(([value, text]) => el("option", { value }, text)),
        ),
      );
    const form = el(
      "form",
      { class: "presentation-import-manual" },
      text("street", "Street address"),
      text("suite", "Suite"),
      select("offering", "Offering", [["", "Choose an offering"], ...offerings]),
      select("page", "Source page", [
        ["", "Not specified"],
        ...Array.from({ length: pages }, (_, index): [string, string] => [String(index + 1), `Page ${index + 1}`]),
      ]),
      text("offeredArea", "Offered area (sq ft)"),
      text("salePrice", "Sale price ($)"),
      text("leaseRate", "Lease rate ($/SF/yr)"),
      select("basis", "Lease rate basis", [...bases]),
      el("button", { type: "submit", class: "btn" }, "Stage property"),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = (field: string) =>
        form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${field}"]`)?.value.trim() ?? "";
      const amount = (field: string) => {
        const parsed = Number(value(field).replace(/[$,]/g, ""));
        return value(field) && parsed > 0 ? parsed : undefined;
      };
      const offering = offerings.find(([option]) => option === value("offering"))?.[0];
      const street = value("street");
      if (!street || !offering) {
        status.textContent = "Enter the street address and offering.";
        return;
      }
      const page = value("page");
      const evidence: EvidenceRef = {
        kind: "partner",
        rowKey: crypto.randomUUID(),
        attestation: `Entered by a partner from ${page ? `page ${page} of ` : ""}${name}`.slice(0, 2400),
        documentId: file.documentId,
      };
      function sourced<T>(value: T): Fact<T> {
        return { state: "sourced", value, evidence: [evidence] };
      }
      const area = amount("offeredArea");
      const price = amount("salePrice");
      const rate = amount("leaseRate");
      const basis = bases.find(([option]) => option === value("basis"))?.[0] ?? "nnn";
      const facts: ListingFacts = {};
      if (area) facts.offeredArea = sourced({ amount: area, unit: "sq_ft" });
      if (price) facts.salePrice = sourced({ amount: price, unit: "USD" });
      if (rate) facts.leaseRate = sourced({ amount: rate, unit: "USD_per_sq_ft", period: "year", basis });
      const candidate: CandidateInput = {
        source: evidence,
        identity: { address: { street }, suite: value("suite") || undefined },
        offering,
        facts,
        media: [],
      };
      void busy(card, async () => {
        try {
          await stage([candidate]);
          form.reset();
          status.textContent = `Staged ${street} from ${name}.`;
        } catch (error) {
          status.textContent = stagingMessage(error);
        }
      });
    });
    return form;
  }

  function sourcePages(card: HTMLElement, reader: ListingReader, name: string, pages: number) {
    const gallery = el("div", { class: "presentation-import-pages" });
    const show = el("button", { type: "button", class: "btn btn-quiet" }, "Show source pages");
    async function pageImage(page: number) {
      try {
        const image = await reader.render(page, null);
        return el("img", {
          alt: `Page ${page} of ${name}`,
          src: URL.createObjectURL(new Blob([image.bytes.slice()], { type: image.contentType })),
          width: image.pixelWidth,
          height: image.pixelHeight,
        });
      } catch {
        return el("p", null, `Page ${page} could not be shown.`);
      }
    }
    show.addEventListener("click", () => {
      show.disabled = true;
      void busy(card, async () => {
        // eslint-disable-next-line no-restricted-syntax -- Renders each page once, only after the partner asks.
        for (let page = 1; page <= pages; page++) {
          gallery.append(await pageImage(page));
        }
      });
    });
    return [show, gallery];
  }

  function review(
    card: HTMLElement,
    status: HTMLElement,
    file: ListingFile,
    reader: ListingReader,
    extraction: ListingExtraction,
  ) {
    const editors = extraction.rows.map((row) => rowEditor(row, extraction.crops));
    const submit = el("button", { type: "submit", class: "btn" }, "Stage selected properties");
    const form = el(
      "form",
      null,
      editors.map(({ fieldset }) => fieldset),
      extraction.rows.length ? submit : null,
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const chosen = editors.flatMap((editor) => {
        const selected = editor.selected();
        return selected ? [{ editor, ...selected }] : [];
      });
      if (!chosen.length) {
        status.textContent = "Choose at least one property with a street address and offering.";
        return;
      }
      submit.disabled = true;
      void busy(card, async () => {
        try {
          const cropIds = new Map<number, string>();
          // eslint-disable-next-line no-restricted-syntax -- Uploads each chosen crop once, only for checked rows.
          for (const index of new Set(chosen.flatMap(({ crops }) => crops))) {
            const crop = extraction.crops[index];
            if (crop) cropIds.set(index, await uploadCrop(file, reader, crop));
          }
          await stage(
            chosen.map(({ row, crops }) =>
              listingCandidate(
                row,
                file,
                extraction.provider,
                crops.flatMap((index): CandidateInput["media"] => {
                  const cropId = cropIds.get(index);
                  const kind = extraction.crops[index]?.kind;
                  return cropId && kind ? [{ cropId, kind, approval: "held" }] : [];
                }),
              ),
            ),
          );
          for (const { editor } of chosen) editor.fieldset.disabled = true;
          status.textContent = `Staged ${chosen.length} ${chosen.length === 1 ? "property" : "properties"}.`;
        } catch (error) {
          status.textContent = stagingMessage(error);
        } finally {
          submit.disabled = false;
        }
      });
    });
    return form;
  }

  async function addFile(file: File) {
    const status = el("p", { role: "status" }, "Checking…");
    const card = el("li", { "data-file": file.name, "aria-busy": "true" }, el("h4", null, file.name), status);
    files.append(card);
    await busy(card, async () => {
      const refusal = refusalOf(file);
      const bytes = refusal ? undefined : await file.arrayBuffer();
      if (!bytes || !isPdf(new Uint8Array(bytes))) {
        status.textContent = refusal ?? "Choose a PDF listing report.";
        return;
      }
      status.textContent = "Filing on this deal…";
      const digest = await digestOf(bytes);
      let documentId: string | undefined;
      try {
        documentId = await fileOnDeal(file.name, bytes, digest);
      } catch {
        documentId = undefined;
      }
      if (!documentId) {
        status.textContent = "Could not file this PDF on the deal. Try again.";
        return;
      }
      const filed = { documentId, digest };
      status.textContent = "Reading the report…";
      const reader = createReader();
      readers.add(reader);
      const read = await reader.read(new Uint8Array(bytes));
      const pages = "pages" in read ? read.pages.length : 0;
      const manual = manualCapture(card, status, file.name, filed, pages);
      const handEntry = el("details", null, el("summary", null, "Enter a property by hand"), manual);
      if (!("pages" in read)) {
        status.textContent = failures[read.failure];
        handEntry.open = true;
        card.append(handEntry);
        return;
      }
      const extraction = extractListings(read.pages, filed);
      const found = extraction.rows.length;
      status.textContent = extraction.textless
        ? `This PDF has no readable text. Show the source pages and enter each property by hand below.`
        : `${extraction.recognized ? `Recognized as ${extraction.provider}` : "Layout not recognized; check each value"} · ${found} ${found === 1 ? "property" : "properties"} found.`;
      handEntry.open = extraction.textless || !found;
      card.append(
        ...sourcePages(card, reader, file.name, pages),
        review(card, status, filed, reader, extraction),
        handEntry,
      );
    });
  }

  input.addEventListener("change", () => {
    void add([...(input.files ?? [])]);
    input.value = "";
  });
  section.addEventListener("dragover", (event) => event.preventDefault());
  section.addEventListener("drop", (event) => {
    event.preventDefault();
    void add([...(event.dataTransfer?.files ?? [])]);
  });
  host.append(section);

  async function add(chosen: File[]) {
    // eslint-disable-next-line no-restricted-syntax -- Reads each file the partner chose once, one at a time.
    for (const file of chosen) await addFile(file);
  }
  return {
    add,
    close() {
      for (const reader of readers) reader.close();
      readers.clear();
      section.remove();
    },
  };
}
