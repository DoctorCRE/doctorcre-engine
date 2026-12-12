import { type FormEvent, useCallback, useState } from "react";
import {
  LEAD_PLAY_CATEGORIES,
  LEAD_VERTICALS,
  type LeadHubCategories,
  type LeadPlayCategory,
  type LeadVertical,
} from "../../../../shared/lead-management-wire.ts";
import { type Candidate, channelLabels, type LeadClient, playLabels, useLeadRead, verticalLabels } from "./client.ts";
import { EmailBadge, EnrollmentBadge, LeadActions, ProfileLink } from "./profile-view.tsx";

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

function CandidateList({
  client,
  scope,
  onSaved,
  mode,
}: {
  client: LeadClient;
  scope: Extract<Scope, { kind: "list" }>;
  onSaved: () => void;
  mode: string;
}) {
  const [search, setSearch] = useState("");
  const [channel, setChannel] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const { play, vertical } = scope;
  const read = useCallback(
    (signal: AbortSignal) => {
      const params = new URLSearchParams();
      if (play) params.set("play", play);
      if (play === "lease_renewal") params.set("lease_window", "24m");
      if (vertical) params.set("vertical", vertical);
      if (search) params.set("q", search);
      if (cursor) params.set("cursor", cursor);
      if (channel) params.set("action_channel", channel);
      return client.candidates(params, signal);
    },
    [client, play, vertical, search, cursor, channel],
  );
  const { state, refresh } = useLeadRead(read);

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSearch(String(form.get("query") ?? "").trim());
    setChannel(String(form.get("channel") ?? ""));
    setCursors([]);
  }

  return (
    <>
      <form className="lead-management-actions" onSubmit={find}>
        <input
          className="v2-field"
          name="query"
          type="search"
          aria-label="Search prospects"
          placeholder="Search prospects"
          maxLength={200}
        />
        <select className="v2-field" name="channel" aria-label="Action channel">
          <option value="">All action channels</option>
          {Object.entries(channelLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button className="v2-btn v2-btn--secondary" type="submit">
          Filter
        </button>
      </form>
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
                          <ProfileLink id={candidate.id} mode={mode}>
                            {candidate.name}
                          </ProfileLink>
                          {candidate.practice_name && candidate.practice_name !== candidate.name && (
                            <small>{candidate.practice_name}</small>
                          )}
                          <EnrollmentBadge enrollment={candidate.enrolled_by} />
                        </th>
                        <td>
                          <small className="lead-management-compact-label" aria-hidden="true">
                            County
                          </small>
                          {candidate.county ?? "Unknown"}
                        </td>
                        <td>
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
                            <ProfileLink id={candidate.id} mode={mode}>
                              Open profile
                            </ProfileLink>
                            <LeadActions
                              client={client}
                              surface="categories"
                              mode={mode}
                              record={{
                                id: candidate.id,
                                candidate_id: candidate.id,
                                party_id: null,
                                do_not_contact: false,
                              }}
                              onSaved={() => {
                                refresh();
                                onSaved();
                              }}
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
          <div className="lead-management-actions">
            {cursors.length > 0 && (
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                onClick={() => setCursors((previous) => previous.slice(0, -1))}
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
                  if (next) setCursors((previous) => [...previous, next]);
                }}
              >
                Next page
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

export function TilesView({ client, mode }: { client: LeadClient; mode: string }) {
  const [scope, setScope] = useState<Scope>({ kind: "plays" });
  const { state, refresh } = useLeadRead(client.categories);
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
  const { categories, associate_verticals: verticals } = state.data;
  if (scope.kind === "list")
    return (
      <>
        <div className="lead-management-actions">
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            onClick={() => setScope(scope.vertical ? { kind: "verticals" } : { kind: "plays" })}
          >
            {scope.vertical ? "Associate Doctors" : "Categories"}
          </button>
          <h2>
            {scope.vertical ? verticalLabels[scope.vertical] : scope.play ? playLabels[scope.play] : "All Prospects"}
          </h2>
        </div>
        <CandidateList client={client} scope={scope} onSaved={refresh} mode={mode} />
      </>
    );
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
          counts={categories.find((row) => row.play_category === play)}
          open={() => setScope(play === "associate" ? { kind: "verticals" } : { kind: "list", play })}
        />
      ))}
    </div>
  );
}
