import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { HomeDocNotice } from "../../../../shared/home.ts";
import type { HomeDocTarget, Intro, Meeting } from "../../../../shared/home-doc-note.ts";
import { centralWallTime } from "../central-time.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import { reportAppFailure } from "../failure-report.ts";
import { dashboardWeek, request } from "./dashboard-read.ts";
import { homeDocHeadings, homeDocTargetKey, parseHomeDocNotice } from "./home-doc-note.ts";
import { MoveFocus, type MoveNote } from "./move-focus.tsx";
import { type HomeMove, moveNoteTarget, type QueueMove } from "./move-queue.ts";
import { DraftFields } from "./outreach-draft.tsx";
import { tileOf } from "./sections.tsx";

export type VendorFocusRead = z.infer<typeof vendorFocusRead>;
type Active = Extract<VendorFocusRead, { active: true }>;
type FocusPage<T> = z.infer<ReturnType<typeof page<T>>>;
type PageItem<T> = T extends { items: (infer Row)[] } ? Row : never;
export type FocusMeeting = PageItem<Active["meetings"]>;
export type FocusIntro = PageItem<Active["intros"]>;
type Suggestion = FocusMeeting | FocusIntro;
type FocusDraft = z.infer<typeof draftSchema>;
type VendorMove = Extract<HomeMove, { kind: "vendor" }>;
type Intent =
  | { action: "skip"; target: Meeting | Intro }
  | { action: "invited"; target: Meeting }
  | { action: "introduced" | "not_fit"; target: Intro }
  | { action: "followed_up"; target: Extract<HomeDocTarget, { kind: "quiet" }> & { subject_type: "vendor" } };
type Disposition = z.infer<typeof dispositionSchema>;
type ItemChoice = Pick<Disposition, "idempotency_key" | "day"> & Intent;
export type Choice = Disposition | ItemChoice;
const base = "/api/engine/home/vendor-focus";
const title = "Two for Tuesdays";
const person = z.object({ id: z.string(), name: z.string(), contact_id: z.string(), contact_name: z.string() });
const source_links = z.array(z.object({ href: z.string().regex(/^\/(?:deals|vendors)\?/), label: z.string() }));
const location = z.object({ id: z.string(), name: z.string() });
const service = z.object({ slug: z.string(), label: z.string() });
const endpoint = { vendor_id: z.guid(), contact_id: z.guid(), version: z.string().regex(/^[a-f0-9]{64}$/) };
const meeting = z.strictObject({ kind: z.literal("vendor_meeting"), ...endpoint }) satisfies z.ZodType<Meeting>;
const peer = { id: z.guid(), contact_id: z.guid() };
const intro = z.strictObject({
  kind: z.literal("vendor_intro"),
  ...endpoint,
  peer: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("client"), ...peer, deal_id: z.uuid(), todo: z.string().min(1) }),
    z.strictObject({ kind: z.literal("vendor"), ...peer }),
  ]),
}) satisfies z.ZodType<Intro>;
const vendorFocusTarget = z.discriminatedUnion("kind", [meeting, intro]);
const page = <T,>(item: z.ZodType<T>) =>
  z.union([
    z.object({ items: z.array(item), next: z.string().nullable() }),
    z.object({ unavailable: z.literal(true) }),
  ]);
const notices = z
  .array(z.unknown().transform(parseHomeDocNotice))
  .transform((rows) => rows.filter((row) => row !== undefined));
