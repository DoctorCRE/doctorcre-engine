import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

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

export type PropertySheetLeaseTerms = {
  version?: number | null;
  executed_on?: string | null;
  commencement_on?: string | null;
  expiration_on?: string | null;
  rent_per_sf_yr?: number | null;
  nnn_per_sf_yr?: number | null;
  term_months?: number | null;
  ti_per_sf?: number | null;
  free_rent_months?: number | null;
  escalation_pct?: number | null;
  rent_starts_on?: string | null;
  rent_days_after_delivery?: number | null;
  expense_structure?: string | null;
  other_terms?: string | null;
};

export type PropertySheetOfferClaim = {
  claim_type?: string | null;
  claim_type_label?: string | null;
  floor_rent_per_sf_yr?: number | null;
  quote?: string | null;
  note?: string | null;
};

export type PropertySheetOffer = {
  id: string;
  round: number;
  status: string | null;
  from_party_name?: string | null;
  from_role_label?: string | null;
  offered_at?: string | null;
  expires_on?: string | null;
  rent_per_sf_yr?: number | null;
  nnn_per_sf_yr?: number | null;
  term_months?: number | null;
  ti_per_sf?: number | null;
  free_rent_months?: number | null;
  escalation_pct?: number | null;
  commencement_on?: string | null;
  commencement_days_after_delivery?: number | null;
  submarket_condition?: string | null;
  other_terms?: string | null;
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

export function DealPropertySheet({
  titleId,
  property,
  offers,
  photoUrl,
  onClose,
  loadDebrief,
  initialDebrief,
}: DealPropertySheetProps) {
  const [photoFailed, setPhotoFailed] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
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
  const showSubtitle = Boolean(property.name && property.address && property.name !== property.address);
  const mapUrl = propertyMapUrl(property);
  const suites = property.suites ?? [];
  const contacts = property.contacts ?? [];
  const propertyNotes = property.notes ?? [];
  const tourFeedback = property.tour_feedback ?? [];
  const suiteSummary = summarizeSuites(suites);
  const latestOffer = offers[0] ?? null;

  const touredLabel = property.toured_at
    ? `Toured ${formatSheetDate(property.toured_at)}`
    : property.tour_plan_notes?.planned_on
      ? `Tour planned ${formatSheetDate(property.tour_plan_notes.planned_on)}`
      : "Not toured yet";
  const touredTone = property.toured_at ? "ok" : property.tour_plan_notes?.planned_on ? "info" : "neutral";
  const offerSummary = latestOffer
    ? `Round ${latestOffer.round} · ${offerStatusLabel(latestOffer.status)}`
    : "No offer yet";

  const existingNotes = new Set(propertyNotes);
  const debriefNotes =
    debrief.status === "ready"
      ? [...new Set(debrief.notes)].filter((note) => note.trim().length > 0 && !existingNotes.has(note))
      : [];
  const debriefReactions = debrief.status === "ready" ? debrief.reactions : [];

  const suiteFact =
    suiteSummary.count > 0
      ? `${suiteSummary.count} ${suiteSummary.count === 1 ? "suite" : "suites"}${suiteSummary.totalSf ? ` · ${formatSf(suiteSummary.totalSf)}` : ""}`
      : null;

  const specPairs: [string, string | null][] = [
    ["Building type", property.building_type ?? null],
    ["Class", property.building_class ?? null],
    ["Year built", property.year_built != null ? String(property.year_built) : null],
    ["Stories", property.stories != null ? String(property.stories) : null],
    ["Published size", formatSf(property.website_facts?.size_sf)],
    ["Asking rate", property.website_facts?.rate ?? null],
    ["Suites", suiteFact],
    ["Last toured", property.toured_at ? formatSheetDate(property.toured_at) : "Not toured yet"],
    ["Latest offer", offerSummary],
  ];

  const copied = copiedAddress === property.address.trim() && copiedAddress !== "";
  const handleCopyAddress = async () => {
    const address = property.address.trim();
    if (!address || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopiedAddress(address);
    } catch {
      setCopiedAddress(null);
    }
  };

  const architecturalSummary = [
    property.building_type,
    property.building_class ? `Class ${property.building_class}` : null,
    property.year_built != null ? `Built ${property.year_built}` : null,
    property.stories != null ? `${property.stories} ${property.stories === 1 ? "story" : "stories"}` : null,
  ].filter(Boolean);

  const hasTourContent =
    Boolean(property.tour_plan_notes) ||
    tourFeedback.length > 0 ||
    debrief.status === "loading" ||
    debrief.status === "error" ||
    debriefNotes.length > 0 ||
    debriefReactions.length > 0;

  return (
    <article className="dps-sheet">
      <header className="dps-header">
        <div className="dps-heading">
          <h2 id={titleId}>{title}</h2>
          {showSubtitle && <p className="dps-address">{property.address}</p>}
          <div className="dps-badges">
            <span className="dps-pill" data-tone={touredTone}>
              {touredLabel}
            </span>
            <span className="dps-pill" data-tone={latestOffer ? offerTone(latestOffer.status) : "neutral"}>
              {offerSummary}
            </span>
          </div>
        </div>
        <div className="dps-actions">
          {property.address.trim() && (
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

      <div className="dps-body">
        <section className="dps-hero" aria-label="Property overview">
          <div className="dps-hero-media">
            {photoUrl && !photoFailed ? (
              <img className="dps-photo" src={photoUrl} alt={title} onError={() => setPhotoFailed(true)} />
            ) : (
              <div className="dps-hero-placeholder">
                <span className="dps-placeholder-eyebrow">Tour packet</span>
                <p className="dps-placeholder-title">{property.address || title}</p>
                {architecturalSummary.length > 0 && (
                  <p className="dps-placeholder-meta">{architecturalSummary.join(" · ")}</p>
                )}
                <span className="dps-placeholder-caption">No published photo</span>
              </div>
            )}
          </div>
          <div className="dps-hero-specs">
            <h3>Key specifications</h3>
            <FactPairs pairs={specPairs} className="dps-specs" />
          </div>
        </section>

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
                      {contact.phone && (
                        <a className="dps-channel" href={`tel:${contact.phone}`}>
                          {contact.phone}
                        </a>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="dps-empty">No listing contacts recorded.</p>
          )}
        </section>

        {suites.length > 0 && (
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
                  {keyedItems(
                    suites,
                    (suite) => `${suite.label ?? "suite"}:${suite.floor ?? ""}:${suite.area_sf ?? ""}`,
                  ).map(({ key, item: suite }) => {
                    const areaText = formatSf(suite.area_sf);
                    const basis = areaBasisLabel(suite.area_basis);
                    return (
                      <tr key={key}>
                        <td className="dps-strong">{suite.label ?? "Suite"}</td>
                        <td className="dps-num">{suite.floor != null ? `Floor ${suite.floor}` : "—"}</td>
                        <td className="dps-num">
                          {areaText ? `${areaText}${basis ? ` · ${basis}` : ""}` : (basis ?? "—")}
                        </td>
                        <td>{suite.condition ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="dps-section" aria-label="Tour logistics and debrief">
          <div className="dps-section-head">
            <h3>Tour logistics, access &amp; debrief</h3>
          </div>
          {hasTourContent ? (
            <div className="dps-tour-stack">
              {property.tour_plan_notes && (
                <div className="dps-access-card">
                  <div className="dps-access-head">
                    <span className="dps-access-label">Tour plan</span>
                    <span className="dps-meta">
                      {[
                        formatSheetDate(property.tour_plan_notes.planned_on),
                        formatClockTime(property.tour_plan_notes.planned_start_time),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>
                  {property.tour_plan_notes.notes?.trim() ? (
                    <p className="dps-prose">{property.tour_plan_notes.notes}</p>
                  ) : (
                    <p className="dps-empty">No access or prep notes on this tour plan.</p>
                  )}
                </div>
              )}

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

              {debrief.status === "loading" && (
                <p className="dps-status" role="status">
                  Loading tour debrief…
                </p>
              )}
              {debrief.status === "error" && (
                <p className="dps-status" role="status">
                  The tour debrief could not be loaded.
                </p>
              )}
              {(debriefNotes.length > 0 || debriefReactions.length > 0) && (
                <div className="dps-subblock">
                  <h4>Tour debrief</h4>
                  {debriefNotes.length > 0 && (
                    <ul className="dps-note-list">
                      {keyedItems(debriefNotes, (entry) => entry).map(({ key, item: entry }) => (
                        <li key={key}>{entry}</li>
                      ))}
                    </ul>
                  )}
                  {debriefReactions.length > 0 && (
                    <ul className="dps-reactions">
                      {keyedItems(
                        debriefReactions,
                        (entry) => `${entry.respondent ?? ""}:${entry.reaction}:${entry.note ?? ""}`,
                      ).map(({ key, item: entry }) => {
                        const reaction = REACTION_META[entry.reaction] ?? {
                          label: entry.reaction,
                          tone: "neutral" as const,
                        };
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
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="dps-empty">No tour notes or debrief recorded.</p>
          )}
        </section>

        <section className="dps-section" aria-label="Lease and offers">
          <div className="dps-section-head">
            <h3>Current lease &amp; offer rounds</h3>
          </div>
          {property.lease_terms || offers.length > 0 ? (
            <div className="dps-terms-stack">
              {property.lease_terms && (
                <TermsBlock
                  title="Current lease"
                  badge={property.lease_terms.version != null ? `v${property.lease_terms.version}` : null}
                  badgeTone="ok"
                  pairs={[
                    ["Rent / SF / yr", formatDollars(property.lease_terms.rent_per_sf_yr)],
                    ["NNN / SF / yr", formatDollars(property.lease_terms.nnn_per_sf_yr)],
                    ["Term", formatMonths(property.lease_terms.term_months)],
                    ["TI / SF", formatDollars(property.lease_terms.ti_per_sf)],
                    ["Free rent", formatMonths(property.lease_terms.free_rent_months)],
                    ["Escalation", formatPercent(property.lease_terms.escalation_pct)],
                    ["Executed", formatSheetDate(property.lease_terms.executed_on)],
                    ["Commencement", formatSheetDate(property.lease_terms.commencement_on)],
                    ["Expires", formatSheetDate(property.lease_terms.expiration_on)],
                    ["Rent starts", formatSheetDate(property.lease_terms.rent_starts_on)],
                    ["Rent after delivery", formatDays(property.lease_terms.rent_days_after_delivery)],
                    ["Expense structure", property.lease_terms.expense_structure ?? null],
                  ]}
                  otherTerms={property.lease_terms.other_terms}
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
                  pairs={[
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
                  ]}
                  otherTerms={offer.other_terms}
                  claims={offer.claims}
                />
              ))}
            </div>
          ) : (
            <p className="dps-empty">No lease terms or offers recorded.</p>
          )}
        </section>

        {propertyNotes.length > 0 && (
          <section className="dps-section" aria-label="Property notes">
            <div className="dps-section-head">
              <h3>Property notes</h3>
              <span className="dps-count">{propertyNotes.length}</span>
            </div>
            <ul className="dps-note-list">
              {keyedItems(propertyNotes, (note) => note).map(({ key, item: note }) => (
                <li key={key}>{note}</li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </article>
  );
}

export function mountDealPropertySheet(host: HTMLElement, props: DealPropertySheetProps) {
  const root = createRoot(host);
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
