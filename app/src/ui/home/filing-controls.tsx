import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { HomeFilingOptions } from "../../../../shared/home-triage.ts";
import { PHASES } from "../deal-plan-model.ts";
import type { TextDraft } from "./draft-edits.ts";
import {
  type FilingPair,
  type FilingReasonRefusal,
  previewFilingDeal,
  readFilingOptions,
  type Suggestion,
} from "./engine-review.ts";

type Kind = HomeFilingOptions["allowed"][number];
type Role = "all" | Kind;
type Destination = Pick<HomeFilingOptions["suggested"][number], "id" | "kind" | "name">;
export type FilingDestination =
  | { deal_id: string }
  | { vendor_id: string }
  | { client_id: string }
  | { lead_id: string };
type FileEmail = (destination: FilingDestination, label: string, reason?: string) => void;
type FilingRefusal = { filing: FilingReasonRefusal | null } | null;
type DealChoice = { target: Destination; phase: "checking" | "ready" | "reason" | "unavailable"; hint?: string };

const dealStages: Readonly<Record<string, string>> = { ...PHASES, pending: "Prospective Client", dead: "Lost" };
const roleNames = { deal: "Deal", vendor: "Vendor", client: "Client", lead: "Lead" } satisfies Record<Kind, string>;
const destinationArgs = {
  deal: (id: string) => ({ deal_id: id }),
  vendor: (id: string) => ({ vendor_id: id }),
  client: (id: string) => ({ client_id: id }),
  lead: (id: string) => ({ lead_id: id }),
} satisfies Record<Kind, (id: string) => FilingDestination>;
export const filingDeclineReason = "Not a deal / Personal";

async function filingRead(path: string, signal: AbortSignal): Promise<unknown> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  const response: Response = await sessionFetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Filing unavailable.");
  return response.json();
}