const common = z.object({ day: z.iso.date(), now: z.iso.datetime(), disposition: z.enum(["exit", "wrap"]).nullable() });
export const vendorFocusRead = z.discriminatedUnion("active", [
  common.extend({ active: z.literal(false) }),
  common.extend({
    active: z.literal(true),
    progress: z.object({ meetings: z.int(), intros: z.int(), follow_ups: z.int() }),
    meetings: page(
      z.object({
        target: meeting,
        source_links,
        people: z.tuple([person]),
        why: z.object({
          want_to_meet: z.boolean(),
          opportunity: z.boolean(),
          relationship_level: z.number().nullable(),
          reason: z.enum(["due", "want_to_meet", "opportunity"]),
          last_contact: z.object({ kind: z.enum(["call", "meeting", "email"]), on: z.iso.date() }).nullable(),
        }),
        slot: z
          .object({ start: z.iso.datetime(), end: z.iso.datetime(), meal: z.enum(["coffee", "lunch"]) })
          .nullable(),
        other: z
          .union([
            z.object({ kind: z.enum(["met", "upcoming"]), day: z.iso.date() }),
            z.object({ kind: z.literal("unavailable") }),
          ])
          .nullable(),
      }),
    ),
    intros: page(
      z.object({
        target: intro,
        source_links,
        people: z.tuple([person, person]),
        why: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("client"), phase: z.string(), need: z.string(), service, market: location }),
          z.object({
            kind: z.literal("vendor"),
            services: z.tuple([service, service]),
            territory: location,
            both_refer: z.boolean(),
          }),
        ]),
      }),
    ),
    quiet_excluded: z.array(z.string()),
    directions: z.array(z.object({ target: vendorFocusTarget, text: z.string(), conversation_id: z.string() })),
    notifications: z.object({ meetings: notices, intros: notices }),
  }),
]);
const recipient = z.object({ contact_id: z.string(), name: z.string(), email: z.email() });
const draftSchema = z.object({
  to: z.union([z.tuple([recipient]), z.tuple([recipient, recipient])]),
  subject: z.string(),
  body: z.string(),
});

function isTuesday(now: Date) {
  return new Date(centralWallTime(now).slice(0, 10)).getUTCDay() === 2;
}
function automatic(now: Date) {
  const time = centralWallTime(now).slice(11);
  return isTuesday(now) && time >= "08:00" && time < "12:00";
}
function identity({ target }: Suggestion) {
  return target.kind === "vendor_meeting"
    ? "meet:" + target.vendor_id
    : "intro:" + [target.vendor_id, target.peer.id].sort().join(":");
}
function suggestionMove(suggestion: Suggestion): VendorMove {
  return {
    kind: "vendor",
    id: identity(suggestion),
    suggestion,
    title: suggestion.people.map((p) => p.name).join(" + "),
    record: null,
    category: "slot" in suggestion ? "Set a meeting" : "Make an introduction",
    status: undefined,
    filter: "tasks",
    group: "Today",
    due: null,
  };
}
function noticeMove(notice: HomeDocNotice): HomeMove {
  return {
    kind: "vendor_notice",
    notice,
    id: "notice:" + notice.turn_id,
    title: homeDocHeadings[notice.state],
    record: null,
    category: "Doc",
    status: undefined,
    filter: "tasks",
    group: "Today",
    due: null,
  };
}
const items = <T,>(page: FocusPage<T>) => ("items" in page ? page.items : []);
const next = <T,>(page: FocusPage<T>) => ("next" in page ? page.next : null);
function followUpGroup(move: QueueMove) {
  if (move.kind === "warm_reply") return "marketing";
  if (move.kind !== "item") return;
  const item = move.item;
  if (item.deal_id || item.display_deal || tileOf(item) === "waiting" || item.hold_until || item.snoozed_until) return;
  if (item.taskCategory === "Marketing") return "marketing";
  if (item.taskCategory !== "Vendor Hunt" && item.taskCategory !== "Vendor Nurture") return;
  if (move.filter === "email") return "reviews";
  if (item.action_id) return move.group === "Overdue" ? "overdue" : "steps";
}
function followUps(moves: readonly QueueMove[], read: Active) {
  const mail = new Set<string>();
  const occupied = new Set(read.quiet_excluded);
  const rows: Record<NonNullable<ReturnType<typeof followUpGroup>>, QueueMove[]> = {
    overdue: [],
    reviews: [],
    steps: [],
    marketing: [],
  };
  for (const move of moves) {
    const group = followUpGroup(move);
    if (!group) continue;
    rows[group].push(move);
    if (group === "marketing" || move.kind !== "item" || !move.item.vendor_party_id) continue;
    occupied.add(move.item.vendor_party_id);
    if (group === "reviews") mail.add(move.item.vendor_party_id);
  }
  const { overdue, reviews, steps, marketing } = rows;
  const meetings = items(read.meetings).filter(({ target }) => !mail.has(target.vendor_id));
  for (const { target } of meetings) occupied.add(target.vendor_id);
  const quiet = moves.filter(
    (move) => move.kind === "quiet" && move.quiet.subject_type === "vendor" && !occupied.has(move.quiet.party_id),
  );
  const work = [...overdue, ...reviews, ...steps, ...quiet];
  return { meetings, work, marketing };
}
function project(moves: readonly QueueMove[], read: Active, depth: number) {
  const { meetings, work, marketing } = followUps(moves, read);
  const seen = new Set<string>();
  function notifications(bucket: "meetings" | "intros") {
    return read.notifications[bucket].flatMap((notice) => {
      if (seen.has(notice.turn_id)) return [];
      seen.add(notice.turn_id);
      return [
        moves.find((m) => m.kind === "item" && m.item.doc_note?.turn_id === notice.turn_id) ?? noticeMove(notice),
      ];
    });
  }
  const limit = depth * 5;
  const groups = [
    { name: "Set meetings", rows: [...notifications("meetings"), ...meetings.map(suggestionMove)] },
    { name: "Make introductions", rows: [...notifications("intros"), ...items(read.intros).map(suggestionMove)] },
    { name: "Vendor follow-ups + Marketing", rows: [...work.slice(0, limit), ...marketing] },
  ];
  return {
    groups,
    rows: groups.flatMap((g) => g.rows),
    more: !!next(read.meetings) || !!next(read.intros) || work.length > limit,
  };
}

