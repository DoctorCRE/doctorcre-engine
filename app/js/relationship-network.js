import { dom } from "./ui-dom.generated.js";
import { BUSINESS_TIME_ZONE } from "./ui-business-date.generated.js";
import { partnerName } from "./ui-visual-system.generated.js";
import {
  dealCamps, drawCampBridges, drawLensWires, egoLens, LENS_CAP,
  mountIntroductionRequest, mountRelationshipKindFilter, mountRelationshipPane,
  nextTrail, nodeGlyph, playPivot, relationshipKind, renderLens, renderTeams, warmPaths,
} from "./ui-relationship-kind-filter.generated.js";
import { participants } from "./ui-relationship-shapes.generated.js";
import { mountLiveRefresh as subscribeLive } from "./ui-live-channel.generated.js";
import { icon, popover } from "./ui-primitives.generated.js";
import { mountLocalTicker } from './ui-visibility-poll.generated.js';
import { TOUCH_LAYOUT } from "./ui-touch-layout.generated.js";
import { resolveDealroomBoot } from "./ui-boot-mode.generated.js";
import {
  mountAutoRefresh,
  mountLiveRefresh,
  readWithDeadline,
  updatedLabel,
} from "./ui-auto-refresh.generated.js";
import {
  NODE_LABELS,
  nodeMeta,
  nodeKindLabel,
  validNetwork,
  filterNetwork,
  introductionSuggestions,
  introductionRouteLabel,
  indexConnections,
  directoryNodes,
  readableNetwork,
  shortSummary,
  closestFocus,
  dealTeam,
  peopleNetwork,
  teamDeals,
} from "./ui-relationship-network-model.generated.js";
import { stepOriginLabel } from "./ui-email-source-line.generated.js";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const VIEWS = ["map", "teams", "list", "referrals"];
const DRAWN_VIEWS = new Set(["map", "teams"]);
const KIND_ORDER = ["vendor", "client", "lead", "deal", "contact"];
const GROUP_LABELS = { vendor: "Vendors", client: "Clients", lead: "Leads", deal: "Deals", contact: "Contacts" };
const VENDOR_GROUP_LABELS = new Map([
  ["Architect", "Architects"], ["Attorney", "Attorneys"], ["Broker", "Brokers"],
  ["Contractor", "Contractors"], ["CPA", "CPAs"], ["General Contractor", "General Contractors"],
  ["Inspector", "Inspectors"], ["Landlord rep", "Landlord reps"], ["Lender", "Lenders"],
]);
const CENTRE_CHOICES = 50;
const relationshipDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const RECORD_PAGES = { deal: ["deals", "deal", "Open deal"], client: ["clients", "record", "Open client"], vendor: ["vendors", "record", "Open vendor"] };

const viewItem = (node) => node.dataset.node ?? node.dataset.cardKey ?? node.dataset.category;
const focusKey = (node, list) => {
  if (node.dataset.suggestion) return `suggestion:${node.dataset.suggestion}`;
  const base = viewItem(node);
  if (!base || !list) return base;
  const seen = list.slice(0, list.indexOf(node)).filter((other) => viewItem(other) === base).length;
  return seen ? `${base}#${seen}` : base;
};

/** Returns a function that puts focus back on the same item, or its nearest neighbour, after a repaint. */
function preserveRelationshipFocus(element, surface = element?.closest("[data-relationship-surface]")) {
  const items = () => [...surface?.querySelectorAll("[data-node],[data-card-key],[data-category]") ?? []];
  const before = items();
  const anchor = { key: element && focusKey(element, before), index: before.indexOf(element) };
  return () => {
    if (!surface || element?.isConnected) return;
    const remaining = items(), target = remaining[closestFocus(anchor, remaining.map((node) => focusKey(node, remaining)))];
    (target ?? surface.querySelector("h2"))?.focus({ preventScroll: true });
  };
}

function dated(iso, time) {
  return Number.isFinite(time) ? { iso: iso ?? "", text: relationshipDate.format(time) } : undefined;
}

function connectionView({ other, links }) {
  const introducersByLabel = new Map();
  for (const { label, introducer } of links) {
    if (!introducersByLabel.has(label)) introducersByLabel.set(label, new Set());
    if (introducer) introducersByLabel.get(label).add(introducer.name);
  }
  const labels = [...introducersByLabel]
    .map(([label, names]) => (names.size ? `${label} · via ${[...names].join(", ")}` : label))
    .join(" · ");
  const latest = links[0];
  const date = dated(latest.when, latest.time);
  return {
    id: other.id,
    name: other.name,
    meta: `${nodeKindLabel(other) ?? ""} · ${labels}`,
    date,
    evidence: links.map(({ id, summary, detail }) => {
      const excerpt = shortSummary(summary);
      const full = detail && detail.trim().replace(/\s+/g, " ") !== excerpt ? detail : undefined;
      return { id: id ?? "", excerpt, ...(full ? { detail: full } : {}) };
    }),
  };
}

/** The focused next step or note, when the record is the party it belongs to. */
function linkedView(snapshot, node) {
  const step = snapshot.focused_step;
  const activity = snapshot.focused_activity;
  if (step && node.id === `party:${step.party_id}` && typeof step.what === "string") {
    return { kind: "step", lead: step.status === "done" ? "Done" : "Next step", text: step.what, ...(stepOriginLabel(step) ? { origin: stepOriginLabel(step) } : {}) };
  }
  if (activity?.kind === "note" && node.id === `party:${activity.party_id}`) {
    return { kind: "note", text: String(activity.summary ?? ""), ...(activity.author_name ? { author: activity.author_name } : {}), date: dated(activity.occurred_at, Date.parse(activity.occurred_at)) };
  }
  return undefined;
}

