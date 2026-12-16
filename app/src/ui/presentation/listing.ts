import type { CandidateInput, EvidenceRef, ListingFacts } from "../../../../shared/presentation-wire.ts";

export type Box = { x: number; y: number; width: number; height: number };
export type SourcePage = {
  page: number;
  width: number;
  height: number;
  spans: { text: string; box: Box }[];
  images: Box[];
  drawing: Box | null;
};
type Offering = CandidateInput["offering"];
type Identity = CandidateInput["identity"];
type Unresolved = { page: number; label: string; text: string; box: Box };
export type ListingRow = {
  anchor: string;
  page: number;
  identity: Identity;
  offering: Offering | null;
  facts: ListingFacts;
  unresolved: Unresolved[];
};
export type ListingCrop = {
  page: number;
  box: Box;
  pageWidth: number;
  pageHeight: number;
  kind: "photo" | "floor_plan";
  row: string | null;
};
export type ListingExtraction = {
  provider: string;
  recognized: boolean;
  rows: ListingRow[];
  crops: ListingCrop[];
  textless: boolean;
};
export type ListingFile = { documentId: string; digest: string };

type Sourced<K extends FactKey> = Extract<NonNullable<ListingFacts[K]>, { state: "sourced" }>["value"];
type FactKey =
  | "offeredArea"
  | "buildingArea"
  | "landArea"
  | "leaseRate"
  | "salePrice"
  | "yearBuilt"
  | "use"
  | "parking"
  | "availability";
type Field = FactKey | "address" | "suite" | "basis";
type Cell = { text: string; box: Box };
type Line = { page: number; y: number; height: number; cells: Cell[] };

const providers: [string, RegExp][] = [
  ["CoStar", /\bcostar\b/i],
  ["LoopNet", /\bloopnet\b/i],
  ["Crexi", /\bcrexi\b/i],
];
const generic = "Listing flyer";

const fieldLabels: [Field, RegExp][] = [
  ["address", /^(property )?address$/],
  ["suite", /^(suite|space|unit)$/],
  ["offeredArea", /^(sf available|available sf|size|space available|rsf)$/],
  ["buildingArea", /^(building size|building sf|rba)$/],
  ["landArea", /^(lot size|land area)$/],
  ["leaseRate", /^(rent\/sf\/yr|rental rate|asking rent|lease rate)$/],
  ["basis", /^(services?|service type|lease type)$/],
  ["salePrice", /^(sale price|asking price)$/],
  ["yearBuilt", /^year built$/],
  ["use", /^(property type|space use)$/],
  ["parking", /^parking$/],
  ["availability", /^(available|availability)$/],
];
const basisWords: [Sourced<"leaseRate">["basis"], RegExp][] = [
  ["nnn", /^(nnn|triple net)$/],
  ["all_in", /^(full service|full service gross|gross|all in)$/],
  ["base", /^base$/],
];

const words = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
const fieldOf = (label: string) => fieldLabels.find(([, pattern]) => pattern.test(words(label)))?.[0];
const number = (text: string) => Number(text.replace(/,/g, ""));

function basisOf(text: string) {
  return basisWords.find(([, pattern]) => pattern.test(words(text)))?.[0];
}

function area(text: string, label: string): Sourced<"offeredArea"> | undefined {
  const match = /^([\d,]+(?:\.\d+)?)\s*(sf|rsf|sq\.? ?ft\.?|square feet|ac|acres?)?$/i.exec(text.trim());
  if (!match?.[1]) return;
  const unit = match[2] ?? (/\bsf\b/i.test(label) ? "sf" : undefined);
  if (!unit) return;
  const amount = number(match[1]);
  if (!(amount > 0)) return;
  return { amount, unit: /^ac/i.test(unit) ? "acre" : "sq_ft" };
}

function leaseRate(text: string, label: string, basisText: string): Sourced<"leaseRate"> | undefined {
  const units = text.includes("/") ? "" : (/\/.*$/.exec(label)?.[0] ?? "");
  const match =
    /^\$\s?([\d,]+(?:\.\d+)?)(?:\s*-\s*\$?\s?([\d,]+(?:\.\d+)?))?\s*(\/\s*(?:sf|rsf|sq\.? ?ft))?\s*\/\s*(yr|year|mo|month)\b\s*(.*)$/i.exec(
      `${text.trim()} ${units}`.trim().replace(/\s+(?=\/)/g, ""),
    );
  if (!match?.[1] || !match[4]) return;
  const basis = basisOf(match[5] || basisText);
  if (!basis) return;
  const low = number(match[1]);
  const high = match[2] ? number(match[2]) : undefined;
  if (high !== undefined && high < low) return;
  return {
    amount: high === undefined ? low : [low, high],
    unit: match[3] ? "USD_per_sq_ft" : "USD",
    period: /^y/i.test(match[4]) ? "year" : "month",
    basis,
  };
}

