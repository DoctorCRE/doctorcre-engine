import { type FormEvent, type MouseEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ACTION_CHANNELS,
  EMAIL_CHECK_STATUSES,
  LEAD_PLAY_CATEGORIES,
  LEAD_VERTICALS,
  LEASE_BUCKETS,
  LEASE_RENEWAL_WINDOW,
  type LeadHubCategories,
  type LeadPlayCategory,
  type LeadVertical,
} from "../../../../shared/lead-management-wire.ts";
import {
  type Candidate,
  channelLabels,
  emailLabels,
  type LeadClient,
  playLabels,
  useLeadRead,
  verticalLabels,
} from "./client.ts";
import { EmailBadge, EnrollmentBadge, LeadActions, LeadProfileScreen, ProfileLink } from "./profile-view.tsx";
import { officeVisitsHref } from "./walkin-view.tsx";

type Counts = Pick<LeadHubCategories["categories"][number], "total" | "email_ready" | "walk_in" | "in_sequence">;
const emptyCounts: Counts = { total: 0, email_ready: 0, walk_in: 0, in_sequence: 0 };
type Scope =
  | { kind: "plays" }
  | { kind: "verticals" }
  | { kind: "list"; play?: LeadPlayCategory; vertical?: LeadVertical };

function Tile({
  label,
  counts = emptyCounts,
  walkIn,
  open,
}: {
  label: string;
  counts?: Counts | undefined;
  walkIn?: boolean;
  open: () => void;
}) {
  return (
    <button type="button" className="v2-card lead-management-tile" onClick={open}>
      <span className="lead-management-tile-title">
        <strong>{label}</strong>
        {walkIn && (
          <span className="v2-tag" data-status="warn">
            Walk-In
          </span>
        )}
      </span>
      <span className="lead-management-tile-total">{counts.total.toLocaleString()}</span>
      <span className="lead-management-muted">
        {counts.email_ready.toLocaleString()} email-ready · {counts.walk_in.toLocaleString()} walk-in ·{" "}
        {counts.in_sequence.toLocaleString()} in sequence
      </span>
    </button>
  );
}

function groupCandidates(candidates: Candidate[]) {
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const market = [candidate.county, candidate.state].filter(Boolean).join(", ") || "Market unknown";
    const rows = groups.get(market) ?? [];
    rows.push(candidate);
    groups.set(market, rows);
  }
  return groups;
}

type ListScope = Extract<Scope, { kind: "list" }>;
type Filters = Omit<Parameters<LeadClient["candidates"]>[0], "play" | "cursor">;

const leaseLabels = {
  [LEASE_RENEWAL_WINDOW]: "Under 24 months",
  "0_12m": "Under 12 months",
  "12_24m": "12 to 24 months",
  "24_36m": "24 to 36 months",
  past_due: "Past due",
} as const;
const leaseWindows = [LEASE_RENEWAL_WINDOW, ...LEASE_BUCKETS] as const;
const leaseMonth = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

function appliedFilters(form: FormData): Filters {
  const text = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  return {
    q: text("q"),
    county: text("county"),
    vertical: LEAD_VERTICALS.find((value) => value === form.get("vertical")),
    email_status: EMAIL_CHECK_STATUSES.find((value) => value === form.get("email_status")),
    action_channel: ACTION_CHANNELS.find((value) => value === form.get("action_channel")),
    lease_window: leaseWindows.find((value) => value === form.get("lease_window")),
  };
}

