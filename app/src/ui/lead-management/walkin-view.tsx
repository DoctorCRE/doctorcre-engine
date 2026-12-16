import { type FormEvent, useState } from "react";
import { z } from "zod";
import { businessDay } from "../../../js/business-date.js";
import {
  type LeadClient,
  leadProfileHref,
  type OfficeVisitPlan,
  useLeadMutation,
  type VerifiedOfficeHours,
} from "./client.ts";

export function officeVisitsHref(mode: string) {
  const params = new URLSearchParams({ tab: "sops", "walk-ins": "" });
  if (mode) params.set("mode", mode);
  return `/leads?${params}`;
}

function FieldNotes({ notes }: { notes: string }) {
  return (
    <ul className="lead-management-list">
      {Array.from(notes.matchAll(/^• (.*)$/gmu), (line) => (
        <li key={line.index}>{line[1]}</li>
      ))}
    </ul>
  );
}

function OfficeRoutes({ plan }: { plan: OfficeVisitPlan }) {
  if (!plan.routes.length) return <p role="status">No route for these hours. Review the available offices.</p>;
  return (
    <div className="lead-management-stack" aria-live="polite">
      <h3>Visit route</h3>
      {plan.routes.map((route) => (
        <section key={`${route.corridor}/${route.opens}`} className="lead-management-card lead-management-stack">
          <h4>{route.corridor}</h4>
          <p>
            {route.opens}–{route.closes} local time
          </p>
          <ol className="lead-management-list">
            {route.stops.map((stop) => (
              <li key={stop.id}>
                <strong>{stop.name}</strong>
                <p>{stop.address}</p>
                {stop.field_notes && <FieldNotes notes={stop.field_notes} />}
                <p>
                  {stop.opens}–{stop.closes}
                </p>
              </li>
            ))}
          </ol>
        </section>
      ))}
      <div className="lead-management-grid">
        <section className="lead-management-card lead-management-stack">
          <h4>Timing checklist</h4>
          <ul className="lead-management-list">
            {plan.checklist.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
        <section className="lead-management-card lead-management-stack">
          <h4>Office-manager questions</h4>
          <ul className="lead-management-list">
            {plan.questions.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

export function OfficeVisits({ client, visitDay, mode }: { client: LeadClient; visitDay: string; mode: string }) {
  const [search, setSearch] = useState({ day: z.iso.date().safeParse(visitDay).data ?? businessDay(), q: "" });
  const [shortlist, setShortlist] = useState<OfficeVisitPlan>();
  const [route, setRoute] = useState<OfficeVisitPlan>();
  const [hoursError, setHoursError] = useState("");
  const { busy, error, run } = useLeadMutation();
  const modeQuery = mode ? `?${new URLSearchParams({ mode })}` : "";

  function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShortlist(undefined);
    setRoute(undefined);
    setHoursError("");
    void run(async () => setShortlist(await client.officeVisitPlan(search.day, search.q, [])));
  }

  function plan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!shortlist) return;
    const fields = new FormData(event.currentTarget);
    const opensAt = fields.getAll("opens");
    const closesAt = fields.getAll("closes");
    const hours: VerifiedOfficeHours[] = [];
    for (const [index, office] of shortlist.offices.entries()) {
      const opens = String(opensAt[index] ?? "");
      const closes = String(closesAt[index] ?? "");
      if (!opens && !closes) continue;
      if (!opens || !closes || opens >= closes) {
        setHoursError(`Enter verified opening and closing times for ${office.name}.`);
        return;
      }
      hours.push({ candidate_id: office.id, opens, closes });
    }
    setHoursError("");
    setRoute(undefined);
    void run(async () => {
      const result = await client.officeVisitPlan(search.day, search.q, hours);
      setShortlist(result);
      setRoute(result);
    });
  }

  return (
    <section className="office-visit-planner lead-management-stack" aria-labelledby="office-visit-heading">
      <div className="lead-management-section-head">
        <h2 id="office-visit-heading">Plan office visits</h2>
        <a
          className="v2-btn v2-btn--secondary"
          href={`/calendar?${new URLSearchParams({ d: search.day, day: search.day })}`}
        >
          Open Calendar
        </a>
      </div>
      <form className="lead-management-card lead-management-filters" onSubmit={load}>
        <label>
          Visit date
          <input
            className="v2-field"
            name="day"
            type="date"
            required
            value={search.day}
            onChange={(event) => {
              setSearch({ ...search, day: event.currentTarget.value });
              setShortlist(undefined);
            }}
            disabled={busy}
          />
        </label>
        <label>
          Practice, city, or county
          <input
            className="v2-field"
            name="q"
            value={search.q}
            maxLength={200}
            onChange={(event) => {
              setSearch({ ...search, q: event.currentTarget.value });
              setShortlist(undefined);
            }}
            disabled={busy}
          />
        </label>
        <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy}>
          Find offices
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {shortlist && (
        <>
          {shortlist.more && (
            <p>Showing the first 50 results. Search by practice, city, or county to narrow the list.</p>
          )}
          {shortlist.offices.length > 0 ? (
            <form
              className="lead-management-form"
              onSubmit={plan}
              onInput={() => {
                setRoute(undefined);
                setHoursError("");
              }}
            >
              <p>
                Enter hours you verified for the visit date in the office’s local time. Leave unverified offices blank.
              </p>
              <div className="lead-management-grid">
                {shortlist.offices.map((office) => (
                  <fieldset key={office.id} className="lead-management-card lead-management-form" disabled={busy}>
                    <legend>{office.name}</legend>
                    <p>
                      {office.corridor} · {office.address}
                    </p>
                    {office.field_notes && <FieldNotes notes={office.field_notes} />}
                    {office.follow_up && <p>Follow-up draft</p>}
                    <div className="lead-management-filters">
                      <label>
                        Opens
                        <input className="v2-field" name="opens" type="time" />
                      </label>
                      <label>
                        Closes
                        <input className="v2-field" name="closes" type="time" />
                      </label>
                    </div>
                    <div className="lead-management-actions">
                      <a className="v2-btn v2-btn--secondary" href={`${leadProfileHref(office.id)}${modeQuery}`}>
                        Open prospect
                      </a>
                    </div>
                  </fieldset>
                ))}
              </div>
              {hoursError && <p role="alert">{hoursError}</p>}
              <button className="v2-btn v2-btn--primary" type="submit" disabled={busy}>
                Plan route
              </button>
            </form>
          ) : (
            <p role="status">No offices ready to plan.</p>
          )}
          {route && <OfficeRoutes plan={route} />}
          {shortlist.research.length > 0 && (
            <section className="lead-management-card lead-management-stack">
              <h3>Address research</h3>
              <ul className="lead-management-list">
                {shortlist.research.map((office) => (
                  <li key={office.id}>
                    <a className="v2-btn v2-btn--secondary" href={`${leadProfileHref(office.id)}${modeQuery}`}>
                      {office.name}
                    </a>
                    <p>{office.reason}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </section>
  );
}
