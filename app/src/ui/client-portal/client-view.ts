import { portalElement as el, requestStatus } from "./requests.ts";
import { defineSection, fields, list, portalRequest, readSharing, type SharingState, text } from "./sharing.ts";

/** Everything the client's portal holds for this deal, read through the partners' portal reads. */
type ClientViewState = {
  website: { deal: string; url: string } | null;
  sharing: SharingState | null;
  requests: { label: string; due: string; state: string; contact: string }[] | null;
  tours: { day: string; stops: { address: string; suite: string; time: string }[] }[] | null;
  messages: { author: string; broker: boolean; body: string }[] | null;
};

const sharedKinds: Record<string, string> = {
  deal_summary: "Progress",
  next_step: "Next step",
  critical_date: "Date",
  document_version: "Document",
  client_copy: "Client copy",
  property: "Property",
};

const section = (id: string, title: string, ...body: (Node | string)[]) =>
  el("section", { class: "deal-client-portal", "aria-labelledby": id }, el("h3", { id }, title), ...body);
const note = (message: string) => el("p", { class: "deal-client-portal-none" }, message);
const rows = (items: HTMLElement[]) => el("ul", { class: "deal-client-portal-list" }, ...items);
const column = (...sections: HTMLElement[]) => el("div", { class: "deal-client-portal-column" }, ...sections);
const unavailable = (what: string) => note(`Couldn’t load ${what}. Refresh the deal to try again.`);
const outbound = (href: string, label: string) =>
  el(
    "a",
    { href, target: "_blank", rel: "noreferrer" },
    label,
    el("span", { class: "sr-only" }, " (opens in a new tab)"),
  );
const directions = (address: string) => {
  const destination = encodeURIComponent(address);
  return el(
    "span",
    { class: "deal-client-portal-none" },
    outbound(`https://www.google.com/maps/dir/?api=1&destination=${destination}`, "Directions"),
    " · ",
    outbound(`https://maps.apple.com/?daddr=${destination}`, "Apple Maps"),
  );
};

