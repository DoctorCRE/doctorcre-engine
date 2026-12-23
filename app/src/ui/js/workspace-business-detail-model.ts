import type { Dataset as DirectoryDataset } from "../../../../shared/directory.ts";
import { parseTimestamp } from "./business-date.ts";
import { partnerName, withoutRecordCodes } from "./visual-system.ts";

const NOT_RECORDED = "Not recorded";

/** A missing value stays missing. Nothing here turns an absent value into a fact. */
export function recordedValue(value: unknown): { known: boolean; text: string } {
  if (value === null || value === undefined) return { known: false, text: NOT_RECORDED };
  if (typeof value === "boolean") return { known: true, text: value ? "Yes" : "No" };
  if (Array.isArray(value))
    return value.length ? { known: true, text: value.join(", ") } : { known: false, text: NOT_RECORDED };
  const text = String(value).trim();
  return text ? { known: true, text } : { known: false, text: NOT_RECORDED };
}

/**
 * A stored code and the name for it are two different facts. When the code is
 * not in the current list of options, the code itself is shown and marked —
 * never renamed, never blanked.
 */
export function recordedCode(
  code: unknown,
  label: unknown,
): { known: boolean; resolved: boolean; text: string; code: string | null } {
  if (code === null || code === undefined || code === "") {
    return { known: false, resolved: false, text: NOT_RECORDED, code: null };
  }
  if (label === null || label === undefined || label === "") {
    return { known: true, resolved: false, text: String(code), code: String(code) };
  }
  return { known: true, resolved: true, text: String(label), code: String(code) };
}

/** The one word the Clients screen uses for a client's state, the same as its tiles and chips. */
export function clientStatusWord(status: unknown): string | null {
  if (!status) return null;
  return status === "active_deal" ? "Open deal" : status === "past_client" ? "Past client" : "No deal yet";
}

type SectionSpec = {
  title: string;
  fields: readonly (readonly [string, string] | readonly [string, string, string])[];
};

const CLIENT_SECTIONS: readonly SectionSpec[] = [
  {
    title: "Status and type",
    fields: [
      ["recorded_status", "Status"],
      ["recorded_status_note", "What this status means"],
      ["recorded_etl_status", "ETL status"],
      ["recorded_client_type", "Client type", "recorded_client_type_label"],
      ["vertical", "Practice type"],
      ["practice_stage", "Practice stage"],
      ["subtype", "Subtype"],
      ["specialty_type_label", "Specialty type"],
      ["deal_type_label", "Deal type"],
    ],
  },
  {
    title: "Who they are",
    fields: [
      ["ref", "Client reference"],
      ["title", "Title"],
      ["specialty", "Specialty"],
      ["npi", "NPI"],
    ],
  },
  {
    title: "Where",
    fields: [
      ["city", "Territory"],
      ["state", "State"],
      ["county", "County"],
    ],
  },
  {
    title: "Contact",
    fields: [
      ["contact_label", "Main contact"],
      ["phone", "Phone"],
      ["cell", "Mobile"],
      ["email", "Email"],
      ["contact_state", "Contact status"],
      ["contact_state_reason", "Why"],
      ["contact_state_until", "Until"],
      ["contact_state_cadence", "How often to reach out"],
    ],
  },
  {
    title: "How it started",
    fields: [
      ["acquisition_source", "How found"],
      ["referred_by_name", "Referred by"],
      ["acquisition_detail", "Source details"],
      ["possible_duplicate_label", "Possible duplicate"],
    ],
  },
  {
    title: "About this record",
    fields: [
      ["owner_label", "Owner"],
      ["record_version", "Version"],
      ["created_at", "Added"],
      ["updated_at", "Last updated"],
    ],
  },
];

