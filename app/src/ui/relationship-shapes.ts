import { dom } from "./dom.ts";

export { directoryName, readNetworkNodeIds, readSearchRecords } from "./directory-readers.ts";

export const EDGE_LABELS: Readonly<Record<string, string | undefined>> = Object.freeze({
  knows: "Knows",
  works_with: "Works with",
  can_introduce: "Can introduce",
  intro_requested: "Introduction requested",
  introduced: "Introduced",
  intro: "Introduced",
  intro_received: "Introduction received",
  referral: "Referred",
  referred: "Referred",
  worked: "Worked on",
  client_deal: "Client deal",
});

export function compareIds(a: { id: string }, b: { id: string }) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

type NamedRecord = { id: string; name: string; unnamed?: boolean };

export function compareNames(a: NamedRecord, b: NamedRecord) {
  return (
    Number(Boolean(a.unnamed)) - Number(Boolean(b.unnamed)) || a.name.localeCompare(b.name, "en-US") || compareIds(a, b)
  );
}

export function participants({ from, to, via }: { from: string; to: string; via?: string | null }) {
  return via && via !== from && via !== to ? [from, to, via] : [from, to];
}

export function relationshipTime({ when }: { when: string | null }) {
  const time = Date.parse(when ?? "");
  return Number.isNaN(time) ? -Infinity : time;
}

// Each relationship's mark, drawn in a 12-unit box in the relationship's color.
const RING = { cx: 6, cy: 6, r: 4.7, fill: "none", stroke: "currentColor", "stroke-width": 1.4 };
const FILL = { fill: "currentColor" };
const BAR = { y: 1.8, width: 2.6, height: 8.4, rx: ".8", ...FILL };

export type RelationshipKey = "core" | "established" | "building" | "prospective" | "not_rated" | "parked" | "avoid";

export function relationshipMarkContents(document: Document, key: RelationshipKey) {
  const { svg } = dom(document);
  switch (key) {
    case "core":
      return [svg("circle", { ...RING, r: 5.2 }), svg("circle", { cx: 6, cy: 6, r: 2.6, ...FILL })];
    case "established":
      return [svg("circle", { cx: 6, cy: 6, r: 5.4, ...FILL })];
    case "building":
      return [svg("circle", RING), svg("path", { d: "M6 1.3a4.7 4.7 0 000 9.4z", ...FILL })];
    case "prospective":
      return [svg("circle", RING)];
    case "not_rated":
      return [svg("circle", { ...RING, "stroke-dasharray": "2.2 2.2" })];
    case "parked":
      return [svg("rect", { x: 2.4, ...BAR }), svg("rect", { x: 7, ...BAR })];
    case "avoid":
      return [svg("circle", RING), svg("path", { d: "M2.7 9.3l6.6-6.6", stroke: "currentColor", "stroke-width": 1.4 })];
  }
}

export function relationshipMark(document: Document, key: RelationshipKey) {
  const { svg } = dom(document);
  return svg(
    "svg",
    { class: "rel-shape", viewBox: "0 0 12 12", "aria-hidden": "true" },
    relationshipMarkContents(document, key),
  );
}
