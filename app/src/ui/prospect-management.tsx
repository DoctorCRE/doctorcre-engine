import { type FormEvent, useEffect, useRef, useState } from "react";
import { nameMatchDetails } from "./name-match";
import { type Match, searchParties } from "./party-search";
import { privateEditorDraft } from "./private-editor-draft";
import {
  type Partner,
  type ProspectClient,
  ProspectSaveFeedback,
  partners,
  prospectsPath,
  useProspectSave,
  uuid,
} from "./prospect-saves";
import { type Referrer, ReferrerPicker } from "./referrer-picker";

const kinds = [
  { value: "person", label: "Person" },
  { value: "company", label: "Company" },
] as const;
type PartyKind = (typeof kinds)[number]["value"];
const isId = (value: unknown): value is string => typeof value === "string" && uuid.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";
type PartyRequest = ProspectClient["prospectRequest"];

function nationalAccountHref(id: string) {
  const params = new URLSearchParams({ view: "national", account: id });
  if (new URLSearchParams(location.search).get("mode") === "live") params.set("mode", "live");
  return `/deals?${params}`;
}

type PickedClient = {
  id: string;
  name: string;
  renewal?: { lease: string; version: string; address: string; decision: string };
};
type LeaseDate = (date: string | null) => string | null;
type DealFieldLabels = { kind: string; reason: string };
type DealClientPickerProps = {
  request: PartyRequest;
  onPick: () => void;
  leaseDate: LeaseDate;
  labels: DealFieldLabels;
} & (
  | {
      prospect: { party_id: string; name: string; review?: { client?: PickedClient; details: string[] } };
      client?: never;
    }
  | { prospect?: never; client?: PickedClient }
);