function salePrice(text: string): Sourced<"salePrice"> | undefined {
  const match = /^\$\s?([\d,]+(?:\.\d{2})?)$/.exec(text.trim());
  return match?.[1] ? { amount: number(match[1]), unit: "USD" } : undefined;
}

function label(text: string) {
  const value = text.trim().replace(/\s+/g, " ");
  return value && value.length <= 300 ? value : undefined;
}

const factKeys: FactKey[] = [
  "offeredArea",
  "buildingArea",
  "landArea",
  "leaseRate",
  "salePrice",
  "yearBuilt",
  "use",
  "parking",
  "availability",
];
const parsers: { [K in FactKey]: (text: string, label: string, basis: string) => Sourced<K> | undefined } = {
  offeredArea: area,
  buildingArea: area,
  landArea: area,
  leaseRate,
  salePrice,
  yearBuilt: (text) => (/^(18|19|20)\d\d$/.test(text.trim()) ? Number(text) : undefined),
  use: label,
  parking: label,
  availability: label,
};

/** Splits "Street, Suite 300, City, ST 78701" into the candidate identity. */
function identityOf(text: string, suite: string): Identity {
  const parts = text
    .split(/,\s*|\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  const unitPart = parts.findIndex((part) => /^(suite|ste\.?|unit|#)\s*\S+$/i.test(part));
  const unit = unitPart >= 0 ? parts.splice(unitPart, 1)[0] : undefined;
  const regional = /^([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/.exec(parts.at(-1) ?? "");
  if (regional) parts.pop();
  const city = regional && parts.length > 1 ? parts.pop() : undefined;
  const suiteText = (suite || unit || "").replace(/^(suite|ste\.?|unit|space|#)\s*/i, "").trim();
  return {
    address: {
      street: parts.join(", "),
      ...(city && { city }),
      ...(regional?.[1] && { region: regional[1], postalCode: regional[2] }),
    },
    ...(suiteText && { suite: suiteText }),
  };
}

function lines(page: SourcePage): Line[] {
  const spans = page.spans.filter(({ text }) => text.trim()).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const rows: Line[] = [];
  for (const { text, box } of spans) {
    const line = rows.find((row) => Math.abs(row.y - box.y) <= Math.min(row.height, box.height) / 2);
    const cell = { text: text.trim(), box };
    if (line) line.cells.push(cell);
    else rows.push({ page: page.page, y: box.y, height: box.height, cells: [cell] });
  }
  for (const row of rows) row.cells.sort((a, b) => a.box.x - b.box.x);
  return rows;
}

type Value = { text: string; label: string; cells: Cell[]; page: number };
type Column = { field: Field | undefined; label: string; x: number };
type RawRow = {
  anchor: string;
  page: number;
  values: Map<Field, Value>;
  addressFrom: RawRow | null;
  columns: Column[];
};

function columnsOf(line: Line): Column[] | undefined {
  const columns = line.cells.map(({ text, box }) => ({ field: fieldOf(text), label: text, x: box.x }));
  const labeled = columns.filter(({ field }) => field).length;
  const identifying = columns.some(({ field }) => field === "address" || field === "suite");
  return identifying && labeled >= 3 && labeled * 2 > columns.length ? columns : undefined;
}

function columnFor(columns: Column[], cell: Cell) {
  return columns.filter(({ x }) => cell.box.x >= x - 4).at(-1);
}

function append(row: RawRow, column: Column, cell: Cell) {
  if (!column.field) return;
  const value = row.values.get(column.field);
  if (value) {
    value.text = `${value.text}\n${cell.text}`;
    value.cells.push(cell);
  } else row.values.set(column.field, { text: cell.text, label: column.label, cells: [cell], page: row.page });
}

type Table = { rows: RawRow[]; consumed: Set<Line>; columns: Column[] | undefined; previous: Line | undefined };

function appendCell(row: RawRow, columns: Column[], cell: Cell) {
  const column = columnFor(columns, cell);
  if (column) append(row, column, cell);
}

/** A row naming an address or suite starts a candidate; other rows continue the one above. */
function addDataLine(table: Table, line: Line, columns: Column[]) {
  const last = table.rows.at(-1);
  const row: RawRow = {
    anchor: `Page ${line.page} row ${table.rows.filter(({ page }) => page === line.page).length + 1}`,
    page: line.page,
    values: new Map(),
    addressFrom: null,
    columns,
  };
  for (const cell of line.cells) appendCell(row, columns, cell);
  if (!row.values.has("address") && !row.values.has("suite") && last) {
    for (const value of row.values.values()) for (const cell of value.cells) appendCell(last, columns, cell);
    return;
  }
  if (!row.values.has("address")) row.addressFrom = last?.addressFrom ?? last ?? null;
  table.rows.push(row);
}

function readTableLine(table: Table, line: Line) {
  const header = columnsOf(line);
  if (header) {
    table.columns = header;
    return true;
  }
  const { columns, previous } = table;
  const last = table.rows.at(-1);
  const [cell] = line.cells;
  if (!columns) return false;
  if (line.cells.length === 1 && cell && last && previous && line.y - previous.y <= previous.height * 1.6) {
    appendCell(last, columns, cell);
    return true;
  }
  if (line.cells.length < 2) return false;
  addDataLine(table, line, columns);
  return true;
}

function tableRows(pages: Line[][]) {
  const table: Table = { rows: [], consumed: new Set(), columns: undefined, previous: undefined };
  for (const page of pages) {
    if (!page.some(({ cells }) => cells.some(({ text }) => /\(continued\)/i.test(text)))) table.columns = undefined;
    table.previous = undefined;
    for (const line of page) {
      const inTable = readTableLine(table, line);
      table.previous = inTable ? line : undefined;
      if (inTable) table.consumed.add(line);
    }
  }
  return table;
}

function keyValues(pages: Line[][], consumed: Set<Line>) {
  const values = new Map<Field, Value>();
  for (const line of pages.flat()) {
    if (consumed.has(line)) continue;
    const [first, ...rest] = line.cells;
    if (!first) continue;
    const split = /^([^:]{2,40}):\s*(.+)$/.exec(first.text);
    const [labelText, valueText] = split
      ? [split[1] ?? "", split[2] ?? ""]
      : [first.text, rest.map(({ text }) => text).join(" ")];
    const field = fieldOf(labelText);
    if (!field || !valueText.trim() || values.has(field)) continue;
    values.set(field, { text: valueText, label: labelText, cells: split ? [first] : rest, page: line.page });
  }
  return values;
}

/**
 * Keeps a box inside the page and Slice 1's 20,000-point limit, or drops it when no area is left. Whole points keep
 * x + width exactly at the page edge, where a float sum can overshoot it.
 */
function clip(box: Box, page: Pick<SourcePage, "width" | "height">): Box | undefined {
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const right = Math.min(Math.ceil(box.x + box.width), Math.floor(page.width), 20_000);
  const bottom = Math.min(Math.ceil(box.y + box.height), Math.floor(page.height), 20_000);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

function boundsOf(cells: Cell[]): Box {
  const left = Math.min(...cells.map(({ box }) => box.x));
  const top = Math.min(...cells.map(({ box }) => box.y));
  const right = Math.max(...cells.map(({ box }) => box.x + box.width));
  const bottom = Math.max(...cells.map(({ box }) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const offeringHint = (text: string): Offering | undefined =>
  /\bfor sale or lease\b/i.test(text)
    ? "sale_and_lease"
    : /\bfor lease\b/i.test(text)
      ? "lease"
      : /\bfor sale\b/i.test(text)
        ? "sale"
        : undefined;

function cropsOf(pages: SourcePage[], rows: ListingRow[]): ListingCrop[] {
  return pages.flatMap((page) => {
    const text = page.spans.map(({ text }) => text).join("\n");
    if (/listing contact|presented by|exclusively listed|@|\(\d{3}\)\s?\d{3}-\d{4}/i.test(text)) return [];
    const floorPlan = /floor\s?plan/i.exec(text);
    const drawing = floorPlan && page.drawing && clip(page.drawing, page);
    const regions = [
      ...page.images
        .flatMap((image) => clip(image, page) ?? [])
        .filter(({ width, height }) => width * height >= page.width * page.height * 0.02),
      ...(drawing ? [drawing] : []),
    ];
    const suite = floorPlan && /(?:suite|ste\.?|unit)\s+([\w-]+)/i.exec(text)?.[1];
    const onPage = rows.filter((row) => row.page === page.page);
    const owner =
      rows.length === 1
        ? rows[0]
        : suite
          ? rows.find((row) => row.identity.suite?.toLowerCase() === suite.toLowerCase())
          : onPage.length === 1
            ? onPage[0]
            : undefined;
    const kind: ListingCrop["kind"] = floorPlan ? "floor_plan" : "photo";
    return regions.map((box) => ({
      page: page.page,
      box,
      pageWidth: page.width,
      pageHeight: page.height,
      kind,
      row: owner?.anchor ?? null,
    }));
  });
}

function factsOf(
  anchor: string,
  value: (field: Field) => Value | undefined,
  evidence: (page: number, anchor: string, cells: Cell[]) => EvidenceRef,
) {
  const facts: ListingFacts = {};
  const unresolved: Unresolved[] = [];
  const basis = value("basis")?.text ?? "";
  for (const field of factKeys) {
    const found = value(field);
    if (!found) continue;
    const parsed = parsers[field](found.text.replace(/\n/g, " "), found.label, basis);
    if (parsed === undefined) {
      unresolved.push({ page: found.page, label: found.label, text: found.text, box: boundsOf(found.cells) });
      continue;
    }
    const source = evidence(found.page, `${anchor} · ${found.label}`, found.cells);
    Object.assign(facts, { [field]: { state: "sourced", value: parsed, evidence: [source] } });
  }
  return { facts, unresolved };
}

function offeringOf(facts: ListingFacts, columns: Column[], hint: Offering | undefined): Offering | null {
  if (facts.salePrice && facts.leaseRate) return "sale_and_lease";
  if (facts.salePrice) return "sale";
  if (facts.leaseRate) return "lease";
  const fields = new Set(columns.map(({ field }) => field));
  if (fields.has("leaseRate") !== fields.has("salePrice")) return fields.has("leaseRate") ? "lease" : "sale";
  return hint ?? null;
}

/** Turns the text, image and drawing positions of one listing PDF into review rows with evidence. */
export function extractListings(pages: SourcePage[], file: ListingFile): ListingExtraction {
  const text = pages.flatMap(({ spans }) => spans.map(({ text }) => text)).join("\n");
  const signature = providers.find(([, pattern]) => pattern.test(text));
  const provider = signature?.[0] ?? generic;
  const laidOut = pages.map(lines);
  const { rows: raw, consumed } = tableRows(laidOut);
  const documentValues = keyValues(laidOut, consumed);
  const documentAddress =
    documentValues.get("address") ??
    laidOut
      .flat()
      .flatMap(({ cells, page }) => cells.map((cell) => ({ ...cell, page })))
      .map(({ text, box, page }) => ({ text, label: "Address", cells: [{ text, box }], page }))
      .find(({ text }) => /^\d+\s+\S.*,\s*[A-Z]{2}\s+\d{5}$/.test(text));
  const hint = offeringHint(text);
  if (!raw.length && documentValues.size) {
    const first = [...documentValues.values()][0];
    raw.push({
      anchor: `Page ${first?.page ?? 1} details`,
      page: first?.page ?? 1,
      values: new Map(),
      addressFrom: null,
      columns: [],
    });
  }

  const evidence = (page: number, anchor: string, cells: Cell[]): EvidenceRef => {
    const sheet = pages.find((source) => source.page === page);
    const bounds = sheet && clip(boundsOf(cells), sheet);
    return {
      kind: "listing",
      documentId: file.documentId,
      digest: file.digest,
      page,
      anchor: anchor.slice(0, 300),
      ...(bounds && { bounds }),
      provider,
    };
  };

  const rows = raw.map((row): ListingRow => {
    const value = (field: Field) =>
      row.values.get(field) ??
      (field === "address" ? row.addressFrom?.values.get("address") : undefined) ??
      (field === "address" ? documentAddress : documentValues.get(field));
    const identity = identityOf(value("address")?.text ?? "", row.values.get("suite")?.text ?? "");
    const { facts, unresolved } = factsOf(row.anchor, value, evidence);
    const offering = offeringOf(facts, row.columns, hint);
    return { anchor: row.anchor, page: row.page, identity, offering, facts, unresolved };
  });
  const textless = pages.every(({ spans }) => spans.every(({ text }) => !text.trim()));
  return { provider, recognized: Boolean(signature), rows, crops: textless ? [] : cropsOf(pages, rows), textless };
}

export function listingCandidate(
  row: ListingRow & { offering: Offering },
  file: ListingFile,
  provider: string,
  media: CandidateInput["media"],
): CandidateInput {
  return {
    source: {
      kind: "listing",
      documentId: file.documentId,
      digest: file.digest,
      page: row.page,
      anchor: row.anchor,
      provider,
    },
    identity: row.identity,
    offering: row.offering,
    facts: row.facts,
    media,
  };
}
