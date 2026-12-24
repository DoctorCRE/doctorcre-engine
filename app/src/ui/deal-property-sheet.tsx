import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createBoundedRoot } from "./error-boundary.tsx";
import { phoneLabel } from "./js/visual-system.ts";
import { contactPhoneLinks } from "./js/workspace-business-model.ts";

export type PropertySheetSuite = {
  label: string | null;
  floor: number | null;
  area_sf: number | null;
  area_basis: string | null;
  condition: string | null;
};

export type PropertySheetContact = {
  party_id: string;
  name: string;
  kind: string;
  source: string;
  email: string | null;
  phone: string | null;
};

export type PropertySheetWebsiteFacts = {
  size_sf: number | null;
  rate: string | null;
};

export type PropertySheetTourPlanNotes = {
  tour_id: string;
  planned_on: string;
  planned_start_time: string | null;
  notes: string | null;
};

type PropertySheetFinancialTerms = {
  rent_per_sf_yr?: number | null;
  nnn_per_sf_yr?: number | null;
  term_months?: number | null;
  ti_per_sf?: number | null;
  free_rent_months?: number | null;
  escalation_pct?: number | null;
  other_terms?: string | null;
};

type PropertySheetLeaseExecution = {
  executed_on?: string | null;
  expiration_on?: string | null;
};

type PropertySheetLeaseCommencement = {
  commencement_on?: string | null;
  rent_starts_on?: string | null;
  rent_days_after_delivery?: number | null;
};

export type PropertySheetLeaseTerms = PropertySheetFinancialTerms &
  PropertySheetLeaseExecution &
  PropertySheetLeaseCommencement & {
    version?: number | null;
    expense_structure?: string | null;
  };

export type PropertySheetOfferClaim = {
  claim_type?: string | null;
  claim_type_label?: string | null;
  floor_rent_per_sf_yr?: number | null;
  quote?: string | null;
  note?: string | null;
};

type PropertySheetOfferWindow = {
  offered_at?: string | null;
  expires_on?: string | null;
};

type PropertySheetOfferCommencement = {
  commencement_on?: string | null;
  commencement_days_after_delivery?: number | null;
};

export type PropertySheetOffer = PropertySheetFinancialTerms &
  PropertySheetOfferWindow &
  PropertySheetOfferCommencement & {
    id: string;
    round: number;
    status: string | null;
    from_party_name?: string | null;
    from_role_label?: string | null;
    submarket_condition?: string | null;
    claims?: readonly PropertySheetOfferClaim[];
  };

export type PropertySheetProperty = {
  id: string;
  name: string | null;
  address: string;
  building_type?: string | null;
  building_class?: string | null;
  year_built?: number | null;
  stories?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  has_photo?: boolean;
  toured?: boolean;
  toured_at?: string | null;
  last_tour_id?: string | null;
  suites?: readonly PropertySheetSuite[];
  contacts?: readonly PropertySheetContact[];
  website_facts?: PropertySheetWebsiteFacts | null;
  tour_plan_notes?: PropertySheetTourPlanNotes | null;
  tour_feedback?: readonly string[];
  notes?: readonly string[];
  lease_terms?: PropertySheetLeaseTerms | null;
};

export type PropertyDebriefReaction = {
  respondent: string | null;
  reaction: "love" | "maybe" | "pass" | string;
  note: string | null;
  tags: readonly string[];
};

export type PropertyDebriefData = {
  notes: readonly string[];
  reactions: readonly PropertyDebriefReaction[];
};

export type PropertyDebriefState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | ({ status: "ready" } & PropertyDebriefData);

export type DealPropertySheetProps = {
  titleId: string;
  property: PropertySheetProperty;
  offers: readonly PropertySheetOffer[];
  photoUrl: string | null;
  onClose(): void;
  loadDebrief?: (signal: AbortSignal) => Promise<PropertyDebriefData | null>;
  initialDebrief?: PropertyDebriefState;
};