/** What the pane shows for one record, read from the snapshot. */
function recordView(snapshot, node) {
  const refs = snapshot.referrals.find((r) => r.node_id === node.id);
  const page = Object.hasOwn(RECORD_PAGES, node.kind) && typeof node.record_id === "string" && node.record_id ? RECORD_PAGES[node.kind] : null;
  const names = (id) => snapshot.nodes.find((n) => n.id === id)?.name;
  const linked = linkedView(snapshot, node);
  const short = node.summary ? shortSummary(node.summary) : "";
  const closed = refs ? refs.won + refs.lost : 0;
  return {
    kind: nodeKindLabel(node) ?? "",
    name: node.name,
    ...(page ? { open: { href: `/${page[0]}?${page[1]}=${encodeURIComponent(node.record_id)}`, label: page[2] } } : {}),
    facts: [
      ["Territory", node.territory],
      ["Owner", node.owner && partnerName(node.owner)],
      ["Deals sent", refs && String(refs.deals)],
      ["Win rate", refs && refs.win_rate !== null && `${Math.round(refs.win_rate * 100)}% · Won ${refs.won} of ${closed} closed ${closed === 1 ? "deal" : "deals"}`],
    ].filter(([, value]) => value).map(([label, value]) => ({ label, value })),
    ...(linked ? { linked } : {}),
    hold: Boolean(node.contact_state && node.contact_state !== "active"),
    ...(short ? { summary: { short, ...(node.summary.trim().replace(/\s+/g, " ") !== short ? { full: node.summary } : {}) } } : {}),
    filedIntroductions: snapshot.can_request_introductions === false,
    offers: snapshot.can_request_introductions === false
      ? []
      : snapshot.suggestions.filter((s) => [s.from, s.to, s.via].includes(node.id))
          .map((s) => ({ id: s.id, route: [s.from, s.via, s.to].filter(Boolean).map(names).join(" → ") })),
    connections: (snapshot.connectionsByNode.get(node.id) ?? []).map(connectionView),
  };
}

function linkedEntryFromAddress(focus, step, activity) {
  if (!focus?.startsWith("party:")) return null;
  if (step && UUID.test(step)) return { step: step.toLowerCase() };
  if (activity && UUID.test(activity)) return { activity: activity.toLowerCase() };
  return null;
}