function append<T extends Suggestion>(before: FocusPage<T>, after: FocusPage<T>): FocusPage<T> {
  if (!next(before)) return before;
  if ("unavailable" in after) return after;
  return {
    items: [...new Map([...items(before), ...after.items].map((row) => [identity(row), row])).values()],
    next: after.next,
  };
}
async function readPage(entry: "auto" | "manual", signal: AbortSignal, prior?: Active): Promise<VendorFocusRead> {
  const params = new URLSearchParams({ entry });
  if (prior) {
    const m = next(prior.meetings),
      i = next(prior.intros);
    if (!m && !i) return prior;
    if (m) params.set("meetings_after", m);
    if (i) params.set("intros_after", i);
  }
  const res = await request(base + "?" + params, { signal });
  if (!res.ok) throw Error("Unavailable");
  const data = vendorFocusRead.parse(await res.json());
  if (!prior || !data.active || prior.day !== data.day) return data;
  return { ...data, meetings: append(prior.meetings, data.meetings), intros: append(prior.intros, data.intros) };
}

type LoadMode = "manual" | "auto" | "refresh" | "more";
async function readVisit(mode: LoadMode, signal: AbortSignal, depth: number, read?: Active) {
  let fresh = await readPage(mode === "auto" ? "auto" : "manual", signal, mode === "more" ? read : undefined);
  // eslint-disable-next-line no-restricted-syntax -- One read per previously requested page, only while a cursor remains.
  for (let n = 1; mode === "refresh" && n < depth && fresh.active && (next(fresh.meetings) || next(fresh.intros)); n++)
    fresh = await readPage("manual", signal, fresh);
  return fresh;
}
async function getDraft({ target }: Suggestion) {
  const res = await request(base + "/draft?" + new URLSearchParams({ target: JSON.stringify(target) }), {});
  if (!res.ok) throw Error("Draft unavailable");
  const draft = draftSchema.parse(await res.json());
  const expected = target.kind === "vendor_meeting" ? [target.contact_id] : [target.contact_id, target.peer.contact_id];
  if (draft.to.length !== expected.length || draft.to.some((to, i) => to.contact_id !== expected[i]))
    throw Error("Recipients changed");
  return draft;
}