const VENDOR_SECTIONS: readonly SectionSpec[] = [
  {
    title: "Category",
    fields: [
      ["recorded_category", "Category", "recorded_category_label"],
      ["verticals", "Verticals"],
    ],
  },
  {
    title: "Who they are",
    fields: [
      ["ref", "Vendor reference"],
      ["title", "Title"],
    ],
  },
  {
    title: "Contact",
    fields: [
      ["phone", "Phone"],
      ["cell", "Mobile"],
      ["email", "Email"],
      ["contact_state", "Contact status"],
      ["contact_state_reason", "Why"],
      ["contact_state_until", "Until"],
      ["contact_state_cadence", "How often to reach out"],
    ],
  },
  {
    title: "Working together",
    fields: [
      ["referral_active", "Sending referrals"],
      ["last_touch", "Last touch"],
      ["offers", "What they offer"],
      ["seeking", "What they are looking for"],
      ["rivalry_group", "Competes with"],
      ["originated", "Where we met"],
      ["links_label", "Links"],
    ],
  },
  { title: "Notes", fields: [["intro_notes", "Intro notes"]] },
  {
    title: "Where",
    fields: [
      ["city", "City"],
      ["state", "State"],
      ["county", "County"],
      ["territory", "Territory"],
      ["out_of_market", "Out of market"],
    ],
  },
  {
    title: "About this record",
    fields: [
      ["owner_label", "Owner"],
      ["record_version", "Version"],
      ["created_at", "Added"],
      ["updated_at", "Last updated"],
    ],
  },
];