const CONTACT_ROLE_LABELS: Readonly<Record<string, string>> = {
  listing_agent: "Listing agent",
  landlord_rep: "Landlord rep",
  owner: "Owner",
  property_manager: "Property manager",
};

const AREA_BASIS_LABELS: Readonly<Record<string, string>> = {
  rentable: "Rentable",
  usable: "Usable",
  county_heated: "County heated",
  listed_unverified: "Listed",
};

const OFFER_STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "Open",
  countered: "Countered",
  accepted: "Accepted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  superseded: "Superseded",
};

const REACTION_META: Readonly<Record<string, { label: string; tone: "ok" | "warn" | "danger" | "neutral" }>> = {
  love: { label: "Love", tone: "ok" },
  maybe: { label: "Maybe", tone: "warn" },
  pass: { label: "Pass", tone: "danger" },
};

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

const centralDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const numberFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function contactRoleLabel(kind: string): string {
  return CONTACT_ROLE_LABELS[kind] ?? kind.replaceAll("_", " ");
}

export function areaBasisLabel(basis: string | null): string | null {
  if (!basis) return null;
  return AREA_BASIS_LABELS[basis] ?? basis.replaceAll("_", " ");
}

export function offerStatusLabel(status: string | null): string {
  if (!status) return "Recorded";
  return OFFER_STATUS_LABELS[status] ?? status.replaceAll("_", " ");
}

export function offerTone(status: string | null): "ok" | "warn" | "danger" | "info" | "neutral" {
  if (status === "accepted") return "ok";
  if (status === "open" || status === "countered") return "info";
  if (status === "rejected" || status === "withdrawn") return "danger";
  return "neutral";
}

export function formatSheetDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const calendar = CALENDAR_DATE_PATTERN.exec(trimmed);
  if (calendar) {
    const year = Number(calendar[1]);
    const month = Number(calendar[2]);
    const day = Number(calendar[3]);
    return centralDateFormatter.format(new Date(Date.UTC(year, month - 1, day, 12)));
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return trimmed;
  return centralDateFormatter.format(new Date(parsed));
}

export function formatClockTime(hhmm: string | null | undefined): string | null {
  if (!hhmm) return null;
  const match = CLOCK_TIME_PATTERN.exec(hhmm.trim());
  if (!match) return null;
  const hours24 = Number(match[1]);
  const minutes = match[2];
  const suffix = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 || 12;
  return `${hours12}:${minutes} ${suffix}`;
}

export function propertyMapUrl(
  property: Pick<PropertySheetProperty, "address" | "latitude" | "longitude">,
): string | null {
  const { latitude, longitude, address } = property;
  if (
    typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    typeof longitude === "number" &&
    Number.isFinite(longitude)
  ) {
    return `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
  }
  const cleanAddress = address.trim();
  if (!cleanAddress) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(cleanAddress)}`;
}

export function summarizeSuites(suites: readonly PropertySheetSuite[]): { count: number; totalSf: number | null } {
  const count = suites.length;
  let sum = 0;
  let hasArea = false;
  for (const suite of suites) {
    if (typeof suite.area_sf === "number" && Number.isFinite(suite.area_sf) && suite.area_sf > 0) {
      sum += suite.area_sf;
      hasArea = true;
    }
  }
  return { count, totalSf: hasArea ? sum : null };
}

function formatSf(sf: number | null | undefined): string | null {
  if (typeof sf !== "number" || !Number.isFinite(sf)) return null;
  return `${numberFormatter.format(sf)} SF`;
}

function formatDollars(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return currencyFormatter.format(value);
}

function formatMonths(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return `${numberFormatter.format(value)} ${value === 1 ? "mo" : "mos"}`;
}

function formatDays(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return `${numberFormatter.format(value)} ${value === 1 ? "day" : "days"}`;
}

function formatPercent(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return `${numberFormatter.format(value)}%`;
}

function keyedItems<T>(items: readonly T[], baseKey: (item: T) => string): { key: string; item: T }[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = baseKey(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}#${count}`, item };
  });
}

