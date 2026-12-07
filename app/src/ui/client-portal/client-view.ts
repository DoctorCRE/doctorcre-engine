import { portalElement as el, requestStatus } from "./requests.ts";
import { defineSection, fields, list, portalRequest, readSharing, type SharingState, text } from "./sharing.ts";

/** Everything the client's portal holds for this deal, read through the partners' portal reads. */
type ClientViewState = {
  website: { deal: string; url: string } | null;
  sharing: SharingState | null;
  requests: { label: string; due: string; state: string }[] | null;
  tours: { day: string; stops: { address: string; time: string }[] }[] | null;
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
                shared.map(({ kind, label, due }) =>
                  el("li", {}, el("span", {}, `${sharedKinds[kind] ?? "Item"}: ${label}${due ? ` · ${due}` : ""}`)),
                ),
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
                requests.map(({ label, due, state }) =>
                  el(
                    "li",
                    {},
                    el("span", {}, label),
                    el(
                      "span",
                      { class: "deal-client-portal-none" },
                      `${due ? `Due ${due} · ` : ""}${requestStatus(state)}`,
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
                      ...stops.map(({ address, time }) => el("li", {}, time ? `${time} · ${address}` : address)),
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

async function readClientView(deal: string, url: string): Promise<ClientViewState> {
  const reads = await Promise.allSettled([
    readSharing(deal),
    portalRequest(deal, "requests/list"),
    portalRequest(deal, "tours/list"),
    portalRequest(deal, "messages/thread"),
  ]);
  const [sharing, requests, tours, thread] = [
    settled(reads[0]),
    settled(reads[1]),
    settled(reads[2]),
    settled(reads[3]),
  ];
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
          })),
    tours:
      tours === null
        ? null
        : list(fields(tours).tours).map((tour) => ({
            day: text(tour.planned_on),
            stops: list(tour.stops).map((stop) => ({
              address: text(stop.address),
              time: text(stop.planned_start_time),
            })),
          })),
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

function mountClientView(host: HTMLElement, deal: string) {
  host.replaceChildren(el("p", { role: "status" }, "Loading the client’s portal…"));
  void readClientView(deal, host.dataset.url ?? "").then((view) => host.replaceChildren(...clientViewNodes(view)));
}

defineSection("deal-client-portal-client-view", mountClientView);
