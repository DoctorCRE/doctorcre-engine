import type { KnowledgeList, KnowledgeSource } from "../../../shared/knowledge.ts";

export type { KnowledgeSource };
export type KnowledgeValue = Pick<
  KnowledgeList["revisions"][number],
  "amount" | "upper_amount" | "unit" | "denominator" | "denominator_unit" | "ratio" | "effective_on" | "last_checked_on"
>;

export function words(value: string | null | undefined) {
  return (value ?? "").replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

const knowledgeDateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export function knowledgeDate(value: string | undefined | null, format = knowledgeDateFormat) {
  if (!value) return "";
  const day = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(day.getTime()) ? value : format.format(day);
}

const numeral = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 4 });
export function shownValue(value: KnowledgeValue) {
  if (value.amount == null) return "";
  const format = value.unit === "usd" ? usd : value.unit === "fraction" ? percent : numeral;
  const amount = [value.amount, value.upper_amount]
    .filter((part) => part != null)
    .map((part) => format.format(Number(part)))
    .join("–");
  const unit = value.unit && !["usd", "fraction"].includes(value.unit) ? ` ${value.unit.replaceAll("_", " ")}` : "";
  const denominatorUnit = value.denominator_unit?.replaceAll("_", " ") ?? "";
  const denominator =
    value.denominator != null ? ` / ${numeral.format(Number(value.denominator))} ${denominatorUnit}` : "";
  const ratio =
    value.ratio == null
      ? ""
      : value.denominator_unit === value.unit
        ? ` · ${percent.format(Number(value.ratio))}`
        : ` · ${numeral.format(Number(value.ratio))}${denominatorUnit ? ` per ${denominatorUnit}` : ""}`;
  return `${amount}${unit}${denominator}${ratio}`;
}

const isWebLink = (locator: string | null | undefined) => /^https?:/i.test(URL.parse(locator ?? "")?.protocol ?? "");

/** Deal pages cite only sources a partner can open. Import keys and file paths stay in Knowledge. */
export const openableSources = (sources: KnowledgeSource[]) =>
  sources
    .map((source) => (isWebLink(source.locator) ? source : { ...source, locator: null }))
    .filter(({ locator, deal_id, document_id }) => locator || deal_id || document_id);

export function KnowledgeSources({ sources }: { sources: KnowledgeSource[] }) {
  if (!sources.length) return null;
  return (
    <section aria-label="Sources">
      <h3>Sources</h3>
      <ul>
        {sources.map((source) => {
          return (
            <li key={source.id}>
              {source.locator && isWebLink(source.locator) ? (
                <a href={source.locator}>{source.locator}</a>
              ) : (
                source.locator && <span>{source.locator}</span>
              )}
              {source.deal_id && (
                <>
                  {" "}
                  <a href={`/deals?deal=${encodeURIComponent(source.deal_id)}`}>Open source deal</a>
                </>
              )}
              {source.document_id && (
                <a href={`/api/engine/documents/${encodeURIComponent(source.document_id)}`}>Filed document</a>
              )}
              {!source.locator && !source.deal_id && !source.document_id && "Recorded activity"}
              {source.observed_on && (
                <>
                  {" "}
                  · <time dateTime={source.observed_on}>{knowledgeDate(source.observed_on)}</time>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function knowledgeSaveError<T = never>(error: unknown, conflictMessage?: () => T) {
  if (typeof error === "object" && error) {
    const payload = "payload" in error ? error.payload : null;
    if (typeof payload === "object" && payload && "error" in payload && payload.error === "hidden_rows")
      return "This item has private rows. Ask the other partner to review it.";
    if ("status" in error && error.status === 409)
      return conflictMessage?.() ?? "This revision changed. Reopen it before trying again.";
  }
  return "Save could not be confirmed. Try again to check it.";
}
