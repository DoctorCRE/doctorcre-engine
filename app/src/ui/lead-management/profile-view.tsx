import { type FormEvent, type MouseEventHandler, useCallback, useId, useRef, useState } from "react";
import type { EmailCheckStatus, LeadEnrolledBy, LeadProfile } from "../../../../shared/lead-management-wire.ts";
import { emailTopic } from "../../../../shared/plain-activity.ts";
import { emailActivity, isEmailActivity, recentDay } from "../plain-activity.ts";
import {
  channelLabels,
  emailLabels,
  type LeadClient,
  leadProfileHref,
  leadTime,
  playLabels,
  useLeadDocFocus,
  useLeadMutation,
  useLeadRead,
  verticalLabels,
} from "./client.ts";
import { OpportunitySection } from "./opportunity-section.tsx";

const outcomes = {
  spoke_staff: "Spoke with staff",
  met_office_mgr: "Met office manager",
  met_doctor: "Met doctor",
  left_materials: "Left materials",
  not_interested: "Declined further contact",
  wrong_address: "Wrong address",
};

export function EmailBadge({ status }: { status: EmailCheckStatus }) {
  const tone = { verified: "ok", mx_ok: "warn", invalid: "danger", role_address: "warn", unverified: undefined };
  return (
    <span className="v2-tag" data-status={tone[status]}>
      {emailLabels[status]}
    </span>
  );
}

export function EnrollmentBadge({ enrollment }: { enrollment: LeadEnrolledBy | null }) {
  if (!enrollment) return null;
  return (
    <span className="v2-tag lead-management-enrollment">
      {enrollment.status === "active" ? "Enrolled by" : "Draft by"} {enrollment.first_name}
    </span>
  );
}

type Action = "claim" | "walk_in" | "decline" | "dnc";
type LeadRecord = Pick<
  LeadProfile,
  "id" | "candidate_id" | "party_id" | "do_not_contact" | "play_category" | "action_channel"
> & { can_convert?: boolean };
const actionLabels: Record<Action, string> = {
  claim: "Claim",
  walk_in: "Log Walk-In",
  decline: "Decline",
  dnc: "Mark DNC",
};

const dealHref = (partyId: string) => `/deals?${new URLSearchParams({ prospect: partyId, convert: "1" })}`;

async function executeLeadAction({
  action,
  client,
  record,
  fields,
  unclaimed,
  visit,
}: {
  action: Action | undefined;
  client: LeadClient;
  record: LeadRecord;
  fields: FormData;
  unclaimed: boolean;
  visit: { id: string; visited_at: string } | null;
}) {
  const field = (name: string) => String(fields.get(name) ?? "").trim();
  const { candidate_id: candidate, party_id: party } = record;
  switch (action) {
    case "claim":
      if (candidate) await client.claim(candidate);
      break;
    case "decline":
      if (candidate) await client.decline(candidate, field("reason"));
      break;
    case "dnc":
      await client.markDnc(record.id, field("reason"));
      break;
    case "walk_in":
      if (!visit) break;
      await client.walkIn({
        ...(party ? { party_id: party } : { candidate_id: candidate ?? record.id }),
        ...visit,
        welcomed: field("welcomed") === "yes",
        staff_contact_name: field("staff") || null,
        outcome: field("outcome"),
        notes: field("notes") || null,
        next_visit_on: field("next-visit") || null,
        promote: unclaimed && fields.has("promote"),
      });
      break;
  }
}

