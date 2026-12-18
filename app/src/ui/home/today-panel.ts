import type { HomeTodayMeetings } from "../../../../shared/calendar.ts";
import { reportAppFailure } from "../failure-report.ts";
import { readDashboardGroups } from "./dashboard-read";

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const instant = (value: unknown): value is string => text(value) && Number.isFinite(Date.parse(value));
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function unavailableReason(section: unknown, fallback: string) {
  return object(section) && section.state === "unavailable" && text(section.reason) ? section.reason : fallback;
}

function localHref(value: unknown) {
  const base = "https://doctorcre.invalid";
  return typeof value === "string" && /^\/[a-z]/.test(value) && URL.parse(value, base)?.origin === base ? value : null;
}

type MeetingSection = HomeTodayMeetings["meetings"];
type Meeting = Record<string, unknown> & Pick<MeetingSection["items"][number], "title" | "start" | "end">;
const availableStates: readonly string[] = ["ready", "empty", "partial"] satisfies Exclude<
  MeetingSection["state"],
  "unavailable"
>[];
function meeting(value: unknown): value is Meeting {
  return object(value) && text(value.title) && instant(value.start) && instant(value.end);
}

function readMeetings(section: unknown) {
  if (
    !object(section) ||
    !availableStates.includes(String(section.state)) ||
    !Array.isArray(section.items) ||
    !section.items.every(meeting)
  )
    return null;
  return { items: section.items, follow_up_reviews: section.follow_up_reviews };
}

type Reminder = Record<string, unknown> & {
  kind: "step" | "call_follow_up";
  title: string;
  owner: string;
  due_on: string;
  deal_ended?: true;
};
type Partner = { slug: string; name: string };
function partner(value: unknown): value is Partner {
  return object(value) && text(value.slug) && text(value.name);
}
const firstName = ({ name }: Partner) => name.trim().replace(/\s.*/s, "");

const sibling = (path: string) => import(new URL(path, import.meta.url).href);

