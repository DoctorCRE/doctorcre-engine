// The eight deal phases, one UI value per `deal_phase` slug.
//
// "Site selection" was added in V5-UX-B03: the phase existed in the record layer
// and had no board column, so both it and `research` were shown as "Research"
// and writing that label back relocated a site-selection deal (defect 5e355b84).
// The two long-standing labels are deliberately unchanged — the Deal Room table
// has shown "On Deck" and "Diligence" since it shipped — and the Kanban prints
// each phase's own name over these values instead.
export const PHASES: readonly string[] = [
  "On Deck",
  "Research",
  "Site selection",
  "Negotiation",
  "Legal",
  "Diligence",
  "Closing",
  "Closed",
];

// The record layer's phase slug for each board phase above: one map, read by
// the live client and by every screen that names a phase from a CARR payload.
export const PHASE_BY_SLUG: Readonly<Record<string, string>> = Object.freeze({
  pending: "On Deck",
  research: "Research",
  site_selection: "Site selection",
  negotiation: "Negotiation",
  legal: "Legal",
  due_diligence: "Diligence",
  closing: "Closing",
  closed: "Closed",
});

// The display word for each wire phase. The wire words above are what the
// record layer, the fixture validation and the change feed all speak, so they
// never move; this map owns the words a human reads.
export const PHASE_LABEL: Readonly<Record<string, string>> = {
  "On Deck": "Prospective Client",
  Diligence: "Due Diligence",
  "Site selection": "Site Selection",
  Negotiation: "Negotiating",
};

/** The display word for a phase wire value; the value itself when unmapped. */
export function phaseLabel(value: string): string {
  return PHASE_LABEL[value] ?? value;
}

export const ACTOR_LABEL: Readonly<Record<string, string>> = { joe: "Joe", dell: "Dell" };

// Jobs are said plainly so nobody takes the assistant's or the copy's writing for a partner's own.
const KNOWN_AUTHOR: Readonly<Record<string, string>> = {
  ...ACTOR_LABEL,
  agent: "Written by the assistant",
  old_system: "Imported from prior records",
  mail_capture: "Mail filing",
};

/** A partner's name or an engine job's plain label, or undefined for any other author. */
export const knownAuthor = (slug: unknown): string | undefined =>
  typeof slug === "string" && Object.hasOwn(KNOWN_AUTHOR, slug) ? KNOWN_AUTHOR[slug] : undefined;

/** Who wrote a note or update, as a partner says it. Only the partners write by hand; joe-local acts as Joe, and every other author is an automation. */
export function authorLabel(slug: string | null | undefined): string {
  if (!slug) return "Author not recorded";
  return knownAuthor(slug) ?? (slug === "joe-local" ? "Joe" : "Doc (assistant)");
}

export async function createClient(mode: "fixture" | "live" = "fixture", opts: Record<string, unknown> = {}) {
  if (mode === "live") {
    const { createLiveClient } = await import("./live-client.ts");
    return createLiveClient(opts);
  }
  const { createFixtureClient } = await import("./fixture-client.ts");
  return createFixtureClient(opts);
}

// Each entry has the engine caption and, where mapped today, the legacy caption.
export const TYPE_TO_UI: ReadonlyMap<string, readonly string[]> = new Map([
  ["lease", ["Lease"]],
  ["purchase", ["Purchase", "Purchase"]],
  ["sale_leaseback", ["Sale-leaseback"]],
  ["build_to_suit", ["Build-to-suit"]],
  ["other", ["Other", "Other"]],
  ["start_up", ["Start-up"]],
  ["startup", ["Start-up", "Startup"]],
  ["relocation", ["Relocation", "Relocation"]],
  ["expansion", ["Expansion", "Expansion"]],
  ["renewal", ["Renewal", "Renewal"]],
  ["additional_office", ["Additional office", "2nd Office"]],
]);

export function dealTypeLabel(type: string): string | undefined {
  return TYPE_TO_UI.get(type)?.[0];
}