const stamp = z.object({ day: z.string(), action: z.string() });
async function post(choice: Choice) {
  try {
    const response = await request(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(choice),
    });
    if (response.status >= 400 && response.status < 500) return "refused";
    if (response.ok) {
      const receipt = stamp.parse(await response.json());
      if (receipt.day === choice.day && receipt.action === choice.action) return "saved";
    }
  } catch {
    return "unknown";
  }
  return "unknown";
}

const timerKey = "doctorcre:vendor-timer";
const pendingKey = "doctorcre:vendor-choice";
const dispositionSchema = z.strictObject({
  idempotency_key: z.uuid(),
  day: z.iso.date(),
  action: z.enum(["exit", "wrap"]),
});
const pendingSchema = z.object({ actor: z.string(), choice: dispositionSchema });
const timerSchema = z.object({ actor: z.string(), day: z.string(), end: z.number() });
function stored<T>(key: string, schema: z.ZodType<T>) {
  try {
    return schema.safeParse(JSON.parse(sessionStorage.getItem(key) ?? "null")).data;
  } catch (error) {
    reportAppFailure("Could not read the Tuesday session", error);
    return undefined;
  }
}
function store(key: string, value?: object) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch (error) {
    reportAppFailure("Could not store the Tuesday session", error);
  }
}
export function clearVendorSession() {
  store(timerKey);
  store(pendingKey);
}
type Review = { move: VendorMove; draft: FocusDraft; day: string };
type Visit = { read: Active; depth: number };
type Input = {
  actor: string | null;
  now: number;
  updated: number;
  blocked: boolean;
  direct: boolean;
  announce: (text: string, error?: boolean) => void;
  switchView: () => void;
};

