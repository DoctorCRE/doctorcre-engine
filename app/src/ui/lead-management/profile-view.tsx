import { type FormEvent, type MouseEventHandler, useCallback, useId, useRef, useState } from "react";
import type { EmailCheckStatus, LeadEnrolledBy, LeadProfile } from "../../../../shared/lead-management-wire.ts";
import { LEAD_STAGE_ORDER, type LeadStage } from "../../../../shared/leads.ts";
import { emailTopic } from "../../../../shared/plain-activity.ts";
import { RADAR_CORRIDORS } from "../../../../shared/territory-radar-wire.ts";
import { privateSession, READ_ONLY_REASON } from "../js/private-session.ts";
import { emailActivity, isEmailActivity, recentDay } from "../plain-activity.ts";
import { RelationshipsRecord } from "../relationships/record.tsx";
import {
  channelLabels,
  emailLabels,
  type LeadClient,
  leadDay,
  leadProfileHref,
  leadTime,
  leaseMonth,
  playLabels,
  sourceDetails,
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

const stageLabels: Record<LeadStage, string> = {
  new: "New",
  qualified: "Qualified",
  outreach_active: "Outreach active",
  engaged: "Engaged",
  nurture: "Nurture",
  opportunity: "Opportunity",
  archived: "Archived",
};

function emailHref(email: string) {
  const [local, domain, extra] = email.split("@");
  if (local && domain && extra === undefined && !/[<>\s\p{C}]/u.test(email)) {
    return `mailto:${encodeURIComponent(local)}@${encodeURIComponent(domain)}`;
  }
}

function dialablePhone(phone: string) {
  if (/[^\d(). +-]/.test(phone)) return;
  const dial = phone.replace(/[(). -]/g, "");
  if (/^\+?\d{7,15}$/.test(dial)) return dial;
}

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
  walk_in: "Log a visit",
  decline: "Decline",
  dnc: "Do not contact",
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

function sourceLabel(source: string | null) {
  if (!source) return "Unknown source";
  return sourceDetails.get(source)?.name ?? source.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

function SourcingProvenance({ profile }: { profile: Awaited<ReturnType<LeadClient["profile"]>> }) {
  return (
    <section className="lead-management-card lead-sourcing-provenance">
      <h3>Where it came from</h3>
      <p>{sourceLabel(profile.provenance.source)}</p>
      {profile.provenance.first_seen_at && <p>Added {leadDay(profile.provenance.first_seen_at)}</p>}
      {profile.provenance.promotion && (
        <p>
          Promoted {leadTime(profile.provenance.promotion.promoted_at)} CT
          {profile.provenance.promotion.changed_by_job &&
            ` · ${profile.provenance.promotion.changed_by_job.replaceAll("_", " ")}`}
        </p>
      )}
      {profile.provenance.signals.length > 0 && (
        <ul className="lead-management-list">
          {profile.provenance.signals.map((signal) => (
            <li key={signal.id}>
              {signal.source_url ? <a href={signal.source_url}>{signal.summary}</a> : <strong>{signal.summary}</strong>}
              <small>{[sourceLabel(signal.source_id), signal.signal_date].filter(Boolean).join(" · ")}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Profile = Awaited<ReturnType<LeadClient["profile"]>>;

function WorkedLeadActions({
  client,
  profile,
  partyId,
  reload,
}: {
  client: LeadClient;
  profile: Profile;
  partyId: string;
  reload: (saved: boolean) => Promise<Profile | undefined>;
}) {
  const { stage, base_version, do_not_contact } = profile;
  const readOnly = privateSession()?.readOnly === true;
  const readOnlyReasonId = useId();
  const canChange = !do_not_contact && stage != null && base_version != null;
  const [form, setForm] = useState<"stage" | "note">();
  const [selectedStage, setSelectedStage] = useState<LeadStage>();
  const archiving = selectedStage === "archived";
  const [missingReason, setMissingReason] = useState(false);
  const reasonErrorId = useId();
  const [notice, setNotice] = useState<{ message: string; undo?: { stage: LeadStage; version: number } }>();
  const attempt = useRef<{ intent: string; key: string }>(null);
  const { busy, error, run, clearError } = useLeadMutation();

  function showForm(next?: typeof form) {
    attempt.current = null;
    setSelectedStage(undefined);
    setMissingReason(false);
    setForm(next);
    clearError();
  }

  function keyFor(intent: unknown) {
    const serialized = JSON.stringify(intent);
    if (attempt.current?.intent !== serialized) {
      attempt.current = { intent: serialized, key: crypto.randomUUID() };
    }
    return attempt.current.key;
  }

  function saveStage(next: LeadStage, undo: boolean, reason?: string) {
    if (!canChange) return;
    return run(async () => {
      const result = await client.setStage(partyId, {
        stage: next,
        base_version,
        ...(reason && { reason }),
        idempotency_key: keyFor(["stage", next, base_version, reason]),
      });
      showForm();
      const latest = await reload(result === "saved");
      if (result === "conflict" || latest?.stage !== next) {
        setNotice({ message: "The lead changed. Review the latest stage before trying again." });
      } else if (undo) {
        setNotice({ message: `Stage restored to ${stageLabels[next]}.` });
      } else {
        setNotice({
          message: `Stage changed to ${stageLabels[next]}.`,
          ...(latest.base_version != null && { undo: { stage, version: latest.base_version } }),
        });
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (form === "stage") {
      if (!selectedStage || selectedStage === stage) return;
      const reason = archiving ? String(fields.get("reason") ?? "").trim() : undefined;
      if (archiving && !reason) {
        setMissingReason(true);
        return;
      }
      void saveStage(selectedStage, false, reason);
    } else {
      const summary = String(fields.get("note") ?? "").trim();
      if (!summary) return;
      void run(async () => {
        await client.addNote(partyId, summary, keyFor(["note", summary]));
        showForm();
        await reload(true);
        setNotice({ message: "Note added to Touch history." });
      });
    }
  }

  const undo = notice?.undo;
  return (
    <>
      <div className="lead-management-actions lead-profile-controls">
        {canChange && (
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            aria-expanded={form === "stage"}
            disabled={busy}
            onClick={() => form !== "stage" && showForm("stage")}
          >
            Change stage
          </button>
        )}
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          aria-expanded={form === "note"}
          disabled={busy || readOnly}
          title={readOnly ? READ_ONLY_REASON : undefined}
          aria-describedby={readOnly ? readOnlyReasonId : undefined}
          onClick={() => !readOnly && form !== "note" && showForm("note")}
        >
          Add note
        </button>
      </div>
      {readOnly && (
        <p id={readOnlyReasonId} role="status" className="lead-profile-controls">
          {READ_ONLY_REASON}
        </p>
      )}
      {form && (
        <form className="lead-management-form lead-management-card lead-profile-controls" onSubmit={submit}>
          {form === "stage" ? (
            <>
              <label>
                New stage
                <select
                  className="v2-field"
                  name="stage"
                  required
                  value={selectedStage ?? ""}
                  disabled={busy}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setSelectedStage(LEAD_STAGE_ORDER.find((option) => option === value));
                    setMissingReason(false);
                  }}
                >
                  <option value="" disabled>
                    Choose a stage
                  </option>
                  {LEAD_STAGE_ORDER.filter((option) => option !== stage).map((option) => (
                    <option key={option} value={option}>
                      {stageLabels[option]}
                    </option>
                  ))}
                </select>
              </label>
              {archiving && (
                <>
                  <label>
                    Reason for archiving
                    <input
                      className="v2-field"
                      name="reason"
                      maxLength={240}
                      required
                      disabled={busy}
                      aria-invalid={missingReason}
                      aria-describedby={missingReason ? reasonErrorId : undefined}
                      onInput={() => setMissingReason(false)}
                    />
                  </label>
                  {missingReason && (
                    <p id={reasonErrorId} role="alert" className="v2-field-error">
                      Enter a reason for archiving.
                    </p>
                  )}
                </>
              )}
            </>
          ) : (
            <label>
              Note
              <textarea className="v2-field" name="note" required disabled={busy} />
            </label>
          )}
          <div className="lead-management-actions">
            <button
              className="v2-btn v2-btn--primary"
              type="submit"
              disabled={busy || (form === "stage" && !canChange)}
            >
              {form === "stage" ? "Save stage" : "Save note"}
            </button>
            <button className="v2-btn v2-btn--quiet" type="button" disabled={busy} onClick={() => showForm()}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && (
        <div className="lead-management-actions lead-profile-status">
          <p role="status">{notice.message}</p>
          {canChange && !form && undo && undo.version === base_version && (
            <button
              className="v2-btn v2-btn--quiet"
              type="button"
              disabled={busy}
              onClick={() =>
                void saveStage(undo.stage, true, undo.stage === "archived" ? "Undo stage change" : undefined)
              }
            >
              Undo
            </button>
          )}
        </div>
      )}
    </>
  );
}

function ProfileContact({ profile }: { profile: Profile }) {
  return (
    <section className="lead-management-card">
      <h3>Contact &amp; email verification</h3>
      <dl className="lead-management-facts">
        <dt>Best way to reach</dt>
        <dd>{channelLabels[profile.action_channel]}</dd>
        <dt>Email</dt>
        <dd>
          {profile.emails.length
            ? profile.emails.map(({ email, status }) => {
                const href = emailHref(email);
                return (
                  <div className="lead-management-actions lead-profile-contact" key={email}>
                    {href ? <a href={href}>{email}</a> : email} <EmailBadge status={status} />
                  </div>
                );
              })
            : "No email on file"}
        </dd>
        <dt>Phone</dt>
        <dd>
          {profile.phones.length
            ? profile.phones.map((phone) => {
                const dial = dialablePhone(phone);
                return (
                  <div className="lead-management-actions lead-profile-contact" key={phone}>
                    {dial ? (
                      <>
                        <a href={`tel:${dial}`}>{phone}</a>
                        <a className="v2-btn v2-btn--quiet" href={`sms:${dial}`} aria-label={`Text ${phone}`}>
                          Text
                        </a>
                      </>
                    ) : (
                      phone
                    )}
                  </div>
                );
              })
            : "No phone on file"}
        </dd>
        <dt>Address</dt>
        <dd>{profile.address || "No address on file"}</dd>
      </dl>
    </section>
  );
}

function ProfileView({
  profile,
  client,
  onSaved,
  mode,
}: {
  profile: Profile;
  client: LeadClient;
  onSaved: (saved: boolean) => Promise<Profile | undefined>;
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
          {profile.party_id && profile.stage && <span className="v2-tag">{stageLabels[profile.stage]}</span>}
          <EnrollmentBadge enrollment={profile.enrolled_by} />
          {profile.do_not_contact && (
            <span className="v2-tag" data-status="danger">
              Do not contact
            </span>
          )}
        </div>
        <h2>{profile.name}</h2>
        {profile.practice_name && profile.practice_name !== profile.name && <p>{profile.practice_name}</p>}
        <LeadActions
          client={client}
          record={profile}
          surface="profile"
          onSaved={() => void onSaved(true)}
          mode={mode}
        />
        {profile.party_id && (
          <WorkedLeadActions
            key={profile.party_id}
            client={client}
            profile={profile}
            partyId={profile.party_id}
            reload={onSaved}
          />
        )}
      </header>
      <div className="lead-management-grid">
        {profile.party_id && (
          <>
            <link rel="stylesheet" href="/css/relationships-record.css" precedence="default" />
            <RelationshipsRecord
              className="lead-management-card"
              subject={{ kind: "party", id: profile.party_id, context: "lead" }}
            />
          </>
        )}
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
                  <time dateTime={profile.estimated_lease_on}>
                    {leaseMonth.format(new Date(profile.estimated_lease_on))}
                  </time>
                  {profile.lease_estimate_source && <p>{profile.lease_estimate_source}</p>}
                </>
              ) : (
                "Unknown"
              )}
            </dd>
          </dl>
        </section>
        <ProfileContact profile={profile} />
        <SourcingProvenance profile={profile} />
        <section className="lead-management-card">
          <h3>Nearby Territory Radar signals</h3>
          {profile.territory_radar.length ? (
            <ul className="lead-management-list">
              {profile.territory_radar.map((signal) => (
                <li key={signal.id}>
                  <a href={signal.source_url}>{signal.title}</a>
                  <small>
                    {RADAR_CORRIDORS.find(({ corridor }) => corridor === signal.corridor)?.label ?? signal.corridor} ·{" "}
                    {leadDay(signal.detected_at)}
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
  const { state, refresh, reload } = useLeadRead(read);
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
      onSaved={(saved) => {
        const pending = reload();
        if (saved) onSaved?.();
        return pending;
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
