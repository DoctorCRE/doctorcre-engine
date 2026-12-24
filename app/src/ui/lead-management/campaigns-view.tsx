import { type FormEvent, useState } from "react";
import {
  type EmailCheckStatus,
  LEAD_PLAY_CATEGORIES,
  LEAD_VERTICALS,
  type LeadCampaignRostersV2,
  type LeadCampaigns,
  type LeadPlayCategory,
  type LeadVertical,
  OUTREACH_HARD_CAP,
  SEQUENCE_AUDIENCES,
} from "../../../../shared/lead-management-wire.ts";
import {
  type EnrollmentPreview,
  type EnrollmentSelection,
  type LeadClient,
  leadPlayCategorySchema,
  leadTime,
  playLabels,
  useLeadMutation,
  useLeadRead,
  verifierLabel,
  verticalLabels,
} from "./client.ts";
import { ProfileLink } from "./profile-view.tsx";
import { ScorecardView } from "./scorecard-view.tsx";

type Sequence = LeadCampaigns["sequences"][number];
type Control = NonNullable<LeadCampaigns["control"]>;

function OutreachControl({
  client,
  control,
  refresh,
}: {
  client: LeadClient;
  control: Control | null;
  refresh: () => void;
}) {
  const [cap, setCap] = useState(String(control?.daily_cap ?? 0));
  const [message, setMessage] = useState("");
  const { busy, error, run } = useLeadMutation();
  const capValue = Number(cap);
  const valid = cap.trim() !== "" && Number.isInteger(capValue) && capValue >= 0 && capValue <= OUTREACH_HARD_CAP;
  const paused = control?.paused ?? true;
  function save(update: Parameters<LeadClient["control"]>[0], status: string) {
    setMessage("");
    void run(
      () => client.control(update),
      () => {
        setMessage(status);
        refresh();
      },
    );
  }
  return (
    <section className="lead-management-card lead-management-form">
      <div className="lead-management-section-head">
        <h3>Outbound controls</h3>
        <strong className="v2-tag" data-status={paused || !control?.daily_cap ? "warn" : "ok"}>
          {paused ? "Paused" : control?.daily_cap ? "Sending enabled" : "Dispatch stopped"}
        </strong>
      </div>
      {control?.pause_reason === "bounce_circuit_breaker" && <p>Outbound paused after two bounces in 24 hours.</p>}
      <div className="lead-management-actions">
        <button
          className="v2-btn v2-btn--primary lead-management-pause"
          disabled={busy || (paused && !!control)}
          type="button"
          onClick={() => save({ paused: true }, "Outbound paused.")}
        >
          Pause All Outbound
        </button>
        {paused && control && (
          <button
            className="v2-btn v2-btn--secondary"
            disabled={busy || control.daily_cap === 0}
            type="button"
            onClick={() => save({ paused: false }, "Outbound resumed.")}
          >
            Resume outbound
          </button>
        )}
      </div>
      <form
        className="lead-management-actions"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) save({ daily_cap: capValue }, "Daily cap saved.");
        }}
      >
        <label htmlFor="lead-daily-cap">Daily cap</label>
        <input
          id="lead-daily-cap"
          className="v2-field"
          type="number"
          min="0"
          max={OUTREACH_HARD_CAP}
          required
          value={cap}
          onChange={(event) => setCap(event.currentTarget.value)}
        />
        <input
          type="range"
          aria-label="Adjust daily cap"
          min="0"
          max={OUTREACH_HARD_CAP}
          value={valid ? capValue : 0}
          onChange={(event) => setCap(event.currentTarget.value)}
        />
        <button
          className="v2-btn v2-btn--secondary"
          type="submit"
          disabled={busy || !valid || control?.daily_cap === capValue}
        >
          Save cap
        </button>
      </form>
      {error && (
        <p className="v2-field-error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

function SequenceEditor({
  client,
  sequences,
  refresh,
}: {
  client: LeadClient;
  sequences: Sequence[];
  refresh: () => void;
}) {
  const { busy, error, run } = useLeadMutation();
  const [message, setMessage] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const sequence = sequences.find((item) => item.id === selectedId) ?? sequences[0];
  if (!sequence) return <p>No sequences are available.</p>;
  const steps = [...sequence.steps].sort((a, b) => a.step_order - b.step_order);
  function save(event: FormEvent<HTMLFormElement>, selected: Sequence) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (key: string, stepId: string) => String(form.get(`${key}-${stepId}`) ?? "").trim();
    const changes = selected.steps.map(({ id }) => ({
      id,
      delay_days: Number(value("delay", id)),
      subject_template: value("subject", id),
      body_template: value("body", id),
      offer_label: value("offer", id),
    }));
    if (changes.some((step) => !step.subject_template || !step.body_template || !step.offer_label)) {
      setMessage("Enter a subject, message and offer for each touch.");
      return;
    }
    setMessage("");
    void run(
      () => client.saveSequence({ sequence_id: selected.id, steps: changes }),
      () => {
        setMessage("Sequence saved.");
        refresh();
      },
    );
  }
  return (
    <section className="lead-management-card lead-management-form">
      <h3>Sequences &amp; templates</h3>
      <label>
        Sequence
        <select
          className="v2-field"
          disabled={busy}
          value={sequence.id}
          onChange={(event) => {
            setSelectedId(event.currentTarget.value);
            setMessage("");
          }}
        >
          {sequences.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <p className="lead-management-muted">
        {playLabels[sequence.play_category]}
        {sequence.vertical && ` · ${verticalLabels[sequence.vertical]}`}
      </p>
      {sequence.description && <p>{sequence.description}</p>}
      {steps.length > 0 && (
        <form
          key={`${sequence.id}:${sequence.updated_at}`}
          className="lead-management-form"
          onSubmit={(event) => save(event, sequence)}
        >
          <p className="lead-management-muted">
            Personalization fields{" "}
            <code>
              {
                "{{first_name}}, {{last_name}}, {{practice_name}}, {{city}}, {{partner_name}}, {{practice_signal}}, {{lease_timing}}, {{corridor_signal}}"
              }
            </code>
          </p>
          {steps.map((step) => (
            <fieldset className="lead-management-form" key={step.id} disabled={busy}>
              <legend>Touch {step.step_order}</legend>
              <div className="lead-management-actions">
                <label>
                  Delay in days
                  <input
                    className="v2-field"
                    type="number"
                    name={`delay-${step.id}`}
                    min="0"
                    max="365"
                    defaultValue={step.delay_days}
                    required
                  />
                </label>
                <label>
                  Offer
                  <input className="v2-field" name={`offer-${step.id}`} defaultValue={step.offer_label} required />
                </label>
              </div>
              <label>
                Subject
                <input className="v2-field" name={`subject-${step.id}`} defaultValue={step.subject_template} required />
              </label>
              <label>
                Message
                <textarea
                  className="v2-field"
                  name={`body-${step.id}`}
                  rows={5}
                  defaultValue={step.body_template}
                  required
                />
              </label>
            </fieldset>
          ))}
          <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy}>
            Save sequence
          </button>
        </form>
      )}
      {error && (
        <p className="v2-field-error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

type Recipient = { kind: "candidate" | "party"; id: string };

function defaultSpecialties(sequence: Sequence): LeadVertical[] {
  if (sequence.vertical) return [sequence.vertical];
  return [...(SEQUENCE_AUDIENCES[sequence.slug] ?? [])];
}

type BatchPreview = {
  batch: EnrollmentPreview;
  sequenceName: string;
  audience: EnrollmentSelection;
  allowMxOnly: boolean;
};

function PreviewAudience({ preview, mode }: { preview: BatchPreview; mode: string }) {
  const { audience, batch } = preview;
  const ids = "candidate_ids" in audience ? audience.candidate_ids : "party_ids" in audience ? audience.party_ids : [];
  const recipientCount = new Set(batch.previews.map(({ recipient_email }) => recipient_email)).size;
  const messageCount = batch.previews.length;
  return (
    <>
      <p>
        <strong>{preview.sequenceName}</strong>
        {batch.sender && ` · From ${batch.sender}`}
        {"play" in audience ? (
          <>
            {" · "}
            {playLabels[audience.play]}
            {" · "}
            {audience.verticals.length
              ? audience.verticals.map((vertical) => verticalLabels[vertical]).join(", ")
              : "All specialties"}
            {" · "}
            {audience.counties.length ? audience.counties.join(", ") : "All counties"}
          </>
        ) : (
          ids.map((id) => (
            <span key={id}>
              {" · "}
              <ProfileLink id={id} mode={mode}>
                Selected lead
              </ProfileLink>
            </span>
          ))
        )}
        {" · "}
        {preview.allowMxOnly ? "Includes local mail-server checked addresses" : "Verified email only"}
      </p>
      <p>
        {recipientCount} {recipientCount === 1 ? "recipient" : "recipients"} · {messageCount} personalized{" "}
        {messageCount === 1 ? "message" : "messages"} · {batch.excluded.length} excluded
      </p>
    </>
  );
}

const previewEmailLabels: Record<EmailCheckStatus, string> = {
  verified: "Verified (paid)",
  mx_ok: "Mail server OK",
  unverified: "Unverified",
  invalid: "Unverified",
  role_address: "Unverified",
};
const exclusionLabels = new Map([
  ["already_enrolled", "Already enrolled"],
  ["candidate_already_reviewed", "Already reviewed"],
  ["do_not_contact", "Do not contact"],
  ["duplicate_email", "Same email as another recipient"],
  ["email_missing", "No email address"],
  ["invalid", "Invalid email address"],
  ["mx_ok", "Mail server OK"],
  ["role_address", "Shared mailbox"],
  ["unverified", "Unverified"],
]);

function exclusionLabel({ reason, first_name }: EnrollmentPreview["excluded"][number]) {
  if (reason === "held_by_partner") return first_name ? `Held by ${first_name}` : "Held by another partner";
  return exclusionLabels.get(reason) ?? "Unavailable for enrollment";
}

function BatchWizard({
  client,
  sequences,
  control,
  recipient,
  mode,
  refresh,
}: {
  client: LeadClient;
  sequences: Sequence[];
  control: Control | null;
  recipient: Recipient | null;
  mode: string;
  refresh: () => void;
}) {
  const active = sequences.filter((sequence) => sequence.active);
  const [selectedId, setSelectedId] = useState("");
  const sequence = active.find((item) => item.id === selectedId) ?? active[0];
  const [play, setPlay] = useState<LeadPlayCategory | null>(null);
  const [specialties, setSpecialties] = useState<LeadVertical[] | null>(null);
  const [counties, setCounties] = useState("");
  const [allowMxOverride, setAllowMxOverride] = useState<boolean | null>(null);
  const [preview, setPreview] = useState<BatchPreview>();
  const [approval, setApproval] = useState("");
  const { busy, error, run } = useLeadMutation();
  if (!sequence) return <p>No active sequences can enroll prospects.</p>;
  const currentPlay = play ?? sequence.play_category;
  const currentSpecialties = specialties ?? defaultSpecialties(sequence);
  const allowMxOnly = allowMxOverride ?? control?.allow_mx_only ?? true;

  function enroll(event: FormEvent<HTMLFormElement>, selected: Sequence) {
    event.preventDefault();
    const countyText = String(new FormData(event.currentTarget).get("counties") ?? "");
    setCounties(countyText);
    const audience: EnrollmentSelection = recipient
      ? recipient.kind === "candidate"
        ? { candidate_ids: [recipient.id] }
        : { party_ids: [recipient.id] }
      : {
          play: currentPlay,
          verticals: currentSpecialties,
          counties: countyText
            .split(",")
            .map((county) => county.trim())
            .filter(Boolean),
        };
    void run(async () => {
      const batch = await client.enroll(selected.id, audience, allowMxOnly);
      if ("play" in audience) {
        setPlay(audience.play);
        setSpecialties(audience.verticals);
      }
      setPreview({ batch, audience, sequenceName: selected.name, allowMxOnly });
    }, refresh);
  }

  return (
    <section className="lead-management-card lead-management-form">
      <h3>Batch enrollment</h3>
      {approval ? (
        <>
          <p role="status">{approval}</p>
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            onClick={() => {
              setApproval("");
              setPreview(undefined);
              setCounties("");
              setSpecialties(null);
              setAllowMxOverride(null);
            }}
          >
            Start another batch
          </button>
        </>
      ) : preview ? (
        <>
          <PreviewAudience preview={preview} mode={mode} />
          {preview.batch.excluded.length > 0 && (
            <details>
              <summary>Excluded recipients</summary>
              <ul>
                {preview.batch.excluded.map((row) => (
                  <li key={row.candidate_id}>
                    <ProfileLink id={row.candidate_id} mode={mode}>
                      Open prospect
                    </ProfileLink>{" "}
                    · {exclusionLabel(row)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="lead-management-preview">
            {preview.batch.previews.map((message) => (
              <details key={`${message.recipient_email}:${message.step_order}`}>
                <summary>
                  Touch {message.step_order} · {message.recipient_email} · {message.subject}
                  {" · "}
                  <span className="v2-tag">{previewEmailLabels[message.email_status]}</span>
                </summary>
                {message.step_order > 1 && (
                  <p>
                    {message.delay_days} {message.delay_days === 1 ? "day" : "days"} after Touch 1
                  </p>
                )}
                <p className="lead-management-script">{message.body}</p>
              </details>
            ))}
          </div>
          <div className="lead-management-actions">
            <button
              className="v2-btn v2-btn--primary"
              type="button"
              disabled={busy || !preview.batch.previews.length}
              onClick={() => {
                void run(async () => {
                  const result = await client.approve(preview.batch, preview.allowMxOnly);
                  setApproval(
                    "replayed" in result
                      ? "This batch was already processed."
                      : `${result.approved} enrolled · ${result.sends_queued} sends scheduled`,
                  );
                }, refresh);
              }}
            >
              Approve Batch
            </button>
            <button
              className="v2-btn v2-btn--quiet"
              type="button"
              disabled={busy}
              onClick={() => setPreview(undefined)}
            >
              Back to selection
            </button>
          </div>
        </>
      ) : (
        <form className="lead-management-form" onSubmit={(event) => enroll(event, sequence)}>
          {recipient && (
            <p>
              <ProfileLink id={recipient.id} mode={mode}>
                Selected lead
              </ProfileLink>
            </p>
          )}
          <label>
            Sequence
            <select
              className="v2-field"
              value={sequence.id}
              disabled={busy}
              onChange={(event) => {
                setSelectedId(event.currentTarget.value);
                setPlay(null);
                setSpecialties(null);
              }}
            >
              {active.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          {!recipient && (
            <>
              <label>
                Play
                <select
                  className="v2-field"
                  value={currentPlay}
                  disabled={busy}
                  onChange={(event) => {
                    const result = leadPlayCategorySchema.safeParse(event.currentTarget.value);
                    if (result.success) setPlay(result.data);
                  }}
                >
                  {LEAD_PLAY_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {playLabels[category]}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="lead-management-actions" disabled={busy}>
                <legend>Specialties (all if none selected)</legend>
                {LEAD_VERTICALS.map((vertical) => (
                  <label className="lead-management-check" key={vertical}>
                    <input
                      type="checkbox"
                      name="verticals"
                      value={vertical}
                      checked={currentSpecialties.includes(vertical)}
                      onChange={(event) =>
                        setSpecialties(
                          event.currentTarget.checked
                            ? LEAD_VERTICALS.filter((item) => item === vertical || currentSpecialties.includes(item))
                            : currentSpecialties.filter((item) => item !== vertical),
                        )
                      }
                    />{" "}
                    {verticalLabels[vertical]}
                  </label>
                ))}
              </fieldset>
              <label>
                Counties
                <input
                  className="v2-field"
                  name="counties"
                  disabled={busy}
                  defaultValue={counties}
                  placeholder="Separate counties with commas"
                />
              </label>
            </>
          )}
          <label className="lead-management-check">
            <input
              type="checkbox"
              name="allow_mx_only"
              checked={allowMxOnly}
              disabled={busy}
              onChange={(event) => setAllowMxOverride(event.currentTarget.checked)}
            />{" "}
            Include local mail-server checked addresses
          </label>
          <button className="v2-btn v2-btn--primary" type="submit" disabled={busy}>
            {busy ? "Preparing preview…" : "Preview batch"}
          </button>
        </form>
      )}
      {error && (
        <p className="v2-field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

type Queue = Awaited<ReturnType<LeadClient["outreachQueue"]>>;

function SendQueue({ queue, counts, pending }: Queue) {
  return (
    <section className="lead-management-card lead-management-form">
      <h3>Today’s staggered queue</h3>
      <dl className="lead-management-metrics">
        <div>
          <dt>Sent</dt>
          <dd>{counts.sent}</dd>
        </div>
        <div>
          <dt>Replied</dt>
          <dd>{counts.replied}</dd>
        </div>
        <div>
          <dt>Bounced</dt>
          <dd>{counts.bounced}</dd>
        </div>
        <div>
          <dt>Auto-stopped</dt>
          <dd>{counts.auto_stopped}</dd>
        </div>
      </dl>
      {queue.length ? (
        <ul className="lead-management-list">
          {[...queue]
            .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for))
            .map((send) => (
              <li key={send.id}>
                <strong>{send.subject}</strong>
                <p>
                  {send.recipient_email} · Touch {send.step_order}
                </p>
                <small>
                  {leadTime(send.scheduled_for)} CT · {send.status}
                </small>
                {send.hold_reason && <p className="lead-management-muted">{send.hold_reason}</p>}
              </li>
            ))}
        </ul>
      ) : (
        <EmptyQueue pending={pending} />
      )}
    </section>
  );
}

function EmptyQueue({ pending }: Pick<Queue, "pending">) {
  const sendCount = (count: number) => `${count} send${count === 1 ? "" : "s"}`;
  return (
    <div>
      <p>No sends scheduled today.</p>
      {pending && !pending.active_enrollments && <p>No active enrollments.</p>}
      {pending?.next && (
        <p>
          {sendCount(pending.next.count)} scheduled next on {onDay(`${pending.next.on}T12:00:00Z`)}.
        </p>
      )}
      {pending?.held.map(({ count, reason }) => (
        <p key={reason}>
          {sendCount(count)} · {reason}
        </p>
      ))}
      {pending && pending.past_due > 0 && <p>{sendCount(pending.past_due)} past the scheduled date.</p>}
      {pending && pending.active_enrollments > 0 && !pending.next && !pending.held.length && !pending.past_due && (
        <p>Active enrollments have no pending sends.</p>
      )}
    </div>
  );
}

type Roster = LeadCampaignRostersV2["sequences"][number];
type RosterPerson = Roster["people"][number];

const centralDay = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });
const onDay = (at: string) => centralDay.format(new Date(at));

function rosterStage({ status, last_sent, next_send, stopped_at }: RosterPerson) {
  const ended = (label: string) => (stopped_at ? `${label} · ${onDay(stopped_at)}` : label);
  switch (status) {
    case "replied":
      return ended("Replied");
    case "stopped":
      return ended("Stopped");
    case "paused":
      return "Paused for a possible reply";
    case "completed":
      return last_sent ? `Completed · Touch ${last_sent.step_order} sent ${onDay(last_sent.at)}` : "Completed";
    case "active":
      return (
        [
          last_sent && `Touch ${last_sent.step_order} sent · ${onDay(last_sent.at)}`,
          next_send &&
            `Touch ${next_send.step_order} ${next_send.hold_reason ? "held" : "scheduled"} · ${onDay(next_send.at)}`,
        ]
          .filter(Boolean)
          .join(" · ") || "Active"
      );
  }
}

function CampaignRoster({ client, roster, mode }: { client: LeadClient; roster: Roster; mode: string }) {
  const { counts, enrolled } = roster;
  // Later pages belong to the roster read they extend; a refreshed roster starts over.
  const [later, setLater] = useState<{ from: Roster; people: RosterPerson[] }>();
  const { busy, error, run } = useLeadMutation();
  const shown = later?.from === roster ? later.people : [];
  const people = [...roster.people, ...shown];
  const remaining = enrolled - people.length;
  const showMore = () =>
    void run(async () => {
      const page = await client.rosterPage(roster.sequence_id, people.length);
      setLater({ from: roster, people: [...shown, ...(page.sequences[0]?.people ?? [])] });
    });
  const metrics: [string, number][] = [
    ["Active", counts.active],
    ...counts.touches.map(({ step_order, count }): [string, number] => [`Touch ${step_order}`, count]),
    ["Replied", counts.replied],
    ["Completed", counts.completed],
    ["Stopped", counts.stopped],
  ];
  return (
    <section className="lead-management-card lead-management-form" aria-label={roster.name}>
      <h4>{roster.name}</h4>
      <dl className="lead-management-metrics">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {people.length ? (
        <details>
          <summary>Enrolled people ({enrolled})</summary>
          <ul className="lead-management-list">
            {people.map((person) => (
              <li key={person.enrollment_id}>
                <ProfileLink id={person.profile_id} mode={mode}>
                  {person.name}
                </ProfileLink>
                <small>
                  {rosterStage(person)} · {person.partner}
                </small>
                {person.status === "active" && person.next_send?.hold_reason && (
                  <p className="lead-management-muted">{person.next_send.hold_reason}</p>
                )}
              </li>
            ))}
          </ul>
          {error && <p role="alert">{error}</p>}
          {remaining > 0 && (
            <button type="button" className="v2-btn v2-btn--quiet" disabled={busy} onClick={showMore}>
              Show {remaining} more
            </button>
          )}
        </details>
      ) : (
        <p className="lead-management-muted">No one enrolled yet.</p>
      )}
    </section>
  );
}

export function CampaignsView({
  client,
  recipient,
  mode,
}: {
  client: LeadClient;
  recipient: Recipient | null;
  mode: string;
}) {
  const control = useLeadRead(client.outreachControl);
  const sequences = useLeadRead(client.sequences);
  const queue = useLeadRead(client.outreachQueue);
  const sources = useLeadRead(client.sources);
  const scorecard = useLeadRead(client.scorecard);
  const rosters = useLeadRead(client.rosters);
  const refreshDispatch = () => {
    control.refresh();
    queue.refresh();
    rosters.refresh();
  };
  return (
    <>
      <div className="lead-management-section-head">
        <h2>Campaigns</h2>
        <div className="lead-management-actions">
          <a id="campaign-controls" className="v2-btn v2-btn--secondary" href="#campaign-scorecard">
            View scorecard
          </a>
          <button
            className="v2-btn v2-btn--quiet"
            type="button"
            onClick={() => {
              refreshDispatch();
              sequences.refresh();
              sources.refresh();
              scorecard.refresh();
              rosters.refresh();
            }}
          >
            Refresh campaigns
          </button>
        </div>
      </div>
      <div className="lead-management-card">
        {sources.state.kind === "ready" && <p>{verifierLabel(sources.state.data.verifier)}</p>}
        {sources.state.kind === "loading" && <p role="status">Loading email check provider…</p>}
        {sources.state.kind === "error" && <p role="alert">Email check provider unavailable.</p>}
      </div>
      <div className="lead-management-grid">
        {control.state.kind === "ready" && (
          <OutreachControl client={client} control={control.state.data.control} refresh={refreshDispatch} />
        )}
        {control.state.kind === "loading" && <p role="status">Loading outbound controls…</p>}
        {control.state.kind === "error" && (
          <p role="alert">Could not load outbound controls. {control.state.message}</p>
        )}
        {queue.state.kind === "ready" && <SendQueue {...queue.state.data} />}
        {queue.state.kind === "loading" && <p role="status">Loading send queue…</p>}
        {queue.state.kind === "error" && <p role="alert">Could not load today’s queue. {queue.state.message}</p>}
      </div>
      <section className="lead-management-stack" aria-labelledby="campaign-rosters">
        <h3 id="campaign-rosters">Who is in each campaign</h3>
        {rosters.state.kind === "loading" && <p role="status">Loading campaign rosters…</p>}
        {rosters.state.kind === "error" && <p role="alert">Could not load campaign rosters. {rosters.state.message}</p>}
        {rosters.state.kind === "ready" && (
          <div className="lead-management-grid">
            {rosters.state.data.sequences.map((roster) => (
              <CampaignRoster key={roster.sequence_id} client={client} roster={roster} mode={mode} />
            ))}
          </div>
        )}
      </section>
      {sequences.state.kind === "loading" && <p role="status">Loading sequences…</p>}
      {sequences.state.kind === "error" && <p role="alert">Could not load sequences. {sequences.state.message}</p>}
      {sequences.state.kind === "ready" && (
        <div className="lead-management-grid">
          {control.state.kind === "ready" && (
            <details className="lead-management-manual" open={recipient !== null || undefined}>
              <summary>Enroll a batch by hand</summary>
              <BatchWizard
                client={client}
                sequences={sequences.state.data.sequences}
                control={control.state.data.control}
                recipient={recipient}
                mode={mode}
                refresh={refreshDispatch}
              />
            </details>
          )}
          <SequenceEditor client={client} sequences={sequences.state.data.sequences} refresh={sequences.refresh} />
        </div>
      )}
      <section className="lead-management-stack">
        <div className="lead-management-section-head">
          <h3 id="campaign-scorecard" tabIndex={-1}>
            Scorecard
          </h3>
          <a className="v2-btn v2-btn--quiet" href="#campaign-controls">
            Back to campaign controls
          </a>
        </div>
        {scorecard.state.kind === "ready" && <ScorecardView scorecard={scorecard.state.data} />}
        {scorecard.state.kind === "loading" && <p role="status">Loading scorecard…</p>}
        {scorecard.state.kind === "error" && (
          <p role="alert">Could not load the scorecard. {scorecard.state.message}</p>
        )}
      </section>
    </>
  );
}