export function mountRelationshipNetwork({
  document,
  window,
  client,
  intervalMs,
}) {
  const builders = dom(document);
  const { el, svg, fragment } = builders;
  const $ = (id) => document.getElementById(id);
  const phone = window.matchMedia(TOUCH_LAYOUT);
  const wide = window.matchMedia("(min-width: 1280px)");
  const filterMenu = $("networkFilterMenu").content.firstElementChild.cloneNode(true);
  const field = (id) => filterMenu.querySelector(`#${id}`);
  const paneHost = $("networkPaneHost");
  const canvas = $("networkCanvas");
  const localEvents = new window.AbortController();
  const empty = message => el("p", { class: "rel-empty" }, message);
  // An introduction runs one way, so its legend line ends in the same filled arrowhead its wires draw.
  const introLegend = document.querySelector('.rel-legend .rel-line[data-edge="can_introduce"]');
  introLegend?.querySelector("path")?.setAttribute("d", "M1 6H17");
  introLegend?.append(svg("path", { class: "rel-line-head", d: "M23 6L16 2.5L16 9.5Z" }));
  const intro = mountIntroductionRequest({ document, client, validNetwork, onConfirmed: () => auto.refresh(), recoveryHost: $("networkNotice").parentElement });
  const detail = mountRelationshipPane({
    host: paneHost,
    onSelect: (id) => select(id),
    onClose: () => {
      paneOpen = false;
      paintChrome();
      highlight();
      // Focus left with the pane goes back to what opened it; focus a partner moved elsewhere stays put.
      if (document.activeElement === document.body || !document.activeElement) openerElement()?.focus({ preventScroll: true });
    },
    onReviewIntroduction: (id) => intro.open(snapshot, id),
    onConfirmFiledIntroduction: async (id, version) => {
      const result = await client.savePartnerRecordOnce(`/api/engine/relationships/mail-introductions/${encodeURIComponent(id)}/confirm`, "introduction_id", { version });
      if (result.ok) void auto.refresh();
      return result.ok;
    },
    onReadAgain: () => auto.refresh(),
  });
  let snapshot = null,
    epoch = 0,
    disposed = false,
    focus = null,
    category = null,
    opener = null,
    trail = [],
    expanded = { in: false, out: false },
    openPopover = null;
  const params = new URLSearchParams(window.location.search);
  const currentFilters = {
    q: params.get("q") || "",
    territory: params.get("territory") || "",
    vertical: params.get("vertical") || "",
    kind: relationshipKind(params.get("kind")),
    owner: params.get("owner") || "",
  };
  let view = VIEWS.includes(params.get("view")) ? params.get("view") : "map";
  let paneOpen = wide.matches && !phone.matches;
  field("networkSearch").value = currentFilters.q;
  focus = params.get("node");
  let teamDealId = params.get("deal");
  let linkedEntry = linkedEntryFromAddress(focus, params.get("step"), params.get("activity"));
  let openLinkedRecord = Boolean(focus);
  let linkedReview = params.get("review");
  $("networkPaneToggle").append(icon("pane"));
  $("networkFilter").prepend(icon("filter"));
  $("networkRefresh").append(icon("refresh"));
  const centreChevron = icon("chevron", 14);
  centreChevron.classList.add("rel-centre-chevron");
  $("networkCentre").append(centreChevron);

  const address = () => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries({
      ...currentFilters,
      view: view === "map" ? "" : view,
      node: focus || "",
      deal: view === "teams" ? teamDealId : "",
      step: linkedEntry?.step,
      activity: linkedEntry?.activity,
    })) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
  };
  /** A redraw replaces the map card or row that opened the pane, so the opener is found again by its record. */
  const openerElement = () => {
    if (!opener || opener.element.isConnected) return opener?.element;
    const nodes = [...(document.getElementById(opener.surface)?.querySelectorAll("[data-node]") ?? [])];
    if (opener.suggestion) {
      const offer = nodes.find((node) => node.dataset.suggestion === opener.suggestion);
      if (offer) return offer;
    }
    return nodes.find((node) => node.dataset.node === opener.node);
  };
  const mapNetwork = () => peopleNetwork(filterNetwork(snapshot, currentFilters));
  const mapCentre = ({ nodes }) => nodes.find((n) => n.id === focus) ?? nodes.find((n) => n.id === trail.at(-1));
  const focusedRecord = () => {
    const node = focus ? snapshot?.nodes.find((n) => n.id === focus) : null;
    return node ? recordView(snapshot, node) : null;
  };
  const showDetail = () => {
    const record = focusedRecord();
    if (record) detail.show(record, focus, { touch: phone.matches });
    else detail.close();
  };
  const collapseSides = () => { expanded = { in: false, out: false }; };
  const chosenDeal = (deals) => deals.find((deal) => deal.id === teamDealId) ?? deals[0] ?? null;
  const redrawWires = () => {
    const grid = canvas.querySelector(".rel-lens-grid, .rel-camps");
    if (!grid) return;
    if (grid.classList.contains("rel-lens-grid")) drawLensWires(svg, grid);
    else drawCampBridges(svg, grid);
  };
  const canvasResize = window.ResizeObserver ? new window.ResizeObserver(redrawWires) : null;
  let wireFrame = 0;
  canvas.addEventListener("scroll", () => {
    if (wireFrame) return;
    // eslint-disable-next-line no-restricted-syntax -- Scroll redraws wires only once per animation frame without network reads.
    wireFrame = window.requestAnimationFrame(() => {
      wireFrame = 0;
      redrawWires();
    });
  }, { capture: true, passive: true, signal: localEvents.signal });

  const selectedTableRow = (table, active) => {
    if (!active) return null;
    const rows = [...table.querySelectorAll("[data-node]")];
    if (opener?.element?.isConnected && table.contains(opener.element) && opener.element.dataset.node === active) {
      return opener.element;
    }
    if (opener?.suggestion && opener.node === active) {
      const offer = rows.find((row) => row.dataset.suggestion === opener.suggestion);
      if (offer) return offer;
    }
    return rows.find((row) => row.dataset.node === active && !row.classList.contains("rel-intro"))
      ?? rows.find((row) => row.dataset.node === active)
      ?? null;
  };

  const highlight = () => {
    const active = focus;
    const selectedSeat = [...canvas.querySelectorAll(".rel-seat > .rel-node")].find((node) => node.dataset.node === focus);
    const ties = new Set([...selectedSeat?.parentElement.querySelectorAll(".rel-tie") ?? []].map((tie) => tie.dataset.node));
    for (const node of document.querySelectorAll("#networkCanvas :is(.rel-node, .rel-lens-focus)")) {
      const current = Boolean(active) && node.dataset.node === active;
      node.classList.toggle("is-selected", current);
      if (node.matches(".rel-node")) node.classList.toggle("is-near", ties.has(node.dataset.node));
      if (current) node.setAttribute("aria-current", "true");
      else node.removeAttribute("aria-current");
    }
    for (const table of document.querySelectorAll(".rel-table")) {
      const chosen = selectedTableRow(table, active);
      for (const row of table.querySelectorAll("[data-node]")) {
        const current = row === chosen;
        row.classList.toggle("is-selected", current);
        if (current) row.setAttribute("aria-current", "true");
        else row.removeAttribute("aria-current");
      }
    }
    redrawWires();
  };

  const select = (id, trigger, { sheet = true } = {}) => {
    if (focus !== id) linkedEntry = null;
    focus = id;
    category = null;
    if (trigger) opener = { element: trigger, surface: trigger.closest("[data-relationship-surface]")?.id, node: id, suggestion: trigger.dataset.suggestion };
    address();
    if ((phone.matches && sheet) || (!phone.matches && trigger)) paneOpen = true;
    if (paneOpen && (!phone.matches || sheet)) showDetail();
    const centre = canvas.querySelector(".rel-lens-focus");
    if (view === "map" && centre?.dataset.node !== id && filterNetwork(snapshot, currentFilters).nodes.some((node) => node.id === id)) {
      render();
    } else {
      highlight();
      paintChrome();
    }
  };

  const renderTeamCanvas = (filtered) => {
    const deal = chosenDeal(teamDeals(filtered));
    const team = deal && dealTeam(filtered, deal.id);
    if (!team) return [empty("No deals with people on them"), ""];
    const camps = dealCamps(team, filtered, partnerName);
    const count = camps.reduce((total, camp) => total + camp.seats.length + Number(Boolean(camp.head)), 0);
    const summary = `${count} ${count === 1 ? "person" : "people"} on ${deal.name}`;
    return [renderTeams(builders, { ...team, camps, nodeMeta, ownerName: partnerName }), summary];
  };

  const renderPeopleCanvas = (filtered) => {
    const explicit = mapCentre(filtered);
    const network = peopleNetwork(filtered, explicit?.id);
    const lens = explicit && egoLens(network, explicit.id);
    if (!lens) return [empty("No matching relationships"), ""];
    const { centre } = lens;
    if (trail.at(-1) !== centre.id) {
      trail = [centre.id];
      collapseSides();
    }
    const nodes = new Map(filtered.nodes.map((node) => [node.id, node]));
    const rendered = renderLens(builders, {
      deals: (network.connectionsByNode.get(centre.id) ?? []).filter(({ other }) => other.kind === "deal" && !other.outcome).length,
      lens, paths: warmPaths(network, centre.id), trail: trail.map((id) => nodes.get(id)).filter(Boolean),
      focus, expanded, nodeMeta, ownerName: partnerName,
      outcomes: network.relationship_outcomes,
      outcomesOpen: Boolean(canvas.querySelector(".relationship-outcomes[open]")),
    });
    const connected = new Set(network.edges.flatMap(participants)).size;
    const summary = connected
      ? `${connected} connected records · ${network.edges.length} ${network.edges.length === 1 ? "relationship" : "relationships"}`
      : "No relationships among these records";
    return [rendered, summary];
  };

  const paintCanvas = (filtered) => {
    const browsing = view === "map" && !focus;
    const [rendered, summary] = browsing ? renderCategories(filtered)
      : view === "teams" ? renderTeamCanvas(filtered) : renderPeopleCanvas(filtered);
    canvas.classList.toggle("rel-browse", browsing);
    canvasResize?.disconnect();
    canvas.replaceChildren(rendered);
    $("networkSummary").textContent = summary;
    highlight();
    const grid = canvas.querySelector(".rel-lens-grid, .rel-camps");
    if (grid) canvasResize?.observe(grid);
  };

  const pivot = (id, trigger) => {
    const before = trigger.getBoundingClientRect();
    if (trail.at(-1) !== id) collapseSides();
    trail = nextTrail(trail, id);
    select(id, trigger, { sheet: false });
    const grid = canvas.querySelector(".rel-lens-grid");
    if (!grid) return;
    const centre = grid.querySelector(".rel-lens-focus");
    centre.focus({ preventScroll: true });
    if (phone.matches) centre.scrollIntoView({ block: "nearest" });
    playPivot(grid, before);
  };
  canvas.onclick = (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.category) {
      category = button.dataset.category;
      render();
      canvas.scrollTop = 0;
      canvas.querySelector("h3")?.focus();
    } else if (button.dataset.more) {
      const side = button.dataset.more;
      expanded[side] = true;
      paintCanvas(filterNetwork(snapshot, currentFilters));
      canvas.querySelectorAll(`[data-side="${side}"] .rel-node`)[LENS_CAP]?.focus();
    } else if (button.dataset.crumb || button.matches(".rel-lens-side .rel-node, .rel-path-node")) {
      pivot(button.dataset.crumb ?? button.dataset.node, button);
    } else if (button.dataset.node) {
      const browsing = canvas.classList.contains("rel-browse");
      select(button.dataset.node, button, { sheet: !browsing });
      if (browsing) {
        canvas.scrollTop = 0;
        $("networkCategoriesBack").scrollIntoView({ block: "start", behavior: "instant" });
        canvas.querySelector(".rel-lens-focus")?.focus({ preventScroll: true });
      }
    }
  };

  const row = (node, cells, { includeKind = false } = {}) => {
    const kind = includeKind ? (NODE_LABELS[node.kind] ?? node.kind) : "";
    return el("button", { type: "button", class: "v2-row rel-row", "data-node": node.id },
      el("span", { class: "v2-row-title" },
        nodeGlyph(node.kind, svg),
        kind ? el("span", { class: "sr-only" }, `${kind}, `) : "",
        el("span", { class: "rel-row-name" }, node.name),
      ),
      cells.map((cell) => el("span", { class: "rel-row-cell" }, cell)),
    );
  };
  const categoryKey = (node) => node.kind === "vendor" && nodeKindLabel(node) !== NODE_LABELS.vendor
    ? `vendor:${nodeKindLabel(node)}` : node.kind;
  const categoryLabel = (key) => {
    const type = key.slice("vendor:".length);
    return GROUP_LABELS[key] ?? VENDOR_GROUP_LABELS.get(type) ?? type;
  };
  const recordCount = (count) => `${count} ${count === 1 ? "record" : "records"}`;
  const connectionCount = (node) => {
    const count = snapshot.connectionsByNode.get(node.id)?.length ?? 0;
    return `${count} ${count === 1 ? "connection" : "connections"}`;
  };
  const renderCategories = ({ nodes }) => {
    const groups = new Map();
    for (const node of nodes) {
      const key = categoryKey(node);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(node);
    }
    if (category) {
      const records = groups.get(category) ?? [];
      return [fragment(
        el("h3", { class: "vendor-scope-title", tabindex: "-1" }, categoryLabel(category)),
        records.length ? el("ul", { class: "rel-browse-list", role: "list" }, records.map((node) =>
          el("li", null, row(node, [nodeMeta(node), connectionCount(node)])))) : empty("No matching relationships"),
      ), recordCount(records.length)];
    }
    const keys = [...groups.keys()].sort((a, b) => {
      const rank = (key) => key === "client" ? 0 : key.startsWith("vendor") ? 1 : 2;
      return rank(a) - rank(b) || categoryLabel(a).localeCompare(categoryLabel(b));
    });
    return [keys.length ? el("ul", { class: "vendor-tile-grid", role: "list", "aria-label": "Categories" }, keys.map((key) =>
      el("li", null, el("button", { type: "button", class: "vendor-tile", "data-category": key },
        el("span", { class: "vendor-tile-head" },
          el("span", { class: "vendor-tile-name" }, categoryLabel(key)), " ",
          el("span", { class: "vendor-tile-count" }, groups.get(key).length)))))) : empty("No matching relationships"),
    recordCount(nodes.length)];
  };
  const paintList = (filtered) => {
    const groups = KIND_ORDER.map((kind) => [kind, filtered.nodes.filter((n) => n.kind === kind)]).filter(([, nodes]) => nodes.length);
    $("networkNodes").replaceChildren(...(groups.length
      ? groups.map(([kind, nodes]) => el("section", { class: "rel-group", "aria-labelledby": `group-${kind}` },
          el("h3", { class: "rel-group-heading", id: `group-${kind}` }, `${GROUP_LABELS[kind]} `, el("span", { class: "v2-count" }, String(nodes.length))),
          el("ul", { role: "list" }, nodes.map((n) =>
            el("li", null, row(n, [n.territory || "", n.owner ? partnerName(n.owner) : "", connectionCount(n)])))),
        ))
      : [empty("No matching relationships")]));
  };
  const paintReferrals = (filtered) => {
    const referrals = [...filtered.referrals].sort((a, b) => b.deals - a.deals || a.node_id.localeCompare(b.node_id));
    $("networkReferralCount").textContent = String(referrals.length);
    $("networkReferrals").replaceChildren(referrals.length
      ? el("ul", { role: "list" }, referrals.map((r) => {
          const n = filtered.nodes.find((node) => node.id === r.node_id);
          const open = r.deals - r.won - r.lost;
          return el("li", null, row(n, [
            `${r.deals} ${r.deals === 1 ? "deal" : "deals"} sent`,
            `${r.won} won · ${r.lost} lost · ${open} open`,
            r.win_rate === null ? "" : `${Math.round(r.win_rate * 100)}% win rate`,
          ], { includeKind: true }));
        }))
      : empty("No deal referrals recorded"));
    const routeHops = (path) => {
      const parts = introductionRouteLabel(path).split(" → ");
      return parts.flatMap((part, index) => [
        index ? " " : "",
        el("span", { class: "rel-route-hop" }, index < parts.length - 1 ? `${part} →` : part),
      ]);
    };
    const allIntros = introductionSuggestions(filtered, { limit: filtered.suggestions.length });
    const intros = allIntros.slice(0, 6);
    $("networkIntroductionCount").textContent = allIntros.length > intros.length
      ? `${intros.length} of ${allIntros.length}`
      : String(allIntros.length);
    $("networkIntroductions").replaceChildren(intros.length
      ? el("ul", { role: "list" }, intros.map((s) => el("li", null,
          el("button", { type: "button", class: "v2-row rel-row rel-intro", "data-node": s.to, "data-suggestion": s.id },
            el("span", { class: "v2-row-title" }, ...routeHops(s.path)),
            el("span", { class: "rel-row-cell rel-intro-reason" }, s.reason),
            el("span", { class: "rel-row-cell rel-intro-status" }, "Introducer willingness unconfirmed"),
          ))))
      : empty("No offered introductions"));
    return { referrers: referrals.length, offers: allIntros.length };
  };
  const paintCentreControl = (teams) => {
    const filtered = snapshot && (teams || focus) ? filterNetwork(snapshot, currentFilters) : null;
    const deal = teams && filtered ? chosenDeal(teamDeals(filtered)) : null;
    const centre = !teams && filtered ? mapCentre(filtered) : null;
    $("networkCentre").querySelector(".rel-centre-label").textContent = teams ? "Deal" : "Centered on";
    $("networkCentreName").textContent = teams ? deal?.name ?? "None yet" : centre?.name ?? "Choose a record";
    $("networkCentre").disabled = !snapshot || (teams && !deal);
  };
  const paintChrome = () => {
    const tabs = [...$("networkViews").querySelectorAll("[data-view]")];
    for (const tab of tabs) {
      const active = tab.dataset.view === view;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    // Network and Deal Teams share the map, so a surface shows while any of its tabs is chosen.
    for (const tab of tabs) $(tab.getAttribute("aria-controls")).hidden = !tabs.some((one) => one.dataset.view === view && one.getAttribute("aria-controls") === tab.getAttribute("aria-controls"));
    const chosenTab = tabs.find((tab) => tab.dataset.view === view);
    if (DRAWN_VIEWS.has(view)) $("mapView").setAttribute("aria-labelledby", chosenTab.id);
    $("networkHeading").textContent = view === "teams" ? "Deal team" : focus ? "Relationship map" : "Relationship categories";
    $("networkCategoriesBack").hidden = view !== "map" || !snapshot || !(category || focus);
    $("networkLegend").hidden = view === "map" && !focus;
    paintCentreControl(view === "teams");
    const chips = [
      ["q", currentFilters.q && `“${currentFilters.q}”`],
      ["kind", currentFilters.kind && GROUP_LABELS[currentFilters.kind]],
      ["territory", currentFilters.territory],
      ["vertical", currentFilters.vertical],
    ].filter(([, label]) => label);
    $("networkFilterCount").textContent = chips.length ? String(chips.length) : "";
    $("networkChips").replaceChildren(...chips.map(([key, label]) => el("span", { class: "v2-chip" }, label,
      el("button", { type: "button", "data-clear": key, "aria-label": `Remove ${label}` }, icon("close")))));
    const toggle = $("networkPaneToggle");
    toggle.setAttribute("aria-expanded", String(detail.open));
    toggle.disabled = !snapshot || !focusedRecord();
  };
  const paintNetwork = () => {
    paintChrome();
    if (!snapshot) {
      trail = [];
      collapseSides();
      canvasResize?.disconnect();
      $("networkSummary").textContent = "";
      for (const id of ["networkCanvas", "networkNodes", "networkIntroductions", "networkReferrals"]) $(id).replaceChildren();
      $("networkReferralCount").textContent = $("networkIntroductionCount").textContent = "";
      return;
    }
    if (focus && !snapshot.nodes.some((n) => n.id === focus)) {
      focus = null;
      linkedEntry = null;
      address();
      detail.close();
      paintChrome();
    }
    const filtered = filterNetwork(snapshot, currentFilters);
    paintList(filtered);
    const referralCounts = paintReferrals(filtered);
    if (DRAWN_VIEWS.has(view)) paintCanvas(filtered);
    else {
      canvasResize?.disconnect();
      canvas.replaceChildren();
      if (view === "referrals") {
        $("networkSummary").textContent = `${referralCounts.referrers} ${referralCounts.referrers === 1 ? "referrer" : "referrers"} · ${referralCounts.offers} ${referralCounts.offers === 1 ? "offer" : "offers"}`;
      } else {
        $("networkSummary").textContent = recordCount(filtered.nodes.length);
      }
      highlight();
    }
  };
  const render = () => {
    const restoreFocus = preserveRelationshipFocus(document.activeElement);
    paintNetwork();
    if (!focus && detail.open) {
      showDetail();
      highlight();
    }
    restoreFocus();
  };
  const paintOwners = () => {
    const host = $("networkOwner");
    const partnerRank = { joe: 0, dell: 1 };
    const owners = [...new Set((snapshot?.nodes || []).map((n) => n.owner).filter(Boolean))]
      .sort((a, b) => (partnerRank[a] ?? 9) - (partnerRank[b] ?? 9) || a.localeCompare(b));
    if (currentFilters.owner && !owners.includes(currentFilters.owner)) owners.push(currentFilters.owner);
    // Rebuilding only when the owners change keeps focus on a chosen owner across refreshes.
    if (host.dataset.owners !== owners.join(",")) {
      host.dataset.owners = owners.join(",");
      host.replaceChildren(fragment(owners.length ? ["", ...owners]
        .map((v) => el("button", { type: "button", class: "v2-segment", "data-owner": v }, v ? partnerName(v) : "All")) : ""));
    }
    host.hidden = !owners.length;
    for (const option of host.querySelectorAll("[data-owner]"))
      option.setAttribute("aria-pressed", String(option.dataset.owner === currentFilters.owner));
  };
  const facets = () => {
    paintOwners();
    for (const [id, key, label] of [
      ["networkTerritory", "territory", "All territories"],
      ["networkVertical", "vertical", "All verticals"],
    ]) {
      const control = field(id), value = currentFilters[key];
      const values = [...new Set((snapshot?.nodes || [])
        .flatMap((n) => (key === "vertical" ? n.verticals : [n.territory]))
        .filter(Boolean))].sort();
      control.replaceChildren(fragment([el("option", { value: "" }, label), values.map((v) => el("option", { value: v }, v))]));
      if (snapshot && value && !values.includes(value)) control.add(new window.Option(value, value));
      control.value = value;
    }
  };
  const invalidate = () => {
    snapshot = null;
    if (!openLinkedRecord) {
      focus = null;
      linkedEntry = null;
    }
    openPopover?.close();
    detail.close();
    facets();
    render();
    $("networkUpdated").textContent = "Updating…";
  };
  const showReadFailure = (error) => {
    const expired = [401, 403].includes(error.status);
    if (expired) intro.retire();
    if (expired || !snapshot || Date.parse(snapshot.valid_until) <= Date.now()) invalidate();
    $("networkNotice").hidden = false;
    $("networkNotice").replaceChildren(fragment(expired
      ? el("a", { href: "/auth/login?return_to=%2Frelationships" }, "Sign in")
      : ["Connections temporarily unavailable. ", el("button", { type: "button", class: "v2-btn v2-btn--secondary" }, "Retry")]));
    if (!expired) {
      $("networkNotice").querySelector("button").onclick = auto.refresh;
      detail.showReadError();
    }
    $("networkUpdated").textContent = "Updating…";
  };
  const refresh = async ({ signal } = {}) => {
    const seq = ++epoch;
    $("networkRefresh").setAttribute("aria-busy", "true");
    try {
      const next = await readWithDeadline(
        (s) => client.getRelationshipNetwork({ signal: s, ...linkedEntry }),
        { signal },
      );
      if (disposed || seq !== epoch) return;
      if (!validNetwork(next) || Date.parse(next.valid_until) <= Date.now())
        throw Error("invalid_network");
      const network = readableNetwork(next);
      const indexed = { ...network, connectionsByNode: indexConnections(network) };
      snapshot = { ...indexed, nodes: directoryNodes(indexed) };
      const ids = new Set(snapshot.nodes.map(({ id }) => id));
      trail = trail.filter((id) => ids.has(id));
      facets();
      $("networkNotice").hidden = true;
      $("networkUpdated").textContent = updatedLabel(next.observed_at, BUSINESS_TIME_ZONE);
      render();
      detail.update(focusedRecord());
      const linked = openLinkedRecord && snapshot.nodes.some((node) => node.id === focus);
      openLinkedRecord = false;
      if (linked) {
        paneOpen = true;
        showDetail();
        paintChrome();
        highlight();
        detail.focusEntry();
      } else if (paneOpen && !detail.open) {
        showDetail();
        highlight();
      }
      if (linkedReview) {
        const review = linkedReview;
        linkedReview = null;
        const url = new URL(window.location.href);
        url.searchParams.delete("review");
        window.history.replaceState(window.history.state, "", url);
        if (snapshot.can_request_introductions !== false && snapshot.suggestions.some(({ id, to }) => id === review && to === focus))
          intro.open(snapshot, review);
      }
      paintChrome();
    } catch (error) {
      if (disposed || seq !== epoch) return;
      showReadFailure(error);
    } finally {
      if (seq === epoch) $("networkRefresh").setAttribute("aria-busy", "false");
    }
  };
  const liveRefresh = mountLiveRefresh({ document, subscribe: subscribeLive, keys: ["relationships"], refresh });
  const auto = mountAutoRefresh({ document, window, refresh: liveRefresh.refresh, intervalMs, periodic: false });
  const selectView = (next) => {
    view = next;
    category = null;
    address();
    render();
  };
  $("networkCategoriesBack").onclick = () => {
    const previous = category;
    category = null;
    focus = null;
    trail = [];
    linkedEntry = null;
    opener = null;
    collapseSides();
    detail.close();
    address();
    render();
    canvas.scrollTop = 0;
    window.scrollTo({ top: 0, behavior: "instant" });
    const tile = [...canvas.querySelectorAll("[data-category]")].find((button) => button.dataset.category === previous);
    (tile ?? $("networkHeading")).focus({ preventScroll: true });
  };
  $("networkViews").onclick = (event) => {
    const tab = event.target.closest("[data-view]");
    if (tab && tab.dataset.view !== view) selectView(tab.dataset.view);
  };
  $("networkViews").onkeydown = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = VIEWS.indexOf(view);
    const next = event.key === "Home" ? 0 : event.key === "End" ? VIEWS.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + VIEWS.length) % VIEWS.length;
    selectView(VIEWS[next]);
    $("networkViews").querySelector(`[data-view="${VIEWS[next]}"]`).focus();
  };
  window.addEventListener('doctorcre-session-invalidated', () => {
    intro.retire();
    epoch++;
    invalidate();
  }, { signal: localEvents.signal });
  // Escape closes the docked pane from anywhere except a field or an open menu, which close themselves first.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || phone.matches || !detail.open || document.querySelector(".v2-popover:popover-open")) return;
    if (event.target.closest?.(".v2-popover, dialog[open], input, select, textarea")) return;
    event.preventDefault();
    detail.close();
  }, { signal: localEvents.signal });
  /** A phone header has no room beside the shell's search and account, so the views take the band's first line, above Owner and Filter. */
  const placeViews = () => (phone.matches && $("appTabsSlot") || $("networkPaneToggle").parentElement).prepend($("networkViews"));
  phone.addEventListener("change", () => {
    detail.close();
    placeViews();
    render();
  }, { signal: localEvents.signal });
  placeViews();
  const applyFilters = () => {
    if (disposed) return;
    collapseSides();
    if (snapshot && focus && !filterNetwork(snapshot, currentFilters).nodes.some((n) => n.id === focus)) {
      trail = [];
      focus = null;
      linkedEntry = null;
      detail.close();
    }
    render();
    address();
  };
  const kindControl = mountRelationshipKindFilter(field("networkKindFilter"), {
    value: currentFilters.kind,
    onChange(kind) {
      filterMenu.querySelector("#networkKind")?.focus();
      currentFilters.kind = kind;
      applyFilters();
    },
  });
  for (const id of ["networkSearch", "networkTerritory", "networkVertical"])
    // eslint-disable-next-line no-restricted-syntax -- Registers input/change callbacks for only 3 network filters; 0 lifecycle reads.
    field(id).addEventListener(id === "networkSearch" ? "input" : "change", () => {
      currentFilters.q = field("networkSearch").value;
      currentFilters.territory = field("networkTerritory").value;
      currentFilters.vertical = field("networkVertical").value;
      applyFilters();
    }, { signal: localEvents.signal });
  const clearFilters = (keys) => {
    for (const key of keys) currentFilters[key] = "";
    field("networkSearch").value = currentFilters.q;
    field("networkTerritory").value = currentFilters.territory;
    field("networkVertical").value = currentFilters.vertical;
    kindControl.setValue(currentFilters.kind);
    paintOwners();
    applyFilters();
  };
  field("networkReset").onclick = () => clearFilters(["q", "territory", "vertical", "kind", "owner"]);
  $("networkChips").onclick = (event) => {
    const chip = event.target.closest("[data-clear]");
    if (!chip) return;
    clearFilters([chip.dataset.clear]);
    ($("networkChips").querySelector("[data-clear]") ?? $("networkFilter")).focus();
  };
  $("networkFilter").onclick = () => {
    openPopover?.close();
    openPopover = popover($("networkFilter"), filterMenu, { align: "start" });
    field("networkSearch").focus();
  };
  const centreMenu = el("div", { class: "rel-centre-menu", role: "group", "aria-label": "Center the map on" },
    el("label", { for: "networkCentreSearch", class: "sr-only" }, "Find a record"),
    el("input", { id: "networkCentreSearch", class: "v2-field", type: "search", placeholder: "Find a record", autocomplete: "off", maxlength: "160" }),
    el("div", { id: "networkCentreChoices", class: "rel-centre-choices" }),
  );
  const centreSearch = centreMenu.querySelector("input");
  /** Network centres on any person; Deal Teams chooses among the deals with people on them. */
  const paintCentreChoices = () => {
    const q = centreSearch.value.trim().toLocaleLowerCase();
    const teams = view === "teams";
    const choices = !snapshot ? [] : teams ? teamDeals(filterNetwork(snapshot, currentFilters)) : mapNetwork().nodes;
    const matches = choices.filter((n) => !q || n.name.toLocaleLowerCase().includes(q)).slice(0, CENTRE_CHOICES);
    centreMenu.setAttribute("aria-label", teams ? "Choose a deal" : "Center the map on");
    centreSearch.placeholder = teams ? "Find a deal" : "Find a record";
    centreMenu.querySelector("label").textContent = centreSearch.placeholder;
    centreMenu.querySelector("#networkCentreChoices").replaceChildren(
      ...matches.map((n) => el("button", { type: "button", class: "v2-menu-item", "data-centre": n.id },
        nodeGlyph(n.kind, svg), el("span", null, n.name), el("span", { class: "sr-only" }, `, ${NODE_LABELS[n.kind]}`))),
      ...(matches.length ? [] : [empty("No matching records")]),
    );
  };
  centreSearch.oninput = paintCentreChoices;
  centreSearch.onkeydown = (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    centreMenu.querySelector("[data-centre]")?.click();
  };
  centreMenu.onclick = (event) => {
    const choice = event.target.closest("[data-centre]");
    if (!choice) return;
    openPopover?.close();
    if (view === "teams") {
      teamDealId = choice.dataset.centre;
      address();
      render();
    } else {
      trail = [choice.dataset.centre];
      collapseSides();
      if (canvas.querySelector(".rel-lens-focus")?.dataset.node === choice.dataset.centre) {
        paintCanvas(filterNetwork(snapshot, currentFilters));
      }
      select(choice.dataset.centre, $("networkCentre"));
    }
    $("networkCentre").focus();
  };
  $("networkCentre").onclick = () => {
    openPopover?.close();
    centreSearch.value = "";
    paintCentreChoices();
    openPopover = popover($("networkCentre"), centreMenu, { align: "start" });
    centreSearch.focus();
  };
  $("networkOwner").onclick = (event) => {
    const option = event.target.closest("[data-owner]");
    if (!option || option.dataset.owner === currentFilters.owner) return;
    currentFilters.owner = option.dataset.owner;
    paintOwners();
    applyFilters();
  };
  $("networkPaneToggle").onclick = () => {
    if (detail.open) detail.close();
    else {
      paneOpen = true;
      opener = { element: $("networkPaneToggle") };
      showDetail();
      paintChrome();
      highlight();
    }
  };
  for (const id of ["networkNodes", "networkReferrals", "networkIntroductions"])
    $(id).onclick = (event) => {
      const target = event.target.closest("[data-node]");
      if (target) select(target.dataset.node, target);
    };
  $("networkRefresh").onclick = auto.refresh;
  let expiryReadPending = false;
  const expiry = mountLocalTicker({ document, window, intervalMs: 1000, tick: () => {
    const expired = snapshot;
    if (!expired || expiryReadPending || Date.parse(expired.valid_until) > Date.now()) return;
    expiryReadPending = true;
    void auto.poll().then(() => {
      expiryReadPending = false;
      // The poll can return without reading when the tab is idle.
      if (!disposed && snapshot === expired) invalidate();
    });
  } });
  address();
  render();
  auto.refresh();
  return {
    refresh: auto.refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      localEvents.abort();
      kindControl.dispose();
      epoch++;
      liveRefresh.dispose();
      auto.dispose();
      openPopover?.close();
      detail.close();
      intro.dispose();
      expiry.dispose();
      canvasResize?.disconnect();
      window.cancelAnimationFrame(wireFrame);
      canvas.onclick = null;
    },
  };
}
if (
  typeof document !== "undefined" &&
  document.getElementById("networkCanvas")
) {
  const boot = resolveDealroomBoot(location);
  const client =
    boot.mode === "live"
      ? (await import("./ui-live-client.generated.js")).createLiveClient()
      : await (await import("./fixture-client.js")).createFixtureClient(boot.options);
  mountRelationshipNetwork({ document, window, client });
}