export async function mountHomeTodayPanel(
  rail: HTMLElement,
  readDeals: (signal: AbortSignal) => Promise<unknown[]>,
  { hideEndedDealReminders = false }: { hideEndedDealReminders?: boolean },
) {
  const [transport, dates, clock, reviews]: [
    {
      readWithDeadline<T>(read: (signal: AbortSignal) => Promise<T>, options: { signal: AbortSignal }): Promise<T>;
      sessionFetch(path: string, init: RequestInit): Promise<Response>;
    },
    { isCalendarDay(value: unknown): value is string; shortDay(value: string, today: string): string },
    { meetingTime(value: string, zone: string, options?: { date?: boolean }): string },
    {
      mountHomeMeetingReviews(options: { document: Document; host: HTMLElement; engine: true }): {
        update(view: { actor?: string | null; calendar?: unknown; deals?: unknown[] | null }): void;
        dispose(): void;
      };
    },
  ] = await Promise.all([
    Promise.all([import("../js/current-read.ts"), sibling("./ui-private-session.generated.js")]).then(
      ([read, session]) => ({
        readWithDeadline: read.readWithDeadline,
        sessionFetch: session.sessionFetch,
      }),
    ),
    sibling("./ui-calendar-model.generated.js"),
    sibling("./ui-business-date.generated.js"),
    sibling("./ui-home-meeting-reviews.generated.js"),
  ]);
  const document = rail.ownerDocument;
  function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attributes: Record<string, string>,
    ...children: (Node | string)[]
  ) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  }
  const central = (value: string, date = false) => clock.meetingTime(value, "America/Chicago", { date });
  const status = (message: string) => element("p", { class: "app-layout-empty" }, message);
  function meetingRow(item: Meeting) {
    const deal = localHref(item.open_url);
    const matches = Array.isArray(item.possible_deals) ? item.possible_deals.filter(object) : [];
    const related = deal
      ? [element("a", { href: deal }, "Open deal")]
      : matches.flatMap((match) => {
          const href = localHref(match.open_url);
          return href && text(match.name) ? [element("a", { href }, match.name)] : [];
        });
    const attendees = (Array.isArray(item.attendees) ? item.attendees.filter(object) : [])
      .map((person) => (text(person.name) ? person.name : person.email))
      .filter(text);
    const warning = item.schedule_conflict
      ? "Overlapping meetings. Check Outlook."
      : item.time_changed
        ? "Time changed. Check Outlook."
        : "";
    const summary = element(
      "summary",
      {},
      element("strong", {}, item.title),
      "\n        ",
      element(
        "time",
        { datetime: item.start },
        item.all_day ? "All day" : `${central(item.start, true)} to ${central(item.end)}`,
      ),
      "\n        ",
      ...(text(item.context_label) ? [element("span", {}, item.context_label)] : []),
      "\n      ",
    );
    return element(
      "details",
      { class: "calendar-panel-meeting app-layout-item" },
      "\n      ",
      summary,
      "\n      ",
      element("small", {}, attendees.length ? `Attendees: ${attendees.join(", ")}` : "No attendees listed."),
      "\n      ",
      ...(text(item.location) ? [element("small", {}, item.location)] : []),
      "\n      ",
      ...(warning ? [element("small", {}, warning)] : []),
      "\n      ",
      ...related,
      "\n    ",
    );
  }

  const schedule = rail.querySelector("#appScheduleSlot");
  const reviewHost = rail.querySelector<HTMLElement>("#appMeetingReviews");
  const late = rail.querySelector("#appTodayNeeds");
  const lateGroup = rail.querySelector<HTMLElement>("#appTodayLate");
  const upcoming = rail.querySelector("#appTodayNext");
  const owners = rail.querySelector<HTMLElement>("#appTodayOwners");
  const retry = rail.querySelector<HTMLButtonElement>("#appTodayRetry");
  if (!schedule || !reviewHost || !late || !lateGroup || !upcoming || !owners || !retry)
    throw Error("Missing Today panel");

  const meetingReviews = reviews.mountHomeMeetingReviews({
    document: rail.ownerDocument,
    host: reviewHost,
    engine: true,
  });
  owners.setAttribute("role", "group");
  owners.setAttribute("aria-label", "Reminders for");
  let scope = "all";
  const paintOwnerSelection = () => {
    for (const button of owners.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.value === scope));
    }
  };

  type DatedReminders = { today: string; partners: Partner[]; late: Reminder[]; upcoming: Reminder[] };
  let data: DatedReminders | null = null;
  let revision = 0;
  let homeCards = new Set<string>();
  const skeletons = new Map(
    [schedule, upcoming].map((slot) => [slot, Array.from(slot.childNodes, (node) => node.cloneNode(true))]),
  );
  const rendered = new Map<Element, Node>();
  const paint = (slot: Element, ...nodes: Node[]) => {
    const content = document.createDocumentFragment();
    content.append(...nodes);
    content.normalize();
    if (content.isEqualNode(rendered.get(slot) ?? null)) return;
    rendered.set(slot, content.cloneNode(true));
    slot.replaceChildren(content);
  };
  // The two loading slots: null restores the initial skeleton and marks the slot busy.
  const fill = (slot: Element, nodes: Node[] | null) => {
    slot.setAttribute("aria-busy", String(nodes === null));
    paint(slot, ...(nodes ?? skeletons.get(slot)?.map((node) => node.cloneNode(true)) ?? []));
  };
  // A null message means the reminders are still loading.
  const renderReminders = (message: string | null) => {
    const name = new Map(data?.partners.map((p) => [p.slug, firstName(p)]));
    const rows = (items: Reminder[], today: string) =>
      items
        .filter((item) => scope === "all" || item.owner === scope)
        .filter((item) => !hideEndedDealReminders || item.deal_ended !== true)
        .map((item) => {
          const destination =
            text(item.home_item_id) && homeCards.has(item.home_item_id)
              ? `/?card=${encodeURIComponent(item.home_item_id)}`
              : localHref(item.open_url);
          const timing = text(item.late_label) ? item.late_label : dates.shortDay(item.due_on, today);
          const detail = [item.context_label, name.get(item.owner), timing].filter(text).join(" · ");
          const row = element(
            destination ? "a" : "div",
            { class: "app-layout-item" },
            element("strong", {}, item.title),
            ...(text(item.why) ? [element("span", {}, item.why)] : []),
            element("span", {}, detail),
          );
          if (destination) row.setAttribute("href", destination);
          return row;
        });
    const lateRows = data ? rows(data.late, data.today) : [];
    lateGroup.hidden = !lateRows.length;
    paint(late, ...lateRows);
    const upcomingRows = data ? rows(data.upcoming, data.today) : [];
    const upcomingHeading = lateRows.length && upcomingRows.length ? [element("h4", {}, "Due today")] : [];
    const empty = data ? [status("No dated reminders.")] : message === null ? null : [status(message)];
    fill(upcoming, upcomingRows.length || lateRows.length ? [...upcomingHeading, ...upcomingRows] : empty);
  };
  owners.onclick = (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    scope = event.target.value;
    paintOwnerSelection();
    renderReminders("");
  };
  const clear = (state: "loading" | "offline" | "unavailable" = "unavailable") => {
    revision++;
    data = null;
    meetingReviews.update({});
    owners.hidden = true;
    retry.hidden = state === "loading";
    fill(
      schedule,
      state === "loading"
        ? null
        : [status(state === "offline" ? "Meetings unavailable while offline." : "Couldn't load meetings.")],
    );
    renderReminders(
      state === "loading"
        ? null
        : state === "offline"
          ? "Dated reminders unavailable while offline."
          : "Couldn't load dated reminders.",
    );
  };
  clear("loading");

  function reminders(answer: Record<string, unknown> & { today: string }): DatedReminders | null {
    const section = answer.reminders;
    const validRow = (value: unknown): value is Reminder =>
      object(value) &&
      (value.kind === "step" || value.kind === "call_follow_up") &&
      text(value.title) &&
      text(value.owner) &&
      dates.isCalendarDay(value.due_on) &&
      (!("deal_ended" in value) || value.deal_ended === true);
    if (
      !object(section) ||
      !["ready", "empty"].includes(String(section.state)) ||
      !Array.isArray(section.late) ||
      !section.late.every(validRow) ||
      !Array.isArray(section.upcoming) ||
      !section.upcoming.every(validRow)
    )
      return null;
    const partners = Array.isArray(answer.partners) ? answer.partners.filter(partner) : [];
    const outsideLeads = (item: Reminder) => !/^\/leads(?:\.html)?(?:[?#]|$)/.test(localHref(item.open_url) ?? "");
    return {
      today: answer.today,
      partners,
      late: section.late.filter(outsideLeads),
      upcoming: section.upcoming.filter(outsideLeads),
    };
  }

  return {
    clear,
    dispose() {
      meetingReviews.dispose();
    },
    async refresh(signal: AbortSignal) {
      const current = ++revision;
      let answer: unknown;
      try {
        answer = await transport.readWithDeadline(
          async (bounded) => {
            const response = await transport.sessionFetch("/api/engine/home/today", { signal: bounded });
            if (!response.ok) {
              await response.body?.cancel();
              return null;
            }
            return response.json();
          },
          { signal },
        );
      } catch (error) {
        if (!signal.aborted && current === revision) reportAppFailure("Could not read Home Today.", error);
      }
      if (signal.aborted || current !== revision) return false;
      if (
        !object(answer) ||
        answer.ok !== true ||
        answer.schema_version !== ("home-today.v1" satisfies HomeTodayMeetings["schema_version"]) ||
        !dates.isCalendarDay(answer.today)
      ) {
        clear();
        return false;
      }
      const calendar = readMeetings(answer.meetings);
      if (calendar) {
        fill(schedule, calendar.items.length ? calendar.items.map(meetingRow) : [status("No meetings today.")]);
      } else {
        fill(schedule, [status("Couldn't load meetings.")]);
      }
      const dated = reminders({ ...answer, today: answer.today });
      const groups =
        dated && [...dated.late, ...dated.upcoming].some((item) => text(item.home_item_id))
          ? await readDashboardGroups(signal).catch((error: unknown) => {
              if (!signal.aborted && current === revision) {
                reportAppFailure("Could not read Home cards for dated reminders.", error);
              }
              return null;
            })
          : null;
      if (signal.aborted || current !== revision) return false;
      homeCards = new Set(
        groups ? [...groups.reminders, ...groups.inbox, ...groups.waiting].map((card) => card.item_id) : [],
      );
      data = dated;
      const partners = data?.partners ?? [];
      if (!partners.some((p) => p.slug === scope)) scope = "all";
      const options = [{ slug: "all", label: "All" }, ...partners.map((p) => ({ slug: p.slug, label: firstName(p) }))];
      paint(owners, ...options.map((o) => element("button", { type: "button", value: o.slug }, o.label)));
      paintOwnerSelection();
      owners.hidden = !partners.length;
      renderReminders(unavailableReason(answer.reminders, "Couldn't load dated reminders."));
      retry.hidden = calendar !== null && data !== null;
      const actor = text(answer.viewer) ? answer.viewer : null;
      let deals: unknown[] | null = [];
      if (actor && Array.isArray(calendar?.follow_up_reviews) && calendar.follow_up_reviews.length) {
        deals = await transport.readWithDeadline(readDeals, { signal }).catch((error: unknown) => {
          if (!signal.aborted && current === revision) {
            reportAppFailure("Could not read deals for Today meeting review.", error);
          }
          return null;
        });
        if (signal.aborted || current !== revision) return false;
        if (!deals) retry.hidden = false;
      }
      meetingReviews.update({ actor, calendar, deals });
      return retry.hidden;
    },
  };
}