export function useVendorFocus({ actor, now, updated, blocked, direct, announce, switchView }: Input) {
  const [visit, setVisit] = useState<Visit>();
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState(() => stored(pendingKey, pendingSchema));
  const [uncertain, setUncertain] = useState<ItemChoice>();
  const [choosing, setChoosing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const saving = choosing || leaving;
  const [error, setError] = useState("");
  const [timer, setTimer] = useState(() => stored(timerKey, timerSchema));
  const [, reconsider] = useState(0);
  const [offset, setOffset] = useState(0);
  const instant = now + offset;
  const day = centralWallTime(new Date(instant)).slice(0, 10);
  const pendingChoice = pending?.actor === actor ? pending.choice : undefined;
  const [left, setLeft] = useState<string>();
  const controller = useRef<AbortController | null>(null);
  const lastRead = useRef("");
  const revision = day + ":" + updated;
  const busy = useRef(blocked);
  busy.current = blocked;
  const safe = () =>
    !busy.current &&
    !document.documentElement.hasAttribute("data-doc-open") &&
    !document.querySelector("dialog[open], .home-focus :is(input,textarea):focus, .home-focus [data-dirty]");
  const read = visit?.read;
  const [remoteExit, setRemoteExit] = useState(false);
  function stop() {
    store(timerKey);
    setTimer(undefined);
  }
  function leave() {
    controller.current?.abort();
    setVisit(undefined);
    if (!document.querySelector(".home-focus [data-dirty]")) setReview(undefined);
    setRemoteExit(false);
    setLeft(day);
    setError("");
    stop();
    switchView();
  }
  useEffect(() => {
    if (!actor) return;
    const invalidate = () => {
      controller.current?.abort();
      clearVendorSession();
      setVisit(undefined);
      setReview(undefined);
      setTimer(undefined);
      setPending(undefined);
    };

    window.addEventListener("doctorcre-session-invalidated", invalidate);
    return () => {
      window.removeEventListener("doctorcre-session-invalidated", invalidate);
      controller.current?.abort();
    };
  }, [actor]);
  useEffect(() => {
    if (timer && (timer.actor !== actor || timer.day !== day)) {
      store(timerKey);
      setTimer(undefined);
    }
    if (pending && !pendingChoice) {
      store(pendingKey);
      setPending(undefined);
    }
  }, [timer, actor, day, pending, pendingChoice]);
  async function load(mode: LoadMode) {
    if (!actor) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const depth = mode === "more" ? (visit?.depth ?? 1) + 1 : (visit?.depth ?? 1);
    lastRead.current = revision;
    setError("");
    try {
      const fresh = await readVisit(mode, current.signal, depth, read);
      if (current.signal.aborted) return;
      if (fresh !== read) setOffset(Date.parse(fresh.now) - Date.now());
      if (!fresh.active) {
        setLeft(fresh.day);
        return;
      }
      if (mode === "auto" && !safe()) {
        lastRead.current = "";
        return;
      }
      if (read && read.day !== fresh.day) {
        setRemoteExit(true);
        return;
      }
      if (read && fresh.disposition !== read.disposition && fresh.disposition) setRemoteExit(true);
      if (!read) {
        if (review && review.day !== fresh.day) setReview(undefined);
        switchView();
      }
      setVisit({ read: fresh, depth });
      return fresh;
    } catch {
      if (!current.signal.aborted) setError("Two for Tuesdays unavailable.");
    }
  }
  const inWindow = actor && !read && automatic(new Date(instant));
  const dueToLeave = !!read && (read.day !== day || remoteExit);
  const dueToEnter = !read && !direct && left !== day && !pendingChoice && inWindow && revision !== lastRead.current;
  useEffect(() => {
    if (!actor || blocked || (!dueToEnter && !dueToLeave)) return;
    function idle() {
      reconsider((n) => n + 1);
    }
    document.addEventListener("focusout", idle);
    return () => document.removeEventListener("focusout", idle);
  }, [actor, blocked, dueToEnter, dueToLeave]);
  useEffect(() => {
    if (!actor || !updated || saving) return;
    if (read && dueToLeave) {
      if (!safe()) return;
      leave();
      if (read.day !== day) setLeft(undefined);
      setReview(undefined);
      return;
    }
    if (revision === lastRead.current) return;
    if (read) void load("refresh");
    else if (dueToEnter && safe()) void load("auto");
  });
  async function disposition(choice: Disposition) {
    if (!actor) return;
    const attempt = { actor, choice };
    setPending(attempt);
    store(pendingKey, attempt);
    setLeaving(true);
    const result = await post(choice);
    setLeaving(false);
    const latest = stored(pendingKey, pendingSchema);
    if (latest && latest.choice.idempotency_key !== choice.idempotency_key) return;
    if (result === "unknown") return;
    store(pendingKey);
    setPending(undefined);
    if (result === "refused") {
      announce("Couldn’t save this choice.", true);
      return;
    }
    setLeft(choice.day);
    if (choice.action === "wrap") {
      try {
        const fresh = await readPage("manual", new AbortController().signal);
        announce(
          "Two for Tuesdays wrapped" +
            (fresh.active && fresh.day === choice.day ? " · " + totals(fresh.progress).join(" · ") : ""),
        );
      } catch {
        announce("Two for Tuesdays wrapped. Refresh unavailable.");
      }
    }
  }
  function exit(action: "exit" | "wrap") {
    if (!read) return;
    leave();
    void disposition({ idempotency_key: crypto.randomUUID(), day: read.day, action });
  }
  async function save(choice: ItemChoice) {
    setChoosing(true);
    const current = controller.current;
    const result = await post(choice);
    setChoosing(false);
    setUncertain(result === "unknown" ? choice : undefined);
    if (result === "unknown") return;
    if (result === "refused") {
      announce("This work changed. Review current facts.", true);
      return;
    }
    if (!read || current?.signal.aborted) return;
    retire(choice.target);
    void load("refresh");
  }
  function retire(target: ItemChoice["target"]) {
    setReview((current) =>
      current && homeDocTargetKey(current.move.suggestion.target) !== homeDocTargetKey(target) ? current : undefined,
    );
    setVisit((current) => {
      if (!current) return;
      const data = current.read;
      const keep = (s: Suggestion) => homeDocTargetKey(s.target) !== homeDocTargetKey(target);
      const meetings =
        "items" in data.meetings ? { ...data.meetings, items: data.meetings.items.filter(keep) } : data.meetings;
      const intros = "items" in data.intros ? { ...data.intros, items: data.intros.items.filter(keep) } : data.intros;
      return {
        ...current,
        read: {
          ...data,
          meetings,
          intros,
          quiet_excluded: target.kind === "quiet" ? [...data.quiet_excluded, target.party_id] : data.quiet_excluded,
        },
      };
    });
  }
  function choose(intent: Intent) {
    if (read && !saving && !uncertain) void save({ ...intent, day: read.day, idempotency_key: crypto.randomUUID() });
  }
  const minutes = timer ? Math.max(0, Math.ceil((timer.end - instant) / 60000)) : null;
  const checkOutcome = saving
    ? null
    : pendingChoice
      ? () => disposition(pendingChoice)
      : uncertain
        ? () => save(uncertain)
        : null;
  return {
    visit,
    startable: isTuesday(new Date(instant)),
    review,
    setReview,
    choose,
    retire,
    saving,
    uncertain,
    exit,
    load,
    error,
    checkOutcome,
    pendingChoice,
    minutes,
    toggleTimer() {
      if (!actor) return;
      if (timer) {
        stop();
        return;
      }
      const value = { actor, day, end: instant + 7200000 };
      setTimer(value);
      store(timerKey, value);
    },
  };
}

type Focus = ReturnType<typeof useVendorFocus>;
function totals(progress: Active["progress"]) {
  return [`Meetings ${progress.meetings}/3`, `Intros ${progress.intros}/3`, `Follow-ups ${progress.follow_ups}/5`];
}
export function AllHome({ focus, urgent }: { focus: Focus; urgent: number | null }) {
  return (
    <button className="v2-btn v2-btn--secondary" type="button" onClick={() => focus.exit("exit")}>
      All Home
      {urgent !== 0 && (
        <span className="vendor-mail">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <rect x="1" y="3" width="14" height="10" rx="2" />
            <path d="m2 4 6 5 6-5" />
          </svg>
          {urgent ?? "Unavailable"}
          <span className="sr-only">
            {urgent === null ? " urgent deal email count" : urgent === 1 ? " urgent deal email" : " urgent deal emails"}
          </span>
        </span>
      )}
    </button>
  );
}
export function VendorBand({ focus, urgent }: { focus: Focus; urgent: number | null }) {
  const { visit, minutes } = focus;
  if (!visit) return null;
  return (
    <div className="vendor-band">
      <AllHome focus={focus} urgent={urgent} />
      <h2 tabIndex={-1}>{title}</h2>
      <div className="vendor-score">
        {totals(visit.read.progress).map((score, index) => (
          <span key={score}>
            {index > 0 && " · "}
            <span aria-hidden="true">{score}</span>
            <span className="sr-only">{score.replace("/", " out of ")}</span>
          </span>
        ))}
      </div>
      <div className="vendor-clock">
        {minutes !== null &&
          (minutes === 0 ? (
            <span role="status">Time's up</span>
          ) : (
            <span>
              {Math.floor(minutes / 60)}:{String(minutes % 60).padStart(2, "0")}
            </span>
          ))}
        <button className="v2-btn v2-btn--quiet" type="button" onClick={focus.toggleTimer}>
          {minutes === null ? "Start 2-hour timer" : "Stop timer"}
        </button>
      </div>
      <button className="v2-btn v2-btn--secondary" type="button" onClick={() => focus.exit("wrap")}>
        Wrap {title}
      </button>
    </div>
  );
}
const sources = ["Posts", "Guidance", "Ads"] as const;
function MarketingRow({ source, actor, week }: { source: (typeof sources)[number]; actor: string; week: string }) {
  const query = useQuery({
    queryKey: ["home-marketing", actor, week, source],
    queryFn: async ({ signal }) => {
      const { marketingReviews } = await import("../marketing-brain.tsx");
      return marketingReviews[source](week, signal);
    },
    gcTime: 60_000,
  });
  if (query.isError)
    return (
      <div className="vendor-error">
        <span>{source} unavailable</span>
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => void query.refetch()}>
          Retry
        </button>
      </div>
    );
  if (query.isPending) return <span className="sr-only">Checking {source}</span>;
  const data = query.data;
  if (!data.count) return null;
  return (
    <a className="v2-row vendor-link" href={data.href}>
      Review {source.toLowerCase()} ({data.count}){"reason" in data && data.reason ? " · " + data.reason : ""}
    </a>
  );
}
export function VendorQueue({
  actor,
  focus,
  groups,
  more,
  renderMove,
  extra,
  unavailable,
}: {
  actor: string;
  focus: Focus;
  groups: ReturnType<typeof project>["groups"];
  more: boolean;
  renderMove: (move: QueueMove) => ReactNode;
  extra: ReactNode;
  unavailable: boolean;
}) {
  const read = focus.visit?.read;
  if (!read) return null;
  return (
    <div className="home-move-list vendor-list">
      {["unavailable" in read.meetings && "Meetings", "unavailable" in read.intros && "Introductions"].map(
        (label) =>
          label && (
            <div key={label} className="vendor-error">
              <span>{label} unavailable</span>
              <button type="button" className="v2-btn v2-btn--quiet" onClick={() => void focus.load("refresh")}>
                Retry
              </button>
            </div>
          ),
      )}
      {groups.map(({ name, rows }, index) =>
        rows.length || index === 2 ? (
          <section key={name} aria-label={name} className="home-move-group">
            <h3 className="home-group-heading">{name}</h3>
            {rows.map(renderMove)}
            {index === 2 && (
              <>
                {extra}
                {sources.map((source) => (
                  <MarketingRow key={source} source={source} actor={actor} week={dashboardWeek(read.day)} />
                ))}
              </>
            )}
          </section>
        ) : null,
      )}
      {more && (
        <button type="button" className="v2-btn v2-btn--secondary" onClick={() => void focus.load("more")}>
          + More vendors
        </button>
      )}
      {!unavailable && !focus.error && !more && (
        <p className="home-read-message vendor-empty">No more work for today</p>
      )}
    </div>
  );
}
const shortDate = (day: string) =>
  new Date(day).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