function FactPairs({ pairs, className }: { pairs: readonly [string, string | null | undefined][]; className: string }) {
  const visible = pairs.filter((entry): entry is [string, string] => Boolean(entry[1]));
  if (!visible.length) return null;
  return (
    <dl className={className}>
      {visible.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TermsBlock({
  title,
  badge,
  badgeTone,
  meta,
  pairs,
  otherTerms,
  claims,
}: {
  title: string;
  badge?: string | null | undefined;
  badgeTone?: "ok" | "warn" | "danger" | "info" | "neutral" | undefined;
  meta?: string | null | undefined;
  pairs: readonly [string, string | null | undefined][];
  otherTerms?: string | null | undefined;
  claims?: readonly PropertySheetOfferClaim[] | undefined;
}) {
  return (
    <div className="dps-terms-block">
      <div className="dps-terms-head">
        <h4>{title}</h4>
        {badge && (
          <span className="dps-pill" data-tone={badgeTone ?? "neutral"}>
            {badge}
          </span>
        )}
        {meta && <span className="dps-meta">{meta}</span>}
      </div>
      <FactPairs pairs={pairs} className="dps-terms-grid" />
      {otherTerms && <p className="dps-prose">{otherTerms}</p>}
      {claims && claims.length > 0 && (
        <ul className="dps-claims">
          {keyedItems(claims, (claim) => `${claim.claim_type ?? ""}:${claim.quote ?? ""}:${claim.note ?? ""}`).map(
            ({ key, item: claim }) => {
              const parts = [claim.claim_type_label, claim.quote, claim.note].filter(Boolean);
              if (!parts.length) return null;
              return <li key={key}>{parts.join(" · ")}</li>;
            },
          )}
        </ul>
      )}
    </div>
  );
}

function formatSuiteFact(suites: readonly PropertySheetSuite[]): string | null {
  const { count, totalSf } = summarizeSuites(suites);
  if (count === 0) return null;
  const unit = count === 1 ? "suite" : "suites";
  return totalSf ? `${count} ${unit} · ${formatSf(totalSf)}` : `${count} ${unit}`;
}

function touredBadge(property: PropertySheetProperty): { label: string; tone: "ok" | "info" | "neutral" } {
  if (property.toured_at) return { label: `Toured ${formatSheetDate(property.toured_at)}`, tone: "ok" };
  if (property.tour_plan_notes?.planned_on) {
    return { label: `Tour planned ${formatSheetDate(property.tour_plan_notes.planned_on)}`, tone: "info" };
  }
  return { label: "Not toured yet", tone: "neutral" };
}

function PropertySheetHeader({
  titleId,
  title,
  property,
  latestOffer,
  onClose,
}: {
  titleId: string;
  title: string;
  property: PropertySheetProperty;
  latestOffer: PropertySheetOffer | null;
  onClose(): void;
}) {
  const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
  const showSubtitle = Boolean(property.name && property.address && property.name !== property.address);
  const mapUrl = propertyMapUrl(property);
  const toured = touredBadge(property);
  const offerSummary = latestOffer
    ? `Round ${latestOffer.round} · ${offerStatusLabel(latestOffer.status)}`
    : "No offer yet";
  const trimmedAddress = property.address.trim();
  const copied = copiedAddress === trimmedAddress && copiedAddress !== "";

  const handleCopyAddress = async () => {
    if (!trimmedAddress || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(trimmedAddress);
      setCopiedAddress(trimmedAddress);
    } catch {
      setCopiedAddress(null);
    }
  };

  return (
    <header className="dps-header">
      <div className="dps-heading">
        <h2 id={titleId}>{title}</h2>
        {showSubtitle && <p className="dps-address">{property.address}</p>}
        <div className="dps-badges">
          <span className="dps-pill" data-tone={toured.tone}>
            {toured.label}
          </span>
          <span className="dps-pill" data-tone={latestOffer ? offerTone(latestOffer.status) : "neutral"}>
            {offerSummary}
          </span>
        </div>
      </div>
      <div className="dps-actions">
        {trimmedAddress && (
          <button type="button" className="btn btn-quiet dps-action" onClick={() => void handleCopyAddress()}>
            {copied ? "Copied" : "Copy address"}
          </button>
        )}
        {mapUrl && (
          <a
            className="btn btn-quiet dps-action"
            href={mapUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open in Maps"
          >
            Map
          </a>
        )}
        <button type="button" className="btn btn-quiet dps-close" aria-label="Close" title="Close" onClick={onClose}>
          <svg
            viewBox="0 0 16 16"
            width="16"
            height="16"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
    </header>
  );
}

function PropertyOverviewSection({
  title,
  property,
  photoUrl,
  suiteFact,
}: {
  title: string;
  property: PropertySheetProperty;
  photoUrl: string | null;
  suiteFact: string | null;
}) {
  const [failedPhotoUrl, setFailedPhotoUrl] = useState<string | null>(null);
  const showPhoto = Boolean(photoUrl && failedPhotoUrl !== photoUrl);
  const specPairs: [string, string | null][] = [
    ["Building type", property.building_type ?? null],
    ["Class", property.building_class ?? null],
    ["Year built", property.year_built != null ? String(property.year_built) : null],
    ["Stories", property.stories != null ? String(property.stories) : null],
    ["Published size", formatSf(property.website_facts?.size_sf)],
    ["Asking rate", property.website_facts?.rate ?? null],
    ["Suites", suiteFact],
  ];
  const hasSpecs = specPairs.some(([, value]) => Boolean(value));

  return (
    <section className="dps-hero" data-no-photo={showPhoto ? undefined : "true"} aria-label="Property overview">
      {showPhoto && photoUrl && (
        <div className="dps-hero-media">
          <img className="dps-photo" src={photoUrl} alt={title} onError={() => setFailedPhotoUrl(photoUrl)} />
        </div>
      )}
      <div className="dps-hero-specs">
        <div className="dps-section-head">
          <h3>Key specifications</h3>
          {!showPhoto && <span className="dps-meta">No published photo</span>}
        </div>
        {hasSpecs ? (
          <FactPairs pairs={specPairs} className="dps-specs" />
        ) : (
          <p className="dps-empty">No building specifications recorded.</p>
        )}
      </div>
    </section>
  );
}

function ListingContactPhone({ phone }: { phone: string }) {
  const label = phoneLabel(phone);
  const tel = contactPhoneLinks(phone)?.tel;
  return tel ? (
    <a className="dps-channel" href={tel}>
      {label}
    </a>
  ) : (
    <span>{label}</span>
  );
}

function ListingContactsSection({ contacts }: { contacts: readonly PropertySheetContact[] }) {
  return (
    <section className="dps-section" aria-label="Listing contacts">
      <div className="dps-section-head">
        <h3>Listing contacts</h3>
        {contacts.length > 0 && (
          <span className="dps-count">
            {contacts.length} {contacts.length === 1 ? "contact" : "contacts"}
          </span>
        )}
      </div>
      {contacts.length > 0 ? (
        <ul className="dps-contacts">
          {contacts.map((contact) => (
            <li key={`${contact.party_id}:${contact.kind}:${contact.source}`} className="dps-contact-row">
              <div className="dps-contact-main">
                <span className="dps-pill" data-tone="neutral">
                  {contactRoleLabel(contact.kind)}
                </span>
                <span className="dps-contact-name">{contact.name}</span>
                {contact.source && <span className="dps-source-tag">{contact.source}</span>}
              </div>
              {(contact.email || contact.phone) && (
                <div className="dps-contact-channels">
                  {contact.email && (
                    <a className="dps-channel" href={`mailto:${contact.email}`}>
                      {contact.email}
                    </a>
                  )}
                  {contact.phone && <ListingContactPhone phone={contact.phone} />}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="dps-empty">No listing contacts recorded.</p>
      )}
    </section>
  );
}

function formatSuiteArea(suite: PropertySheetSuite): string {
  const areaText = formatSf(suite.area_sf);
  const basis = areaBasisLabel(suite.area_basis);
  if (areaText) return basis ? `${areaText} · ${basis}` : areaText;
  return basis ?? "—";
}

function SuitesSection({ suites, suiteFact }: { suites: readonly PropertySheetSuite[]; suiteFact: string | null }) {
  if (!suites.length) return null;
  return (
    <section className="dps-section" aria-label="Suites">
      <div className="dps-section-head">
        <h3>Suites</h3>
        <span className="dps-count">{suiteFact}</span>
      </div>
      <div className="dps-table-wrap">
        <table className="dps-suites-table">
          <thead>
            <tr>
              <th scope="col">Suite</th>
              <th scope="col">Floor</th>
              <th scope="col">Area</th>
              <th scope="col">Condition</th>
            </tr>
          </thead>
          <tbody>
            {keyedItems(suites, (suite) => `${suite.label ?? "suite"}:${suite.floor ?? ""}:${suite.area_sf ?? ""}`).map(
              ({ key, item: suite }) => (
                <tr key={key}>
                  <td className="dps-strong">{suite.label ?? "Suite"}</td>
                  <td className="dps-num">{suite.floor != null ? `Floor ${suite.floor}` : "—"}</td>
                  <td className="dps-num">{formatSuiteArea(suite)}</td>
                  <td>{suite.condition ?? "—"}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TourPlanCard({ tourPlan }: { tourPlan: PropertySheetTourPlanNotes }) {
  const schedule = [formatSheetDate(tourPlan.planned_on), formatClockTime(tourPlan.planned_start_time)]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="dps-access-card">
      <div className="dps-access-head">
        <span className="dps-access-label">Tour plan</span>
        <span className="dps-meta">{schedule}</span>
      </div>
      {tourPlan.notes?.trim() ? (
        <p className="dps-prose">{tourPlan.notes}</p>
      ) : (
        <p className="dps-empty">No access or prep notes on this tour plan.</p>
      )}
    </div>
  );
}

function DebriefReactionsList({ reactions }: { reactions: readonly PropertyDebriefReaction[] }) {
  return (
    <ul className="dps-reactions">
      {keyedItems(reactions, (entry) => `${entry.respondent ?? ""}:${entry.reaction}:${entry.note ?? ""}`).map(
        ({ key, item: entry }) => {
          const reaction = REACTION_META[entry.reaction] ?? { label: entry.reaction, tone: "neutral" as const };
          return (
            <li key={key} className="dps-reaction-row">
              <div className="dps-reaction-head">
                <span className="dps-pill" data-tone={reaction.tone}>
                  {reaction.label}
                </span>
                {entry.respondent && <span className="dps-strong">{entry.respondent}</span>}
                {entry.tags.map((tag) => (
                  <span key={tag} className="dps-source-tag">
                    {tag}
                  </span>
                ))}
              </div>
              {entry.note && <p className="dps-prose">{entry.note}</p>}
            </li>
          );
        },
      )}
    </ul>
  );
}

function TourDebriefSection({
  tourPlan,
  tourFeedback,
  debriefStatus,
  debriefNotes,
  debriefReactions,
}: {
  tourPlan: PropertySheetTourPlanNotes | null | undefined;
  tourFeedback: readonly string[];
  debriefStatus: PropertyDebriefState["status"];
  debriefNotes: readonly string[];
  debriefReactions: readonly PropertyDebriefReaction[];
}) {
  const hasDebriefItems = debriefNotes.length > 0 || debriefReactions.length > 0;
  const hasTourContent =
    Boolean(tourPlan) ||
    tourFeedback.length > 0 ||
    debriefStatus === "loading" ||
    debriefStatus === "error" ||
    hasDebriefItems;

  return (
    <section className="dps-section" aria-label="Tour logistics and debrief">
      <div className="dps-section-head">
        <h3>Tour logistics, access &amp; debrief</h3>
      </div>
      {hasTourContent ? (
        <div className="dps-tour-stack">
          {tourPlan && <TourPlanCard tourPlan={tourPlan} />}
          {tourFeedback.length > 0 && (
            <div className="dps-subblock">
              <h4>Tour feedback</h4>
              <ul className="dps-note-list">
                {keyedItems(tourFeedback, (entry) => entry).map(({ key, item: entry }) => (
                  <li key={key}>{entry}</li>
                ))}
              </ul>
            </div>
          )}
          {debriefStatus === "loading" && (
            <p className="dps-status" role="status">
              Loading tour debrief…
            </p>
          )}
          {debriefStatus === "error" && (
            <p className="dps-status" role="status">
              The tour debrief could not be loaded.
            </p>
          )}
          {hasDebriefItems && (
            <div className="dps-subblock">
              <h4>Tour debrief</h4>
              {debriefNotes.length > 0 && (
                <ul className="dps-note-list">
                  {keyedItems(debriefNotes, (entry) => entry).map(({ key, item: entry }) => (
                    <li key={key}>{entry}</li>
                  ))}
                </ul>
              )}
              {debriefReactions.length > 0 && <DebriefReactionsList reactions={debriefReactions} />}
            </div>
          )}
        </div>
      ) : (
        <p className="dps-empty">No tour notes or debrief recorded.</p>
      )}
    </section>
  );
}

function leaseTermPairs(lease: PropertySheetLeaseTerms): [string, string | null][] {
  return [
    ["Rent / SF / yr", formatDollars(lease.rent_per_sf_yr)],
    ["NNN / SF / yr", formatDollars(lease.nnn_per_sf_yr)],
    ["Term", formatMonths(lease.term_months)],
    ["TI / SF", formatDollars(lease.ti_per_sf)],
    ["Free rent", formatMonths(lease.free_rent_months)],
    ["Escalation", formatPercent(lease.escalation_pct)],
    ["Executed", formatSheetDate(lease.executed_on)],
    ["Commencement", formatSheetDate(lease.commencement_on)],
    ["Expires", formatSheetDate(lease.expiration_on)],
    ["Rent starts", formatSheetDate(lease.rent_starts_on)],
    ["Rent after delivery", formatDays(lease.rent_days_after_delivery)],
    ["Expense structure", lease.expense_structure ?? null],
  ];
}

function offerTermPairs(offer: PropertySheetOffer): [string, string | null][] {
  return [
    ["Rent / SF / yr", formatDollars(offer.rent_per_sf_yr)],
    ["NNN / SF / yr", formatDollars(offer.nnn_per_sf_yr)],
    ["Term", formatMonths(offer.term_months)],
    ["TI / SF", formatDollars(offer.ti_per_sf)],
    ["Free rent", formatMonths(offer.free_rent_months)],
    ["Escalation", formatPercent(offer.escalation_pct)],
    ["Expires", formatSheetDate(offer.expires_on)],
    ["Commencement", formatSheetDate(offer.commencement_on)],
    ["Commencement after delivery", formatDays(offer.commencement_days_after_delivery)],
    ["Submarket", offer.submarket_condition ?? null],
  ];
}

function LeaseAndOffersSection({
  leaseTerms,
  offers,
}: {
  leaseTerms: PropertySheetLeaseTerms | null | undefined;
  offers: readonly PropertySheetOffer[];
}) {
  return (
    <section className="dps-section" aria-label="Lease and offers">
      <div className="dps-section-head">
        <h3>Current lease &amp; offer rounds</h3>
      </div>
      {leaseTerms || offers.length > 0 ? (
        <div className="dps-terms-stack">
          {leaseTerms && (
            <TermsBlock
              title="Current lease"
              badge={leaseTerms.version != null ? `v${leaseTerms.version}` : null}
              badgeTone="ok"
              pairs={leaseTermPairs(leaseTerms)}
              otherTerms={leaseTerms.other_terms}
            />
          )}
          {offers.map((offer) => (
            <TermsBlock
              key={offer.id}
              title={`Round ${offer.round}`}
              badge={offerStatusLabel(offer.status)}
              badgeTone={offerTone(offer.status)}
              meta={[
                offer.from_party_name,
                offer.from_role_label,
                offer.offered_at ? formatSheetDate(offer.offered_at) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              pairs={offerTermPairs(offer)}
              otherTerms={offer.other_terms}
              claims={offer.claims}
            />
          ))}
        </div>
      ) : (
        <p className="dps-empty">No lease terms or offers recorded.</p>
      )}
    </section>
  );
}

function PropertyNotesSection({ notes }: { notes: readonly string[] }) {
  if (!notes.length) return null;
  return (
    <section className="dps-section" aria-label="Property notes">
      <div className="dps-section-head">
        <h3>Property notes</h3>
        <span className="dps-count">{notes.length}</span>
      </div>
      <ul className="dps-note-list">
        {keyedItems(notes, (note) => note).map(({ key, item: note }) => (
          <li key={key}>{note}</li>
        ))}
      </ul>
    </section>
  );
}

export function DealPropertySheet({
  titleId,
  property,
  offers,
  photoUrl,
  onClose,
  loadDebrief,
  initialDebrief,
}: DealPropertySheetProps) {
  const [debrief, setDebrief] = useState<PropertyDebriefState>(
    () => initialDebrief ?? (loadDebrief ? { status: "loading" } : { status: "idle" }),
  );

  useEffect(() => {
    if (!loadDebrief) return;
    const controller = new AbortController();
    setDebrief({ status: "loading" });
    loadDebrief(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setDebrief(data ? { status: "ready", notes: data.notes, reactions: data.reactions } : { status: "idle" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setDebrief({ status: "error" });
      });
    return () => controller.abort();
  }, [loadDebrief]);

  const title = property.name || property.address || "Property";
  const suites = property.suites ?? [];
  const propertyNotes = property.notes ?? [];
  const suiteFact = formatSuiteFact(suites);
  const existingNotes = new Set(propertyNotes);
  const debriefNotes =
    debrief.status === "ready"
      ? [...new Set(debrief.notes)].filter((note) => note.trim().length > 0 && !existingNotes.has(note))
      : [];
  const debriefReactions = debrief.status === "ready" ? debrief.reactions : [];

  return (
    <article className="dps-sheet">
      <PropertySheetHeader
        titleId={titleId}
        title={title}
        property={property}
        latestOffer={offers[0] ?? null}
        onClose={onClose}
      />
      <div className="dps-body">
        <PropertyOverviewSection title={title} property={property} photoUrl={photoUrl} suiteFact={suiteFact} />
        <ListingContactsSection contacts={property.contacts ?? []} />
        <SuitesSection suites={suites} suiteFact={suiteFact} />
        <TourDebriefSection
          tourPlan={property.tour_plan_notes}
          tourFeedback={property.tour_feedback ?? []}
          debriefStatus={debrief.status}
          debriefNotes={debriefNotes}
          debriefReactions={debriefReactions}
        />
        <LeaseAndOffersSection leaseTerms={property.lease_terms} offers={offers} />
        <PropertyNotesSection notes={propertyNotes} />
      </div>
    </article>
  );
}

export function mountDealPropertySheet(host: HTMLElement, props: DealPropertySheetProps) {
  const root = createBoundedRoot(host, "deal-property-sheet");
  flushSync(() => root.render(<DealPropertySheet {...props} />));
  return {
    update(nextProps: DealPropertySheetProps) {
      flushSync(() => root.render(<DealPropertySheet {...nextProps} />));
    },
    dispose() {
      root.unmount();
    },
  };
}