export const vendorNote = (value: unknown) =>
  withoutRecordCodes(
    (typeof value === "string" ? value : "")
      .replace(
        /[ \t]*— recovered from [A-Z][a-z]{1,29}(?:[ '-][A-Z][a-z]{1,29}){0,1}'s CARR calendar history(?=\s*$|\n)/g,
        "",
      )
      .replace(/[ \t]*— recovered from the calendar backfill(?=\s*$|\n)/gi, "")
      .replace(
        /(?:^|\n)\s*(?:[A-Za-z]{3,9} \d{1,2}, \d{4} from the historical CARR calendar read|Calendar event [A-Za-z]{3,9} \d{1,2}, \d{4})\s*(?=\n|$)/gi,
        "",
      )
      .replace(
        /(?:^|\n)[ \t]*Backfilled [A-Za-z]{3,9} \d{1,2}, \d{4} from the CARR calendar in [A-Za-z]{3,9} \d{4}(?:,[ \t]*|(?=\s*$|\n))/gi,
        "",
      )
      .replace(/\s*\(recovered from the (?:[A-Za-z]{3,9} \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2}) mailbox sweep\)/gi, "")
      .replace(/^Recovered from CARR calendar history$/i, ""),
  );
export const shortNote = (value: unknown) =>
  typeof value === "string" ? (value.split(/\n/)[0] ?? "").slice(0, 140) : "";

export type VendorConversationEntry = {
  id: string;
  kind: string;
  summary?: string | null;
  detail?: string | null;
  when?: string | null;
};

const noteText = (value: string) => value.replace(/\s+/g, " ").trim();

export function vendorConversationContains(
  entries: readonly VendorConversationEntry[],
  candidate: { id?: unknown; kind?: unknown; summary?: unknown; detail?: unknown; when?: unknown },
): boolean {
  const summary = noteText(vendorNote(candidate.summary));
  const detail = noteText(vendorNote(candidate.detail));
  const when = typeof candidate.when === "string" ? parseTimestamp(candidate.when) : NaN;
  return entries.some((entry) => {
    if (candidate.id && entry.id === candidate.id) return true;
    if (candidate.kind && entry.kind !== candidate.kind) return false;
    if (Number.isFinite(when) && entry.when && when !== parseTimestamp(entry.when)) return false;
    const entryDetail = noteText(vendorNote(entry.detail));
    if (detail && entryDetail && detail !== entryDetail) return false;
    const entrySummary = vendorNote(entry.summary);
    const shown = [noteText(entrySummary), noteText(shortNote(entrySummary)), entryDetail];
    return (summary !== "" && shown.includes(summary)) || (detail !== "" && shown.includes(detail));
  });
}

export const clientNoteText = (value: unknown): string =>
  typeof value === "string" ? value.replace(/[ \t]*\((?:[\w .-]+\/)+[\w .-]+\.[a-z0-9]{1,8}\)/gi, "").trim() : "";

const HOW_FOUND = new Map<string, string>([
  ["referral", "Referral"],
  ["vendor", "Vendor"],
  ["marketing_post", "Marketing post"],
  ["public_records", "Public records"],
  ["cold_outreach", "Cold outreach"],
  ["own_research", "Own research"],
  ["inbound", "Inbound"],
  ["national_account", "National account or corporate lead"],
  ["existing_relationship", "Existing relationship"],
  ["event", "Event"],
  ["not_recorded", "Not recorded"],
  ["old_system", "Old system"],
  ["agent", "Assistant"],
]);

const CONTACT_STATES = new Map<string, string>([
  ["active", "Active"],
  ["nurture", "Nurture"],
  ["paused", "Paused"],
  ["do_not_contact", "Do not contact"],
]);

function clientField(key: string, value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (key === "practice_stage") return value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
  if (key === "acquisition_source") return HOW_FOUND.get(value.trim().toLowerCase()) ?? value;
  if (
    key === "acquisition_detail" &&
    /^Existing active Salesforce opportunity imported; original acquisition source unavailable\.?$/i.test(value.trim())
  ) {
    return "Imported from Salesforce. Original source not recorded.";
  }
  if (key === "phone" || key === "cell") {
    const parts = /^(?:\+?1[ .-]?)?(?:\(([2-9]\d{2})\)|([2-9]\d{2}))[ .-]?([2-9]\d{2})[ .-]?(\d{4})( x\d+)?$/.exec(
      value,
    );
    if (parts) return `(${parts[1] || parts[2]}) ${parts[3]}-${parts[4]}${parts[5] || ""}`;
  }
  return value;
}

function sectionFieldValue(dataset: DirectoryDataset, key: string, raw: unknown): unknown {
  // A vendor's card says Contact status only when it is not Active, so it never reads "Active" beside its relationship.
  if (key === "contact_state") {
    if (dataset === "vendors" && raw === "active") return null;
    return (typeof raw === "string" ? CONTACT_STATES.get(raw) : undefined) ?? raw;
  }
  if (key === "owner_label") return partnerName(raw);
  if (key === "recorded_status" && dataset === "clients") return clientStatusWord(raw);
  return dataset === "clients" ? clientField(key, raw) : raw;
}

function presentSectionField(
  dataset: DirectoryDataset,
  record: Record<string, unknown> | null,
  [key, label, labelKey]: readonly [string, string] | readonly [string, string, string],
): { key: string; label: string; text: string; known: boolean; resolved: boolean; code: string | null } {
  const value = sectionFieldValue(dataset, key, record?.[key]);
  if (labelKey) {
    const presented = recordedCode(value, record?.[labelKey]);
    return {
      key,
      label,
      text: presented.text,
      known: presented.known,
      resolved: presented.resolved !== false,
      code: presented.code ?? null,
    };
  }
  const presented = recordedValue(value);
  return { key, label, text: presented.text, known: presented.known, resolved: true, code: null };
}

/**
 * The detail panel's whole content, derived once. Every field in the read model
 * appears exactly once, and a field with nothing in it still appears — as
 * "Not recorded", because "we do not know" is information a partner needs.
 */
export function recordSections(
  dataset: DirectoryDataset,
  record: Record<string, unknown> | null,
): {
  title: string;
  fields: { key: string; label: string; text: string; known: boolean; resolved: boolean; code: string | null }[];
}[] {
  const groups = dataset === "clients" ? CLIENT_SECTIONS : VENDOR_SECTIONS;
  return groups.map((group) => ({
    title: group.title,
    fields: group.fields
      .filter(([key]) => key !== "practice_stage" || Object.hasOwn(record ?? {}, key))
      .map((field) => presentSectionField(dataset, record, field)),
  }));
}