function Collision({ other }: FocusMeeting) {
  if (!other) return null;
  return (
    <p className="vendor-other">
      {other.kind === "unavailable"
        ? "Other calendar unavailable"
        : other.kind === "met"
          ? "Other partner met on " + shortDate(other.day)
          : "Other partner meets " +
            new Date(other.day).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })}
    </p>
  );
}
function Evidence({ suggestion }: { suggestion: Suggestion }) {
  if ("slot" in suggestion) {
    const { why, slot } = suggestion;
    return (
      <>
        <p>
          {suggestion.people[0].contact_name} ·{" "}
          {why.reason === "want_to_meet"
            ? "Want to meet"
            : why.reason === "opportunity"
              ? "Active deal"
              : "Due for a check-in"}
        </p>
        <p>
          {why.relationship_level === null ? "Unrated" : "Level " + why.relationship_level} ·{" "}
          {why.last_contact
            ? "Last " + why.last_contact.kind + " on " + shortDate(why.last_contact.on)
            : "No contact recorded"}
        </p>
        <p>
          {slot
            ? new Date(slot.start).toLocaleString("en-US", {
                timeZone: "America/Chicago",
                weekday: "long",
                hour: "numeric",
                minute: "2-digit",
              }) +
              " · " +
              slot.meal
            : "Wednesday or Thursday for coffee or lunch?"}
        </p>
      </>
    );
  }
  const { why } = suggestion;
  return (
    <>
      <h3>Why this intro</h3>
      {why.kind === "client" ? (
        <>
          <p>
            {why.phase} · {why.need}
          </p>
          <p>
            {why.service.label} · {why.market.name}
          </p>
        </>
      ) : (
        <>
          <p>
            {why.services.map((s) => s.label).join(" and ")} · Both serve {why.territory.name}
          </p>
          {why.both_refer && <p>Both refer business</p>}
        </>
      )}
    </>
  );
}
function VendorObjective({
  move,
  focus,
  note,
  phone,
  close,
  locked,
  request,
  banner,
}: {
  move: VendorMove;
  focus: Focus;
  note: MoveNote | undefined;
  phone: boolean;
  close: () => void;
  locked: boolean;
  request: DocLinkRequest | undefined;
  banner: ReactNode;
}) {
  const { suggestion } = move;
  const { target } = suggestion;
  const { review } = focus;
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const disabled = locked || loading || focus.saving || !!focus.uncertain;
  const direction = focus.visit?.read.directions.find((d) => homeDocTargetKey(d.target) === homeDocTargetKey(target));
  async function draft() {
    setLoading(true);
    setFailed(false);
    try {
      const draft = await getDraft(suggestion);
      if (mounted.current && focus.visit) focus.setReview({ move, draft, day: focus.visit.read.day });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <MoveFocus
      move={move}
      phone={phone}
      close={close}
      locked={locked}
      request={request}
      record={{ facts: [] }}
      note={note}
      actions={
        <div className="vendor-actions">
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            disabled={disabled}
            onClick={() => focus.choose({ action: "skip", target })}
          >
            Skip for now
          </button>
          {target.kind === "vendor_intro" && (
            <button
              type="button"
              className="v2-btn v2-btn--quiet"
              disabled={disabled}
              onClick={() => focus.choose({ action: "not_fit", target })}
            >
              Not a fit
            </button>
          )}
          {review && (
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={disabled}
              onClick={() =>
                focus.choose(
                  target.kind === "vendor_meeting" ? { action: "invited", target } : { action: "introduced", target },
                )
              }
            >
              {target.kind === "vendor_meeting" ? "I sent the invite" : "I made the intro"}
            </button>
          )}
        </div>
      }
    >
      {banner}
      <div className="vendor-objective">
        {"slot" in suggestion && <Collision {...suggestion} />}
        {direction && (
          <p>
            <strong>Your direction</strong> · {direction.text}
          </p>
        )}
        {review ? (
          <DraftFields
            recipients={review.draft.to}
            initial={review.draft}
            review={{
              source: JSON.stringify([review.day, move.id]),
              recheck: async () => JSON.stringify(await getDraft(suggestion)) === JSON.stringify(review.draft),
              refresh: async () => {
                const fresh = await focus.load("refresh");
                if (!fresh || !mounted.current) return false;
                const rows = [...items(fresh.meetings), ...items(fresh.intros)];
                if (!rows.some((row) => identity(row) === move.id)) return false;
                focus.setReview(undefined);
                return true;
              },
            }}
          />
        ) : (
          <>
            <Evidence suggestion={suggestion} />
            <button type="button" className="v2-btn v2-btn--primary" disabled={disabled} onClick={draft}>
              {target.kind === "vendor_meeting" ? "Draft meeting invite" : "Draft warm intro"}
            </button>
            {failed && <p role="alert">Draft unavailable. Review current facts.</p>}
          </>
        )}
        <div className="vendor-links">
          {suggestion.source_links.map(({ href, label }) => (
            <a key={href} className="v2-btn v2-btn--quiet" href={href}>
              Open {href.startsWith("/deals") ? "deal" : "vendor"} · {label}
            </a>
          ))}
        </div>
      </div>
    </MoveFocus>
  );
}
export const tuesday = { title, automatic, project, objective: VendorObjective };
export function QuietReport({ move, focus, locked }: { move: QueueMove; focus: Focus; locked: boolean }) {
  const target = moveNoteTarget(move);
  if (target?.kind !== "quiet" || target.subject_type !== "vendor") return null;
  return (
    <button
      type="button"
      className="v2-btn v2-btn--secondary"
      disabled={locked || focus.saving || !!focus.uncertain}
      onClick={() => focus.choose({ action: "followed_up", target: { ...target, subject_type: "vendor" } })}
    >
      I followed up
    </button>
  );
}