function useDirectory(pair: FilingPair, revision: string | undefined, role: Role, search: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ["home-filing", pair.proposal_id, pair.activity_id, revision, role, search],
    queryFn: ({ pageParam, signal }) =>
      readFilingOptions(
        filingRead,
        {
          ...pair,
          ...(revision !== undefined && { routing_revision: revision }),
          ...(search && { q: search }),
          ...(role !== "all" && role !== "deal" && { kind: role }),
          ...(pageParam && { after: pageParam }),
        },
        signal,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function useFilingDirectory(
  pair: FilingPair,
  revision: string | undefined,
  role: Role,
  search: string,
  refusal: FilingRefusal,
) {
  const q = search.trim().toLowerCase();
  const initial = useDirectory(pair, revision, "all", "", true);
  const options = initial.data?.pages[0];
  const filtered = role !== "deal" && (role !== "all" || q !== "");
  const results = useDirectory(pair, options?.routing_revision, role, q, Boolean(options && filtered));
  const parties = filtered ? results : initial;
  const deals =
    role === "all" || role === "deal"
      ? (options?.directory ?? [])
          .map((deal) => ({
            ...deal,
            stageLabel: deal.parked ? "Parked" : (dealStages[deal.stage] ?? deal.stage.replaceAll("_", " ")),
          }))
          .filter(({ name, client, stage, stageLabel }) =>
            [name, client ?? "", stage.replaceAll("_", " "), stageLabel].join(" ").toLowerCase().includes(q),
          )
          .sort((a, b) => Number(b.fileable) - Number(a.fileable))
      : [];
  const matches =
    role === "deal"
      ? []
      : [
          ...new Map(
            parties.data?.pages.flatMap(({ matches }) => matches.map((row) => [`${row.kind}:${row.id}`, row] as const)),
          ).values(),
        ];
  const seenRefusal = useRef(refusal);
  useEffect(() => {
    if (refusal === seenRefusal.current) return;
    seenRefusal.current = refusal;
    if (!refusal) return;
    void initial.refetch();
    if (filtered) void results.refetch();
  }, [filtered, initial.refetch, refusal, results.refetch]);

  return { initial, options, filtered, parties, deals, matches, count: deals.length + matches.length };
}

export function FilingControls({
  pair,
  revision,
  reasonDraft,
  file,
  dismiss,
  disabled,
  refusal,
  refresh,
}: {
  pair: FilingPair;
  revision: string | undefined;
  reasonDraft(dealId: string): TextDraft | undefined;
  file: FileEmail;
  dismiss?: (() => void) | undefined;
  disabled: boolean;
  refusal: FilingRefusal;
  refresh?: (() => void) | undefined;
}) {
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<Role>("all");
  const directory = useFilingDirectory(pair, revision, role, search, refusal);
  const { options, parties } = directory;
  const [choice, setChoice] = useState<DealChoice | null>(null);
  const [reason, setReason] = useState("");
  const preview = useRef<AbortController | null>(null);
  const latest = useRef({ disabled, file });
  const host = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const reasonInput = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const reasonRefused =
    choice && choice.phase !== "checking" && choice.target.id === refusal?.filing?.dealId
      ? refusal?.filing?.message
      : undefined;
  const needsReason = choice?.phase === "reason" || !!reasonRefused;
  const fileReason = reasonRefused || choice?.hint;

  useLayoutEffect(() => {
    latest.current = { disabled, file };
  }, [disabled, file]);
  useLayoutEffect(() => () => preview.current?.abort(), []);
  useEffect(() => {
    if (fileReason) reasonInput.current?.focus();
  }, [fileReason]);

  useEffect(() => {
    if (!search) return;
    const pane = host.current?.closest(".v2-pane, .v2-sheet") ?? host.current?.closest("form");
    function clearSearch(event: Event) {
      if (!(event instanceof KeyboardEvent) || event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setSearch("");
      field.current?.focus();
    }
    pane?.addEventListener("keydown", clearSearch);
    return () => pane?.removeEventListener("keydown", clearSearch);
  }, [search]);

  const more = role !== "deal" && parties.hasNextPage && !parties.isFetchingNextPage && !parties.isFetchNextPageError;
  useEffect(() => {
    if (!more || !next.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void parties.fetchNextPage({ cancelRefetch: false });
    });
    observer.observe(next.current);
    return () => observer.disconnect();
  }, [more, parties.fetchNextPage]);

  function choose(target: Destination) {
    if (disabled || preview.current) return;
    const destination = destinationArgs[target.kind](target.id);
    const label = `${roleNames[target.kind]} · ${target.name}`;
    if (target.kind !== "deal") {
      setChoice(null);
      file(destination, label);
      return;
    }
    const controller = new AbortController();
    preview.current = controller;
    setChoice({ target, phase: "checking" });
    setReason(reasonDraft(target.id)?.read() ?? "");
    void previewFilingDeal(filingRead, pair, target.id, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        preview.current = null;
        if (result.required) setChoice({ target, phase: "reason", hint: result.hint });
        else {
          setChoice({ target, phase: "ready" });
          if (!latest.current.disabled) latest.current.file(destination, label);
        }
      },
      () => {
        if (controller.signal.aborted) return;
        preview.current = null;
        setChoice({ target, phase: "unavailable" });
      },
    );
  }

  function moveFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (!(event.target instanceof HTMLElement) || !event.target.matches('input[type="search"], [data-filing-target]'))
      return;
    const rows = Array.from(host.current?.querySelectorAll<HTMLButtonElement>("[data-filing-target]:enabled") ?? []);
    const current = rows.findIndex((row) => row === event.target);
    const focus = rows[current + (event.key === "ArrowDown" ? 1 : -1)];
    if (focus || event.key === "ArrowUp") {
      event.preventDefault();
      (focus ?? field.current)?.focus();
    } else if (more) {
      event.preventDefault();
      const before = event.target;
      void parties.fetchNextPage({ cancelRefetch: false }).then(() =>
        // eslint-disable-next-line no-restricted-syntax -- One frame after the requested page so focus can reach its first new row.
        requestAnimationFrame(() => {
          if (document.activeElement !== before) return;
          host.current?.querySelectorAll<HTMLButtonElement>("[data-filing-target]:enabled")[current + 1]?.focus();
        }),
      );
    }
  }

  const locked = disabled || choice?.phase === "checking";
  const suggested = options?.suggested.filter(({ kind }) => options.allowed.includes(kind)) ?? [];
  const recommended = new Set(suggested.map(({ kind, id }) => `${kind}:${id}`));
  return (
    <section aria-label="Filing directory" className="home-filing-directory" ref={host} onKeyDown={moveFocus}>
      <p className="home-filing-sharing">Filing shares this email with partners who can read the record.</p>
      {!!options?.filed_deals.length && (
        <p>
          Filed to {options.filed_deals.map(({ name }) => name).join(", ")}. Filing to a client, lead, or vendor keeps
          these deal links.
        </p>
      )}
      {suggested.length > 0 && (
        <div className="home-filing-suggestions">
          <strong>Suggested</strong>
          {suggested.map((target) => (
            <div key={`${target.kind}:${target.id}`}>
              <button className="v2-btn v2-btn--primary" type="button" disabled={locked} onClick={() => choose(target)}>
                File to {target.name}
              </button>
              <span>
                {roleNames[target.kind]} · {target.why}
              </span>
            </div>
          ))}
        </div>
      )}
      {choice?.phase === "checking" && <p role="status">Checking filing requirements…</p>}
      {choice?.phase === "unavailable" && (
        <p role="status">
          Could not check this deal.{" "}
          <button type="button" onClick={() => choose(choice.target)} disabled={disabled}>
            Retry
          </button>
        </p>
      )}
      {choice && needsReason && (
        <div className="home-filing-reason">
          <label>
            Reason for filing · {choice.target.name}
            <input
              ref={reasonInput}
              aria-label="Reason for filing"
              aria-required="true"
              aria-invalid={Boolean(reasonRefused && !reason.trim()) || undefined}
              aria-describedby={hintId}
              value={reason}
              disabled={disabled}
              onChange={(event) => {
                const text = event.currentTarget.value;
                setReason(text);
                reasonDraft(choice.target.id)?.write(text, { evictOnFailure: true });
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (reason.trim() && !disabled)
                  file({ deal_id: choice.target.id }, `Deal · ${choice.target.name}`, reason.trim());
              }}
            />
          </label>
          <p id={hintId} role={reasonRefused ? "alert" : undefined}>
            {fileReason}
          </p>
          <button
            className="v2-btn v2-btn--primary"
            type="button"
            disabled={disabled || !reason.trim()}
            onClick={() => file({ deal_id: choice.target.id }, `Deal · ${choice.target.name}`, reason.trim())}
          >
            File email
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              reasonDraft(choice.target.id)?.write("");
              setChoice(null);
              field.current?.focus();
            }}
          >
            Cancel
          </button>
        </div>
      )}
      <input
        className="home-filing-search"
        type="search"
        ref={field}
        maxLength={100}
        value={search}
        aria-label="Search filing directory"
        placeholder="Search filing directory"
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <FilingResults
        directory={directory}
        role={role}
        selectRole={setRole}
        choose={choose}
        locked={locked}
        recommended={recommended}
        next={next}
        refresh={refresh}
      />
      {dismiss && (
        <button type="button" disabled={locked} onClick={dismiss}>
          {options?.allowed.length === 1 && options.allowed[0] === "vendor" ? "Don’t file" : "Not a deal / Don’t file"}
        </button>
      )}
    </section>
  );
}
function FilingResults({
  directory: { initial, options, filtered, parties, deals, matches, count },
  role,
  selectRole,
  choose,
  locked,
  recommended,
  next,
  refresh,
}: {
  directory: ReturnType<typeof useFilingDirectory>;
  role: Role;
  selectRole(role: Role): void;
  choose(target: Destination): void;
  locked: boolean;
  recommended: ReadonlySet<string>;
  next: Ref<HTMLDivElement>;
  refresh: (() => void) | undefined;
}) {
  return (
    <>
      {options && (
        <fieldset className="home-filing-roles">
          <legend className="sr-only">Filing roles</legend>
          {(["all", ...options.allowed] as const).map((filter) => (
            <button key={filter} type="button" aria-pressed={role === filter} onClick={() => selectRole(filter)}>
              {filter === "all" ? "All" : `${roleNames[filter]}s`}
            </button>
          ))}
          {!parties.isPending && !parties.isError && (
            <span>
              {count} {count === 1 ? "record" : "records"}
              {role !== "deal" && parties.hasNextPage && " shown"}
            </span>
          )}
        </fieldset>
      )}
      {initial.isPending && <p role="status">Loading filing options…</p>}
      {initial.isError && (
        <p role="status">
          Filing directory unavailable.{" "}
          <button
            type="button"
            onClick={() => {
              refresh?.();
              void initial.refetch();
            }}
          >
            Retry
          </button>
        </p>
      )}
      {options && (
        <>
          {filtered && parties.isPending && <p role="status">Searching parties…</p>}
          {role !== "deal" && parties.isError && !initial.isError && (
            <p role="status">
              {parties.isFetchNextPageError ? "More records unavailable." : "Party results unavailable."}{" "}
              <button
                type="button"
                onClick={() => void (parties.isFetchNextPageError ? parties.fetchNextPage() : parties.refetch())}
              >
                Retry
              </button>
            </p>
          )}
          {!initial.isError && (!filtered || parties.isSuccess) && count === 0 && (
            <p role="status">No matching records.</p>
          )}
          <ul className="home-filing-rows">
            {deals.map(({ id, name, client, stageLabel, fileable }) => (
              <li key={`deal:${id}`}>
                <button
                  type="button"
                  data-filing-target=""
                  disabled={locked || !fileable}
                  data-suggested={recommended.has(`deal:${id}`) || undefined}
                  onClick={() => choose({ kind: "deal", id, name })}
                >
                  <span>Deal · {name}</span>
                  <span>{[client, stageLabel, !fileable && "Unavailable"].filter(Boolean).join(" · ")}</span>
                </button>
              </li>
            ))}
            {matches
              .filter(({ kind }) => options.allowed.includes(kind))
              .map((target) => (
                <li key={`${target.kind}:${target.id}`}>
                  <button
                    type="button"
                    data-filing-target=""
                    disabled={locked}
                    data-suggested={recommended.has(`${target.kind}:${target.id}`) || undefined}
                    onClick={() => choose(target)}
                  >
                    <span>
                      {roleNames[target.kind]} · {target.name}
                      {target.context && ` · ${target.context}`}
                    </span>
                    <span>File to {target.kind}</span>
                  </button>
                </li>
              ))}
          </ul>
          {role !== "deal" && parties.isFetchingNextPage && <p role="status">Loading more records…</p>}
          <div ref={next} aria-hidden="true" />
        </>
      )}
    </>
  );
}

export function renderFilingGroups(proposals: Suggestion[], render: (proposal: Suggestion) => ReactNode) {
  const rows = new Map<string, Suggestion[]>();
  for (const proposal of proposals) {
    const key = proposal.member?.group || proposal.id;
    const group = rows.get(key);
    if (group) group.push(proposal);
    else rows.set(key, [proposal]);
  }
  return [...rows].flatMap(([key, group]) =>
    group.length === 1 ? (
      group.map(render)
    ) : (
      <details key={key}>
        <summary>{group.length} emails to file</summary>
        {group.map(render)}
      </details>
    ),
  );
}