export function DealClientPicker({ prospect, client, request, leaseDate, labels, onPick }: DealClientPickerProps) {
  const review = prospect?.review;
  const initial = review?.client ?? client;
  const [name, setName] = useState(initial?.name ?? "");
  const [picked, setPicked] = useState(initial);
  const [matches, setMatches] = useState<Match[]>();
  const [unavailable, setUnavailable] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const query = name.trim();
    if (!query || picked) return;
    const controller = new AbortController();
    void searchParties(request, query, controller.signal, prospect ? "prospects" : "clients").then(
      (found) => {
        if (!controller.signal.aborted) setMatches(found);
      },
      () => {
        if (!controller.signal.aborted) setUnavailable(true);
      },
    );
    return () => controller.abort();
  }, [name, picked, prospect, request]);

  if (client?.renewal)
    return (
      <div className="field">
        <label htmlFor="prospectDealClient">Client</label>
        <input id="prospectDealClient" name="client" value={client.name} readOnly />
        <input type="hidden" name="client_id" value={client.id} />
        <input type="hidden" name="kind" value="lease" />
        <input type="hidden" name="reason" value="renewal" />
        <input type="hidden" name="renews_lease_id" value={client.renewal.lease} />
        <input type="hidden" name="seen_lease_version_id" value={client.renewal.version} />
        <strong>Lease renewal · {client.renewal.address}</strong>
        <small>
          {client.renewal.decision}. Confirm proposed dates separately after creating the deal. No notice will be sent.
        </small>
      </div>
    );

  function select(id: string, name: string) {
    setPicked({ id, name });
    setName(name);
    setMatches(undefined);
    setUnavailable(false);
    onPick();
    input.current?.focus();
  }

  return (
    <div className="field">
      {review && (
        <section aria-label="Lead details">
          <strong>From Leads</strong>
          <ul>
            {review.details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <small>
            For another location, use the existing client, give the deal a distinct name and choose Additional office.
          </small>
        </section>
      )}
      <label htmlFor="prospectDealClient">Client</label>
      <input
        ref={input}
        id="prospectDealClient"
        readOnly={Boolean(review?.client)}
        name="client"
        aria-describedby="prospectDealClientHint"
        maxLength={100}
        required
        value={name}
        onChange={(event) => {
          setName(event.currentTarget.value);
          setPicked(undefined);
          setMatches(undefined);
          setUnavailable(false);
        }}
      />
      <input type="hidden" name="client_id" value={picked?.id ?? ""} />
      <small id="prospectDealClientHint">
        {review?.client
          ? "Client linked on Leads."
          : prospect
            ? "Search for a person or company, or use the prospect."
            : "Search for an existing client by name."}
      </small>
      {prospect && !review?.client && (
        <button type="button" className="btn" onClick={() => select(prospect.party_id, prospect.name)}>
          Use {prospect.name} as client
        </button>
      )}
      {matches && matches.length > 0 && (
        <ul className="prospect-client-matches" aria-label="Matching people and companies">
          {matches.map((match) => {
            const details = nameMatchDetails(match);
            const label = [match.display_name, match.kind === "person" ? "Person" : "Company", details]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={match.id}>
                <button
                  id={`match-${match.id}`}
                  type="button"
                  className="btn"
                  onClick={() => select(match.id, match.display_name)}
                >
                  {label}
                </button>
                {match.is_national_account && (
                  <a className="btn" href={nationalAccountHref(match.id)} aria-describedby={`match-${match.id}`}>
                    Open account
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {matches?.length === 0 && (
        <small role="status">{prospect ? "No matching people or companies." : "No matching clients."}</small>
      )}
      {unavailable && <small role="status">Search is unavailable. Try again.</small>}
      <DealTerms client={picked} request={request} leaseDate={leaseDate} labels={labels} />
    </div>
  );
}

function DealTerms({
  client,
  request,
  leaseDate,
  labels,
}: {
  client: PickedClient | undefined;
  request: PartyRequest;
  leaseDate: LeaseDate;
  labels: DealFieldLabels;
}) {
  const [reason, setReason] = useState("");
  const [referrer, setReferrer] = useState<Referrer | null>(null);
  // A renewal keeps the client's referral, and a client cannot refer itself, so either drops the choice.
  if (referrer && (reason === "renewal" || referrer.id === client?.id)) setReferrer(null);
  return (
    <>
      <div className="field-grid">
        <div className="field">
          <label htmlFor="addDealKind">{labels.kind}</label>
          <select id="addDealKind" name="kind">
            <option value="">Unknown</option>
            <option value="lease">Lease</option>
            <option value="purchase">Purchase</option>
            <option value="sale_leaseback">Sale-leaseback</option>
            <option value="build_to_suit">Build-to-suit</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="addDealReason">{labels.reason}</label>
          <select
            id="addDealReason"
            name="reason"
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
          >
            <option value="">Unknown</option>
            <option value="start_up">Start-up</option>
            <option value="relocation">Relocation</option>
            <option value="expansion">Expansion</option>
            <option value="renewal">Renewal</option>
            <option value="additional_office">Additional office</option>
          </select>
        </div>
      </div>
      {client && reason !== "renewal" && (
        <div className="field">
          <ReferrerPicker
            request={request}
            value={referrer}
            change={setReferrer}
            exclude={client.id}
            subjectId={client.id}
          />
          <input type="hidden" name="referred_by_party_id" value={referrer?.id ?? ""} />
        </div>
      )}
      {reason === "renewal" &&
        (client ? (
          <RenewalLease key={client.id} clientId={client.id} request={request} leaseDate={leaseDate} />
        ) : (
          <small role="status">Choose a client to see their leases.</small>
        ))}
    </>
  );
}

type Lease = {
  lease_id: string;
  address: string;
  expiration_on: string | null;
  renewed_by?: { deal_id: string; name: string } | null;
};
type LeaseChoices = { kind: "loading" | "unavailable" } | { kind: "ready"; leases: Lease[] };
function isLease(value: unknown): value is Lease {
  return (
    object(value) &&
    isId(value.lease_id) &&
    typeof value.address === "string" &&
    (value.expiration_on === null || typeof value.expiration_on === "string") &&
    (value.renewed_by === undefined ||
      value.renewed_by === null ||
      (object(value.renewed_by) && isId(value.renewed_by.deal_id) && typeof value.renewed_by.name === "string"))
  );
}

function RenewalLease({
  clientId,
  request,
  leaseDate,
}: {
  clientId: string;
  request: PartyRequest;
  leaseDate: LeaseDate;
}) {
  const [choices, setChoices] = useState<LeaseChoices>({ kind: "loading" });
  const [leaseId, setLeaseId] = useState("");
  const renewal =
    choices.kind === "ready" ? choices.leases.find((lease) => lease.lease_id === leaseId)?.renewed_by : null;
  useEffect(() => {
    if (choices.kind !== "loading") return;
    const controller = new AbortController();
    async function read() {
      try {
        const response = await request(`/api/engine/clients/${encodeURIComponent(clientId)}/leases`, {
          signal: controller.signal,
        });
        const data: unknown = response.ok ? await response.json() : null;
        if (!Array.isArray(data) || !data.every(isLease)) throw new Error("Lease list unavailable");
        if (!controller.signal.aborted) setChoices({ kind: "ready", leases: data });
      } catch {
        if (!controller.signal.aborted) setChoices({ kind: "unavailable" });
      }
    }
    void read();
    return () => controller.abort();
  }, [choices.kind, clientId, request]);

  return (
    <div className="field">
      <label htmlFor="renewalLease">Lease to renew</label>
      <select
        id="renewalLease"
        name="renews_lease_id"
        required
        value={leaseId}
        onChange={(event) => setLeaseId(event.currentTarget.value)}
      >
        <option value="">Choose a lease</option>
        {choices.kind === "ready" &&
          choices.leases.map((lease) => {
            const expires = leaseDate(lease.expiration_on);
            return (
              <option key={lease.lease_id} value={lease.lease_id}>
                {lease.address} · {expires ? `Expires ${expires}` : "Expiration not recorded"}
                {lease.renewed_by ? ` · already renewed by ${lease.renewed_by.name}` : ""}
              </option>
            );
          })}
      </select>
      {renewal && <small className="renewal-lease-note">Already renewed by {renewal.name}</small>}
      {choices.kind === "loading" && <small role="status">Finding leases…</small>}
      {choices.kind === "ready" && choices.leases.length === 0 && (
        <small role="status">No leases found for this client.</small>
      )}
      {choices.kind === "unavailable" && (
        <>
          <small role="status">Could not load leases.</small>
          <button type="button" className="btn" onClick={() => setChoices({ kind: "loading" })}>
            Retry
          </button>
        </>
      )}
    </div>
  );
}

type AddProps = {
  client: ProspectClient;
  sources: Record<string, string>;
  refresh: () => void;
  addDeal: (client: { id: string; name: string }) => void;
  close: () => void;
};

const missingSource = (problem: Record<string, unknown> | null) =>
  problem?.error === "missing_required" && Array.isArray(problem.fields) && problem.fields.includes("how_found");

function prospectSource(picked: Match | undefined, found: string, asking: boolean) {
  const recorded = picked?.how_found === "not_recorded" ? null : picked?.how_found;
  const effectiveHowFound = recorded || found;
  return {
    sourceEditable: !recorded,
    effectiveHowFound,
    offerReferrer: effectiveHowFound === "referral" || (!recorded && !found && asking),
  };
}

export function AddProspect({ client, sources, refresh, addDeal, close }: AddProps) {
  const [nameDraft] = useState(() => privateEditorDraft("add-prospect", "name"));
  const [noteDraft] = useState(() => privateEditorDraft("add-prospect", "note"));
  const [name, setName] = useState(nameDraft.read);
  const [note, setNote] = useState(noteDraft.read);
  const [kind, setKind] = useState<PartyKind>();
  const [found, setFound] = useState("");
  const [referrer, setReferrer] = useState<Referrer | null>(null);
  const [picked, pick] = useState<Match>();
  const [matches, setMatches] = useState<Match[]>([]);
  const [message, setMessage] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => nameInput.current?.focus(), []);
  const save = useProspectSave(client, prospectsPath, "add", "party_id", (_data, sent) => {
    const sameProspect = picked ? picked.id === sent.party_id : name.trim() === sent.name;
    if (form.current && sameProspect && note.trim() === (sent.note ?? "")) {
      nameDraft.write("");
      noteDraft.write("");
      setName("");
      setNote("");
      setKind(undefined);
      setFound("");
      setReferrer(null);
      pick(undefined);
      setMatches([]);
      setMessage("Prospect saved");
    } else if (form.current) setMessage("Earlier prospect save confirmed.");
    refresh();
  });
  useEffect(() => {
    const query = name.trim();
    if (picked || !query) return;
    const controller = new AbortController();
    void searchParties(client.prospectRequest, query, controller.signal)
      .then((found) => {
        if (!controller.signal.aborted) setMatches(found);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMatches([]);
      });
    return () => controller.abort();
  }, [name, picked, client]);
  const choosingKind = !picked && Boolean(name.trim());
  const problem = save.state.kind === "refused" ? save.state.problem : null;
  const missingFound = missingSource(problem);
  const { sourceEditable, effectiveHowFound, offerReferrer } = prospectSource(
    picked,
    found,
    choosingKind || Boolean(picked) || missingFound,
  );
  const dealIds =
    problem?.error === "not_a_prospect" && Array.isArray(problem.deal_ids) ? problem.deal_ids.filter(isId) : [];
  const clientId = problem?.error === "already_client" && isId(problem.party_id) ? problem.party_id : null;

  function cancel() {
    nameDraft.write("");
    noteDraft.write("");
    close();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      setMessage("Enter a prospect name.");
      return;
    }
    if (!picked && !kind) {
      setMessage("Choose Person or Company.");
      return;
    }
    setMessage("");
    const party = picked ? { party_id: picked.id } : { name: name.trim(), kind };
    const summary = note.trim();
    void save.send({
      ...party,
      ...(sourceEditable && found && { how_found: found }),
      ...(effectiveHowFound === "referral" && referrer && { referred_by_party_id: referrer.id }),
      ...(summary && { note: summary }),
    });
  }

  return (
    <form
      ref={form}
      className="prospect-add field"
      onSubmit={submit}
      onFocus={() => setMessage("")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
    >
      <input
        ref={nameInput}
        aria-label="Prospect name"
        placeholder="Name"
        maxLength={100}
        value={name}
        disabled={save.blocked}
        onChange={(event) => {
          setName(event.currentTarget.value);
          nameDraft.write(event.currentTarget.value);
          if (picked) {
            setFound("");
            setReferrer(null);
          }
          pick(undefined);
          setMatches([]);
          setMessage("");
          save.clear();
        }}
        required
      />
      <input
        name="note"
        aria-label="Optional first note"
        placeholder="Note"
        disabled={save.blocked}
        value={note}
        onChange={(event) => {
          setNote(event.currentTarget.value);
          noteDraft.write(event.currentTarget.value);
        }}
      />
      {choosingKind && (
        <fieldset className="prospect-kind" aria-label="Person or company" disabled={save.blocked}>
          {kinds.map(({ value, label }) => (
            <button
              key={value}
              className="btn"
              type="button"
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
            >
              {label}
            </button>
          ))}
        </fieldset>
      )}
      {sourceEditable && (choosingKind || picked || found || missingFound) && (
        <select
          aria-label="How found"
          value={found}
          required={!picked || missingFound}
          disabled={save.blocked}
          onChange={(event) => {
            const source = event.currentTarget.value;
            setFound(source);
            if (source !== "referral") setReferrer(null);
          }}
        >
          <option value="">How found</option>
          {Object.entries(sources)
            .filter(([value]) => value !== "not_recorded")
            .map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
        </select>
      )}
      <button className="btn" type="submit" disabled={save.blocked}>
        Save prospect
      </button>
      <button className="btn" type="button" onClick={cancel}>
        Cancel
      </button>
      {!picked && matches.length > 0 && (
        <ul aria-label="Matching people and companies">
          {matches.map((match) => (
            <li key={match.id}>
              <button
                type="button"
                className="btn"
                disabled={save.blocked}
                onClick={() => {
                  pick(match);
                  setName(match.display_name);
                  nameDraft.write(match.display_name);
                  setFound("");
                  setReferrer(null);
                  save.clear();
                }}
              >
                {match.display_name} · {match.kind}
              </button>
            </li>
          ))}
        </ul>
      )}
      {offerReferrer && (
        <div className="prospect-referrer field">
          <ReferrerPicker
            request={client.prospectRequest}
            value={referrer}
            change={(chosen) => {
              setReferrer(chosen);
              // Shown only while How found is blank or Referral; a recorded source still wins.
              setFound("referral");
            }}
            exclude={picked?.id}
            subjectId={picked?.id}
            disabled={save.blocked}
          />
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {dealIds.length > 0 ? (
        <p role="alert">
          Already on a deal.{" "}
          {dealIds.map((id, index) => (
            <a key={id} href={`/deals?deal=${id}`}>
              {dealIds.length === 1 ? "Open deal" : `Open deal ${index + 1}`}
            </a>
          ))}
        </p>
      ) : clientId ? (
        <p role="alert">
          Already a client.{" "}
          <button type="button" className="btn" onClick={() => addDeal({ id: clientId, name })}>
            Add deal
          </button>
        </p>
      ) : missingFound ? (
        <p role="alert">Choose how you found this prospect.</p>
      ) : (
        <ProspectSaveFeedback save={save} />
      )}
    </form>
  );
}

type VersionedProspect = { party_id: string; owner: Partner | null; needs_attention: boolean; change_id: number };
type ManageProps = {
  row: VersionedProspect;
  actor: Partner;
  client: ProspectClient;
  saved: () => void;
  reload: () => void;
  drop: () => void;
  turnIntoDeal: () => void;
};
export function ManageProspect({ row, actor, client, saved, reload, drop, turnIntoDeal }: ManageProps) {
  const [dropping, setDropping] = useState(false);
  const id = row.party_id;
  const [reasonDraft] = useState(() => privateEditorDraft("prospect-drop", id));
  const changes = useProspectSave(client, `${prospectsPath}/${id}/changes`, `${id}:changes`, "party_id", saved);
  const archive = useProspectSave(client, `${prospectsPath}/${id}/drop`, `${id}:drop`, "party_id", () => {
    reasonDraft.write("");
    drop();
  });
  const blocked = changes.blocked || archive.blocked;
  const other = actor === "joe" ? "dell" : "joe";
  const change = (fields: { owner: Partner | null } | { needs_attention: boolean }) =>
    void changes.send({ seen_change_id: row.change_id, fields });
  function dropProspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
    if (reason) void archive.send({ reason });
  }
  const claim = !row.owner ? "Claim" : row.owner === actor ? `Hand off to ${partners[other]}` : "Take ownership";
  const attention = row.needs_attention ? "Clear needs attention" : "Mark needs attention";
  function action(label: string, onClick: () => void, expanded?: boolean) {
    return (
      <button type="button" className="btn" disabled={blocked} onClick={onClick} aria-expanded={expanded}>
        {label}
      </button>
    );
  }
  return (
    <>
      <div className="prospect-management">
        {action(claim, () => change({ owner: row.owner === actor ? other : actor }))}
        {row.owner && action("Unclaim", () => change({ owner: null }))}
        {action(attention, () => change({ needs_attention: !row.needs_attention }))}
        {action("Turn into deal", turnIntoDeal)}
        {action(
          "Drop prospect",
          () => {
            if (dropping) reasonDraft.write("");
            setDropping(!dropping);
          },
          dropping,
        )}
      </div>
      <ProspectSaveFeedback save={changes} reload={reload} />
      {dropping && (
        <form className="field" onSubmit={dropProspect}>
          <label>
            Reason
            <input
              name="reason"
              required
              disabled={blocked}
              defaultValue={reasonDraft.read()}
              onChange={(event) => reasonDraft.write(event.currentTarget.value)}
            />
          </label>
          <button type="submit" className="btn" disabled={blocked}>
            Confirm drop
          </button>
        </form>
      )}
      <ProspectSaveFeedback save={archive} />
    </>
  );
}