function FilterSelect({
  name,
  label,
  any,
  options,
  initial,
}: {
  name: keyof Filters;
  label: string;
  any: string;
  options: Record<string, string>;
  initial?: string | undefined;
}) {
  return (
    <label>
      {label}
      <select className="v2-field" name={name} defaultValue={initial ?? ""}>
        <option value="">{any}</option>
        {Object.entries(options).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

type OpenProfile = (id: string, event: MouseEvent<HTMLAnchorElement>) => void;

function ResultsProfile({
  id,
  returnPath,
  client,
  mode,
  onSaved,
}: {
  id: string;
  returnPath: string;
  client: LeadClient;
  mode: string;
  onSaved: () => void;
}) {
  const back = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => back.current?.focus(), []);
  return (
    <>
      <a
        ref={back}
        className="v2-btn v2-btn--quiet"
        href={returnPath}
        onClick={(event) => {
          if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          window.history.back();
        }}
      >
        Back to results
      </a>
      <LeadProfileScreen client={client} id={id} mode={mode} onSaved={onSaved} />
    </>
  );
}

function CandidateListHeading({
  play,
  mode,
  back,
}: {
  play: LeadPlayCategory | undefined;
  mode: string;
  back: () => void;
}) {
  const heading = play === "lease_renewal" ? "Lease Renewals" : play ? playLabels[play] : "All Prospects";
  return (
    <div className="lead-management-actions">
      <button type="button" className="v2-btn v2-btn--quiet" onClick={back}>
        {play === "associate" ? "Associate Doctors" : "Categories"}
      </button>
      <h2>{heading}</h2>
      {play === "lease_renewal" && (
        <a className="v2-btn v2-btn--secondary office-visits-link" href={officeVisitsHref(mode)}>
          Plan office visits
        </a>
      )}
    </div>
  );
}

function CandidateList({
  client,
  scope,
  onSaved,
  mode,
  onBack,
  openProfile,
  profile,
  returnPath,
}: {
  client: LeadClient;
  scope: ListScope;
  onSaved: () => void;
  mode: string;
  onBack: () => void;
  openProfile: OpenProfile;
  profile: string | null;
  returnPath: string;
}) {
  const { play } = scope;
  const initial: Filters = {
    vertical: scope.vertical,
    lease_window: play === "lease_renewal" ? LEASE_RENEWAL_WINDOW : undefined,
  };
  const [{ filters, cursors }, setList] = useState<{ filters: Filters; cursors: string[] }>({
    filters: initial,
    cursors: [],
  });
  const cursor = cursors.at(-1);
  const read = useCallback(
    (signal: AbortSignal) => client.candidates({ play, ...filters, cursor }, signal),
    [client, play, filters, cursor],
  );
  const { state, refresh } = useLeadRead(read);

  function saved() {
    refresh();
    onSaved();
  }

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setList({ filters: appliedFilters(new FormData(event.currentTarget)), cursors: [] });
  }

  const active = [
    filters.q && `Search “${filters.q}”`,
    filters.county,
    filters.vertical && verticalLabels[filters.vertical],
    filters.email_status && emailLabels[filters.email_status],
    filters.action_channel && channelLabels[filters.action_channel],
    play === "lease_renewal" && (filters.lease_window ? leaseLabels[filters.lease_window] : "All lease dates"),
  ].filter(Boolean);
  const results = (
    <>
      <CandidateListHeading play={play} mode={mode} back={onBack} />
      <form
        className="lead-management-filters"
        method="post"
        onSubmit={find}
        onReset={() => setList({ filters: initial, cursors: [] })}
      >
        <label>
          Search prospects
          <input className="v2-field" name="q" type="search" autoComplete="off" maxLength={200} />
        </label>
        <label>
          County
          <input className="v2-field" name="county" type="text" autoComplete="off" />
        </label>
        <FilterSelect
          name="vertical"
          label="Specialty"
          any="All specialties"
          options={verticalLabels}
          initial={initial.vertical}
        />
        <FilterSelect name="email_status" label="Email check" any="All email checks" options={emailLabels} />
        <FilterSelect name="action_channel" label="Action channel" any="All action channels" options={channelLabels} />
        {play === "lease_renewal" && (
          <FilterSelect
            name="lease_window"
            label="Lease timing"
            any="All dates"
            options={leaseLabels}
            initial={initial.lease_window}
          />
        )}
        <div className="lead-management-actions">
          <button className="v2-btn v2-btn--secondary" type="submit">
            Filter
          </button>
          <button className="v2-btn v2-btn--quiet" type="reset">
            Clear filters
          </button>
        </div>
      </form>
      {active.length > 0 && (
        <p className="lead-management-muted" aria-live="polite">
          Showing {active.join(" · ")}
        </p>
      )}
      {state.kind === "loading" && <p role="status">Loading prospects…</p>}
      {state.kind === "error" && (
        <p role="alert">
          {state.message}{" "}
          <button type="button" className="v2-btn v2-btn--secondary" onClick={refresh}>
            Retry
          </button>
        </p>
      )}
      {state.kind === "ready" && (
        <>
          {state.data.candidates.length ? (
            <section className="lead-management-table" aria-label="Prospects by market">
              <table>
                <thead>
                  <tr>
                    {["Prospect", "County", "Vertical", "Email status", "Action channel", "Actions"].map((label) => (
                      <th scope="col" key={label}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                {Array.from(groupCandidates(state.data.candidates), ([market, rows]) => (
                  <tbody key={market}>
                    <tr className="lead-management-group">
                      <th scope="rowgroup" colSpan={6}>
                        {market} <span className="v2-count">{rows.length}</span>
                      </th>
                    </tr>
                    {rows.map((candidate) => (
                      <tr key={candidate.id}>
                        <th scope="row">
                          <ProfileLink
                            id={candidate.id}
                            mode={mode}
                            onClick={(event) => openProfile(candidate.id, event)}
                          >
                            {candidate.name}
                          </ProfileLink>
                          {candidate.practice_name && candidate.practice_name !== candidate.name && (
                            <small>{candidate.practice_name}</small>
                          )}
                          {candidate.estimated_lease_on ? (
                            <small>
                              Lease estimate{" "}
                              <time dateTime={candidate.estimated_lease_on}>
                                {leaseMonth.format(new Date(candidate.estimated_lease_on))}
                              </time>
                            </small>
                          ) : (
                            candidate.play_category === "lease_renewal" && <small>Lease timing unknown</small>
                          )}
                          <EnrollmentBadge enrollment={candidate.enrolled_by} />
                        </th>
                        <td className="lead-group-context">{candidate.county ?? "Unknown"}</td>
                        <td className={filters.vertical === candidate.vertical ? "lead-group-context" : undefined}>
                          <small className="lead-management-compact-label" aria-hidden="true">
                            Vertical
                          </small>
                          {verticalLabels[candidate.vertical]}
                        </td>
                        <td>
                          <small className="lead-management-compact-label" aria-hidden="true">
                            Email status
                          </small>
                          <EmailBadge status={candidate.email_status} />
                        </td>
                        <td>
                          <small className="lead-management-compact-label" aria-hidden="true">
                            Action channel
                          </small>
                          {channelLabels[candidate.action_channel]}
                        </td>
                        <td>
                          <div className="lead-management-row-actions">
                            {candidate.do_not_contact !== false && (
                              <span>{candidate.do_not_contact ? "Do not contact" : "Contact restriction unknown"}</span>
                            )}
                            <LeadActions
                              client={client}
                              surface="categories"
                              mode={mode}
                              record={{
                                id: candidate.id,
                                candidate_id: candidate.id,
                                party_id: null,
                                play_category: candidate.play_category,
                                action_channel: candidate.action_channel,
                                do_not_contact: candidate.do_not_contact !== false,
                              }}
                              onSaved={saved}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </section>
          ) : (
            <p>No prospects match this view.</p>
          )}
          <nav className="lead-management-actions" aria-label="Prospect pages">
            <span>Page {cursors.length + 1}</span>
            {cursors.length > 0 && (
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                onClick={() => setList({ filters, cursors: cursors.slice(0, -1) })}
              >
                Previous page
              </button>
            )}
            {state.data.next_cursor && (
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                onClick={() => {
                  const next = state.data.next_cursor;
                  if (next) setList({ filters, cursors: [...cursors, next] });
                }}
              >
                Next page
              </button>
            )}
          </nav>
        </>
      )}
    </>
  );
  return (
    <>
      <div className="lead-management-prospects" hidden={profile !== null}>
        {results}
      </div>
      {profile && <ResultsProfile id={profile} client={client} mode={mode} returnPath={returnPath} onSaved={saved} />}
    </>
  );
}

export function TilesView({ client, mode }: { client: LeadClient; mode: string }) {
  const [scope, setScope] = useState<Scope>({ kind: "plays" });
  const { state, refresh } = useLeadRead(client.categories);
  const [profile, setProfile] = useState<string | null>(null);
  const [returnPath] = useState(() => window.location.pathname + window.location.search);
  const opener = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    function sync(event: PopStateEvent) {
      const state = event.state;
      setProfile(typeof state?.prospectProfile === "string" ? state.prospectProfile : null);
    }
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  useLayoutEffect(() => {
    if (!profile) opener.current?.focus();
  }, [profile]);

  const openProfile: OpenProfile = (id, event) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    opener.current = event.currentTarget;
    window.history.pushState({ prospectProfile: id }, "", event.currentTarget.href);
    setProfile(id);
  };

  if (scope.kind === "list")
    return (
      <CandidateList
        client={client}
        scope={scope}
        onSaved={refresh}
        mode={mode}
        onBack={() => setScope({ kind: scope.play === "associate" ? "verticals" : "plays" })}
        openProfile={openProfile}
        profile={profile}
        returnPath={returnPath}
      />
    );
  if (profile)
    return <ResultsProfile id={profile} client={client} mode={mode} returnPath={returnPath} onSaved={refresh} />;
  if (state.kind === "loading") return <p role="status">Loading categories…</p>;
  if (state.kind === "error")
    return (
      <p role="alert">
        {state.message}{" "}
        <button type="button" className="v2-btn v2-btn--secondary" onClick={refresh}>
          Retry
        </button>
      </p>
    );
  const { categories, associate_verticals: verticals, lease_renewal_24m } = state.data;
  if (scope.kind === "verticals")
    return (
      <>
        <div className="lead-management-actions">
          <button type="button" className="v2-btn v2-btn--quiet" onClick={() => setScope({ kind: "plays" })}>
            Categories
          </button>
          <h2>Associate Doctors</h2>
        </div>
        <div className="lead-management-grid">
          {LEAD_VERTICALS.map((vertical) => (
            <Tile
              key={vertical}
              label={verticalLabels[vertical]}
              counts={verticals.find((row) => row.vertical === vertical)}
              open={() => setScope({ kind: "list", play: "associate", vertical })}
            />
          ))}
        </div>
      </>
    );
  const totals = categories.reduce<Counts>(
    (sum, row) => ({
      total: sum.total + row.total,
      email_ready: sum.email_ready + row.email_ready,
      walk_in: sum.walk_in + row.walk_in,
      in_sequence: sum.in_sequence + row.in_sequence,
    }),
    emptyCounts,
  );
  return (
    <div className="lead-management-grid">
      <Tile label="All Prospects" counts={totals} open={() => setScope({ kind: "list" })} />
      {LEAD_PLAY_CATEGORIES.map((play) => (
        <Tile
          key={play}
          label={playLabels[play]}
          walkIn={play === "lease_renewal"}
          counts={play === "lease_renewal" ? lease_renewal_24m : categories.find((row) => row.play_category === play)}
          open={() => setScope(play === "associate" ? { kind: "verticals" } : { kind: "list", play })}
        />
      ))}
    </div>
  );
}