/** The client's portal as the client reads it: the website, what was shared, requested files, tours and messages. */
export function clientViewNodes(view: ClientViewState) {
  const { website, sharing, requests, tours, messages } = view;
  const seenBy = sharing?.contacts.filter(({ enrolled }) => enrolled).map(({ name }) => name) ?? [];
  const shared = sharing?.shareable.filter((item) =>
    sharing.releases.some((release) => release.kind === item.kind && release.subject === item.subject),
  );
  const site = website
    ? el(
        "button",
        { class: "deal-client-portal-preview", type: "button", "data-open-client-website": website.deal },
        el("span", {}, website.url.replace(/^https:\/\//i, "").replace(/\/$/, "")),
        el("span", { "aria-hidden": "true" }, "↗"),
        el("span", { class: "sr-only" }, " (opens in a new tab)"),
      )
    : note("No website yet.");
  return [
    el(
      "p",
      { class: "deal-client-portal-audience" },
      sharing === null
        ? "Couldn’t load who sees the portal."
        : seenBy.length
          ? `Seen by ${seenBy.join(", ")}`
          : "No one is in the portal yet.",
    ),
    column(
      section("client-view-website", "Website", site),
      section(
        "client-view-shared",
        "Shared with you",
        !shared
          ? unavailable("what is shared")
          : shared.length
            ? rows(
                shared.map(({ kind, subject, label, due }) => {
                  const name = `${sharedKinds[kind] ?? "Item"}: ${label}${due ? ` · ${due}` : ""}`;
                  return el(
                    "li",
                    {},
                    kind === "document_version"
                      ? el("a", { href: `/api/engine/documents/${encodeURIComponent(subject)}` }, name)
                      : el("span", {}, name),
                  );
                }),
              )
            : note("Nothing shared yet."),
      ),
    ),
    column(
      section(
        "client-view-requests",
        "Documents we need",
        !requests
          ? unavailable("document requests")
          : requests.length
            ? rows(
                requests.map(({ label, due, state, contact }) =>
                  el(
                    "li",
                    {},
                    el("span", {}, label),
                    el(
                      "span",
                      { class: "deal-client-portal-none" },
                      `For ${contact} · ${due ? `Due ${due} · ` : ""}${requestStatus(state)}`,
                    ),
                  ),
                ),
              )
            : note("No documents requested."),
      ),
      section(
        "client-view-tours",
        "Tours",
        !tours
          ? unavailable("tours")
          : tours.length
            ? rows(
                tours.map(({ day, stops }) =>
                  el(
                    "li",
                    {},
                    el("span", {}, day),
                    el(
                      "ol",
                      { class: "deal-client-portal-stops" },
                      ...stops.map(({ address, suite, time }) =>
                        el(
                          "li",
                          {},
                          el("span", {}, [time, address, suite].filter(Boolean).join(" · ")),
                          address ? directions(address) : "",
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : note("No tours shared yet."),
      ),
      section(
        "client-view-messages",
        "Messages",
        !messages
          ? unavailable("messages")
          : messages.length
            ? el(
                "ol",
                { class: "deal-client-portal-list" },
                ...messages.map(({ author, broker, body }) =>
                  el(
                    "li",
                    {},
                    el("p", {}, el("strong", {}, author), broker ? " · Broker" : ""),
                    el("p", { class: "deal-client-portal-message" }, body),
                  ),
                ),
              )
            : note("No messages yet."),
      ),
    ),
  ];
}

/** A section whose read fails says so on its own; the rest of the portal still shows. */
function settled<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

type ClientViewReads = [sharing: SharingState | null, requests: unknown, tours: unknown, thread: unknown];

/** The latest released revision of each tour is the itinerary the client sees; drafts stay with the partners. */
function releasedTours(tours: unknown): NonNullable<ClientViewState["tours"]> {
  return list(fields(tours).tours).flatMap((tour) => {
    const released = list(tour.revisions).find((revision) => text(revision.release_id));
    if (!released) return [];
    const itinerary = fields(released.itinerary);
    return [
      {
        day: text(itinerary.date) || text(tour.planned_on),
        stops: list(itinerary.stops).map((stop) => ({
          address: text(stop.address),
          suite: text(stop.suite),
          time: text(stop.time),
        })),
      },
    ];
  });
}

export function clientViewState(
  deal: string,
  url: string,
  [sharing, requests, tours, thread]: ClientViewReads,
): ClientViewState {
  return {
    website: /^https:\/\/[^/]/i.test(url) ? { deal, url } : null,
    sharing,
    requests:
      requests === null
        ? null
        : list(fields(requests).requests).map((request) => ({
            label: text(request.label),
            due: text(request.due_on),
            state: text(request.state),
            contact: text(request.contact),
          })),
    tours: tours === null ? null : releasedTours(tours),
    messages:
      thread === null
        ? null
        : list(fields(thread).messages).map((message) => ({
            author: text(message.author),
            broker: message.author_kind === "broker",
            body: text(message.body),
          })),
  };
}

async function readClientView(deal: string, url: string): Promise<ClientViewState> {
  const reads = await Promise.allSettled([
    readSharing(deal),
    portalRequest(deal, "requests/list"),
    portalRequest(deal, "tours/list"),
    portalRequest(deal, "messages/thread"),
  ]);
  return clientViewState(deal, url, [settled(reads[0]), settled(reads[1]), settled(reads[2]), settled(reads[3])]);
}

function mountClientView(host: HTMLElement, deal: string) {
  host.replaceChildren(el("p", { role: "status" }, "Loading the client’s portal…"));
  void readClientView(deal, host.dataset.url ?? "").then((view) => host.replaceChildren(...clientViewNodes(view)));
}

defineSection("deal-client-portal-client-view", mountClientView);