function WalkInFields({ unclaimed }: { unclaimed: boolean }) {
  const [outcome, setOutcome] = useState("spoke_staff");
  const [welcomed, setWelcomed] = useState(false);
  const canReturn = outcome !== "not_interested" && outcome !== "wrong_address";
  return (
    <>
      <label>
        Outcome
        <select
          className="v2-field"
          name="outcome"
          value={outcome}
          onChange={(event) => {
            setOutcome(event.currentTarget.value);
            setWelcomed(false);
          }}
        >
          {Object.entries(outcomes).map(([value, label]) => (
            <option value={value} key={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Staff contact
        <input className="v2-field" name="staff" />
      </label>
      <label>
        Notes
        <textarea className="v2-field" name="notes" />
      </label>
      {canReturn && (
        <label>
          Did the office welcome a follow-up?
          <select
            className="v2-field"
            name="welcomed"
            value={welcomed ? "yes" : "no"}
            onChange={(event) => setWelcomed(event.currentTarget.value === "yes")}
          >
            <option value="no">No</option>
            <option value="yes">Yes</option>
          </select>
        </label>
      )}
      {welcomed && (
        <label>
          Follow-up draft date
          <input className="v2-field" type="date" name="next-visit" required />
        </label>
      )}
      {canReturn && unclaimed && (
        <label className="lead-management-check">
          <input type="checkbox" name="promote" /> Claim as a worked lead
        </label>
      )}
    </>
  );
}

function LeadActionForm({
  action,
  busy,
  error,
  title,
  unclaimed,
  onSubmit,
  onCancel,
}: {
  action: Action;
  busy: boolean;
  error: string | null;
  title: string;
  unclaimed: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  return (
    <form
      className={`lead-management-form lead-management-card${action === "walk_in" ? " office-visit-form" : ""}`}
      aria-labelledby={title}
      onSubmit={onSubmit}
    >
      <h3 id={title}>{actionLabels[action]}</h3>
      {action === "claim" && <p>Claim this prospect as your worked lead?</p>}

      {action === "dnc" && <p>Place a do-not-contact hold on this lead.</p>}
      {(action === "decline" || action === "dnc") && (
        <label>
          Reason
          <textarea className="v2-field" name="reason" required />
        </label>
      )}
      {action === "walk_in" && <WalkInFields unclaimed={unclaimed} />}
      {error && (
        <p role="alert" className="v2-field-error">
          {error}
        </p>
      )}
      <div className="lead-management-actions">
        <button className="v2-btn v2-btn--primary" disabled={busy} type="submit">
          {busy ? "Saving…" : action === "walk_in" ? "Save visit" : "Confirm"}
        </button>
        <button className="v2-btn v2-btn--quiet" disabled={busy} type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function LeadActions({
  client,
  record,
  surface,
  onSaved,
  mode,
}: {
  client: LeadClient;
  record: LeadRecord;
  surface: "profile" | "categories";
  onSaved: () => void;
  mode: string;
}) {
  const [action, setAction] = useState<Action>();
  const visit = useRef<{ id: string; visited_at: string } | null>(null);
  const [message, setMessage] = useState("");
  const { busy, error, run } = useLeadMutation();
  const title = useId();
  const { candidate_id: candidate, party_id: party, do_not_contact: blocked } = record;
  const unclaimed = candidate !== null && party === null;
  const leaseProspect = record.play_category === "lease_renewal";
  const enrollment = new URLSearchParams({
    tab: "campaigns",
    ...(candidate ? { candidate } : { party: party ?? record.id }),
  });
  if (mode) enrollment.set("mode", mode);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const reason = String(fields.get("reason") ?? "").trim();
    if ((action === "decline" || action === "dnc") && !reason) {
      setMessage("Enter a reason.");
      return;
    }
    setMessage("");
    void run(
      () => executeLeadAction({ action, client, record, fields, unclaimed, visit: visit.current }),
      () => {
        setMessage(action === "walk_in" ? "Walk-in logged." : "Lead updated.");
        setAction(undefined);
        onSaved();
      },
    );
  }

  function button(choice: Action) {
    return (
      <button
        type="button"
        className={`v2-btn v2-btn--secondary${choice === "walk_in" ? " office-visits-link" : ""}`}
        aria-expanded={action === choice}
        disabled={busy}
        onClick={() => {
          setMessage("");
          if (choice === "walk_in" && action !== choice) {
            visit.current = { id: crypto.randomUUID(), visited_at: new Date().toISOString() };
          }
          setAction(choice);
        }}
      >
        {actionLabels[choice]}
      </button>
    );
  }

  return (
    <>
      <div className="lead-management-actions">
        {unclaimed && !blocked && button("claim")}
        {!blocked && (!leaseProspect || record.action_channel === "email") && (
          <a className="v2-btn v2-btn--secondary" href={`/leads?${enrollment}`}>
            Enroll
          </a>
        )}
        {!blocked && (!leaseProspect || record.action_channel !== "research") && button("walk_in")}
        {surface === "categories" && unclaimed && button("decline")}
        {surface === "profile" && !blocked && record.can_convert && party && (
          <a className="v2-btn v2-btn--secondary" href={dealHref(party)}>
            Convert to deal
          </a>
        )}
        {surface === "profile" && !blocked && button("dnc")}
      </div>
      {action && (
        <LeadActionForm
          action={action}
          busy={busy}
          error={error}
          title={title}
          unclaimed={unclaimed}
          onSubmit={submit}
          onCancel={() => {
            setAction(undefined);
            setMessage("");
          }}
        />
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}

function TimelineEntry({
  entry,
  profile,
  selected,
}: {
  entry: LeadProfile["timeline"][number];
  selected: boolean;
  profile: Pick<LeadProfile, "address" | "party_id" | "name">;
}) {
  const when = recentDay(entry.happened_at);
  const properties = profile.address ? [{ name: null, address: profile.address }] : [];
  const evidence = (original: string | null) => (
    <details open={selected || undefined}>
      <summary>Details</summary>
      <time dateTime={entry.happened_at}>{leadTime(entry.happened_at)}</time>
      {original && <p>{original}</p>}
    </details>
  );
  switch (entry.kind) {
    case "activity": {
      const mail = isEmailActivity(entry.activity_kind);
      const line = mail
        ? emailActivity({
            summary: entry.summary,
            properties,
            contacts: profile.party_id ? [{ name: profile.name, email: null, role: "lead" }] : [],
          })
        : entry.summary || entry.activity_kind.replaceAll("_", " ");
      return (
        <>
          <strong>
            {line} {when}
          </strong>
          {evidence(mail ? entry.summary : null)}
        </>
      );
    }
    case "outreach_send":
      return (
        <>
          <strong>
            {emailTopic(entry.subject, properties) || "Email"} {entry.status} {when}
          </strong>
          {evidence(entry.subject)}
        </>
      );
    case "walk_in":
      return (
        <>
          <strong>
            {outcomes[entry.outcome]} {when}
          </strong>
          <p>Walk-in{entry.staff_contact_name && ` with ${entry.staff_contact_name}`}</p>
          {entry.notes && <p>{entry.notes}</p>}
          {entry.next_visit_on && (
            <p>
              Follow-up draft <time dateTime={entry.next_visit_on}>{entry.next_visit_on}</time>
            </p>
          )}
          {evidence(null)}
        </>
      );
    case "marketing_inquiry":
      return (
        <>
          <strong>
            {entry.summary} {when}
          </strong>
          <p>Marketing inquiry</p>
          {evidence(null)}
        </>
      );
  }
}

function SourcingProvenance({ profile }: { profile: Awaited<ReturnType<LeadClient["profile"]>> }) {
  return (
    <section className="lead-management-card lead-sourcing-provenance">
      <h3>Sourcing provenance</h3>
      <p>{profile.provenance.source ?? "Unknown source"}</p>
      {profile.provenance.first_seen_at && <p>First seen {leadTime(profile.provenance.first_seen_at)} CT</p>}
      {profile.provenance.promotion && (
        <p>
          Promoted {leadTime(profile.provenance.promotion.promoted_at)} CT
          {profile.provenance.promotion.changed_by_job &&
            ` · ${profile.provenance.promotion.changed_by_job.replaceAll("_", " ")}`}
        </p>
      )}
      {profile.provenance.signals.length > 0 ? (
        <ul className="lead-management-list">
          {profile.provenance.signals.map((signal) => (
            <li key={signal.id}>
              {signal.source_url ? <a href={signal.source_url}>{signal.summary}</a> : <strong>{signal.summary}</strong>}
              <small>{[signal.source_id, signal.signal_date].filter(Boolean).join(" · ")}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p>No corroborating signals recorded.</p>
      )}
    </section>
  );
}

function ProfileView({
  profile,
  client,
  onSaved,
  mode,
}: {
  profile: Awaited<ReturnType<LeadClient["profile"]>>;
  client: LeadClient;
  onSaved: () => void;
  mode: string;
}) {
  useLeadDocFocus(profile);
  const location = [profile.city, profile.county && `${profile.county} County`, profile.state]
    .filter(Boolean)
    .join(" · ");
  const timeline = [...profile.timeline].sort((a, b) => b.happened_at.localeCompare(a.happened_at));
  const sourceActivity = new URLSearchParams(window.location.search).get("activity");
  const focusSource = useCallback((entry: HTMLLIElement | null) => entry?.focus(), []);
  return (
    <>
      <header className="lead-management-form">
        <div className="lead-management-actions">
          <span className="v2-tag">{profile.party_id ? "Worked lead" : "Prospect"}</span>
          <EnrollmentBadge enrollment={profile.enrolled_by} />
          {profile.do_not_contact && (
            <span className="v2-tag" data-status="danger">
              Do not contact
            </span>
          )}
        </div>
        <h2>{profile.name}</h2>
        {profile.practice_name && profile.practice_name !== profile.name && <p>{profile.practice_name}</p>}
        <LeadActions client={client} record={profile} surface="profile" onSaved={onSaved} mode={mode} />
      </header>
      <div className="lead-management-grid">
        {(profile.party_id ||
          (!profile.do_not_contact &&
            !profile.provenance.signals.some(({ source_id }) => source_id === "identity_check"))) && (
          <OpportunitySection
            client={client.opportunity}
            id={profile.party_id ?? profile.id}
            held={profile.do_not_contact === true}
          />
        )}
        <section className="lead-management-card">
          <h3>Bio &amp; lease window</h3>
          <dl className="lead-management-facts">
            <dt>Play</dt>
            <dd>{playLabels[profile.play_category]}</dd>
            <dt>Vertical</dt>
            <dd>{verticalLabels[profile.vertical]}</dd>
            <dt>Location</dt>
            <dd>{location || "Unknown"}</dd>
            {profile.specialty && (
              <>
                <dt>Specialty</dt>
                <dd>{profile.specialty}</dd>
              </>
            )}
            {profile.license && (
              <>
                <dt>License</dt>
                <dd>{profile.license}</dd>
              </>
            )}
            {profile.npi && (
              <>
                <dt>NPI</dt>
                <dd>{profile.npi}</dd>
              </>
            )}
            <dt>Lease estimate</dt>
            <dd>
              {profile.estimated_lease_on ? (
                <>
                  <time dateTime={profile.estimated_lease_on}>{profile.estimated_lease_on.slice(0, 7)}</time>
                  {profile.lease_estimate_source && <p>{profile.lease_estimate_source}</p>}
                </>
              ) : (
                "Unknown"
              )}
            </dd>
          </dl>
        </section>
        <section className="lead-management-card">
          <h3>Contact &amp; email verification</h3>
          <dl className="lead-management-facts">
            <dt>Action channel</dt>
            <dd>{channelLabels[profile.action_channel]}</dd>
            <dt>Email</dt>
            <dd>
              {profile.emails.length
                ? profile.emails.map(({ email, status }) => (
                    <div className="lead-management-actions" key={email}>
                      {email} <EmailBadge status={status} />
                    </div>
                  ))
                : "No email on file"}
            </dd>
            <dt>Phone</dt>
            <dd>{profile.phones.join(", ") || "No phone on file"}</dd>
            <dt>Address</dt>
            <dd>{profile.address || "No address on file"}</dd>
          </dl>
        </section>
        <SourcingProvenance profile={profile} />
        <section className="lead-management-card">
          <h3>Nearby Territory Radar signals</h3>
          {profile.territory_radar.length ? (
            <ul className="lead-management-list">
              {profile.territory_radar.map((signal) => (
                <li key={signal.id}>
                  <a href={signal.source_url}>{signal.title}</a>
                  <small>
                    {signal.corridor} · {leadTime(signal.detected_at)} CT
                  </small>
                  {signal.summary && <p>{signal.summary}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p>No nearby signals recorded.</p>
          )}
        </section>
      </div>
      <section className="lead-management-card">
        <h3>Touch history</h3>
        {timeline.length ? (
          <ol className="lead-management-list">
            {timeline.map((entry) => {
              const selected = entry.kind === "activity" && entry.id === sourceActivity;
              return (
                <li
                  key={`${entry.kind}:${entry.id}`}
                  ref={selected ? focusSource : undefined}
                  tabIndex={selected ? -1 : undefined}
                >
                  <TimelineEntry entry={entry} profile={profile} selected={selected} />
                </li>
              );
            })}
          </ol>
        ) : (
          <p>No touches recorded yet.</p>
        )}
      </section>
    </>
  );
}

export function LeadProfileScreen({
  client,
  id,
  mode,
  onSaved,
}: {
  client: LeadClient;
  id: string;
  mode: string;
  onSaved?: () => void;
}) {
  const read = useCallback((signal: AbortSignal) => client.profile(id, signal), [client, id]);
  const { state, refresh } = useLeadRead(read);
  if (state.kind === "loading") return <p role="status">Loading lead profile…</p>;
  if (state.kind === "error")
    return (
      <div role="alert">
        {state.message}{" "}
        <button type="button" className="v2-btn v2-btn--secondary" onClick={refresh}>
          Retry
        </button>
      </div>
    );
  return (
    <ProfileView
      profile={state.data}
      client={client}
      mode={mode}
      onSaved={() => {
        refresh();
        onSaved?.();
      }}
    />
  );
}

export function ProfileLink({
  id,
  mode,
  children,
  onClick,
}: {
  id: string;
  mode: string;
  children: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  const href = leadProfileHref(id);
  return (
    <a href={mode ? `${href}?${new URLSearchParams({ mode })}` : href} onClick={onClick}>
      {children}
    </a>
  );
}
