import type * as OverviewSide from "../deal-overview-side.ts";
import type * as SuggestionEmails from "../deal-suggestion-email.ts";
import { type Child, dom, sameChildren } from "../dom.ts";
import { emailPlaceholderText, emailSubject } from "../home/email-subject.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import type { LiveClient, SaveResult } from "./live-client.ts";
import { isEngineDealDetail } from "./local-deals-model.ts";
import { createMcpRequests } from "./mcp-requests.ts";
import { columnBySlug } from "./pipeline-model.ts";

type SuggestionEmailRef = {
  activity_id?: string;
  subject?: string | null;
  summary?: string | null;
  sender_name?: string | null;
  sender?: string | null;
  happened_at?: string | null;
};
export type SuggestionRow = {
  proposal_id: string;
  kind?: string;
  what?: string | null;
  title?: string | null;
  evidence?: string | null;
  owner?: string | null;
  due_on?: string | null;
  to_phase?: string | null;
  ball_user_id?: string | null;
  email?: SuggestionEmailRef | null;
};
type SuggestionEmailBody = NonNullable<ReturnType<typeof SuggestionEmails.suggestionEmail>>;
type ProposalHolder = NonNullable<ReturnType<ReturnType<typeof OverviewSide.dealProposalHolders>["get"]>>;
type StepOwner = { slug: "joe" | "dell"; owner_party_id: string; label: string };

type SuggestionDetail = {
  deal: { id: string };
  correspondence?: readonly { kind: string; activity_id?: string | null }[] | undefined;
  email_follow_ups?: readonly SuggestionRow[] | undefined;
  workflow_suggestions?: readonly SuggestionRow[] | undefined;
  next_deal_saves?: boolean;
  proposal_ball_holders?: unknown;
};

type DealSuggestionsPorts = {
  document: Document;
  window: Pick<Window, "confirm" | "location"> &
    Pick<typeof globalThis, "Element" | "HTMLInputElement" | "HTMLSelectElement">;
  escapeSelector: (value: string) => string;
  getPanelBody: () => ParentNode;
  getPanelDetail: () => SuggestionDetail | null;
  getPanelDeal: () => string | null;
  getSelfActor: () => string | null;
  actorName: (slug: string | null | undefined) => string;
  dueDateHtml: (day: unknown, today?: string) => Child;
  enhanceDealDate: (input: HTMLInputElement, label: string) => void;
  setDealDate: (input: HTMLInputElement, value: string) => void;
  restoreDetailFocus: (root: Element, focused: Element | null) => void;
  dealProposalHolders: typeof OverviewSide.dealProposalHolders;
  hasPendingProposalAsk: typeof OverviewSide.hasPendingProposalAsk;
  suggestionEmail: typeof SuggestionEmails.suggestionEmail;
  redactEmailAddresses: typeof SuggestionEmails.redactEmailAddresses;
  fetchRead: (path: string) => Promise<Response>;
  mcpRequest?: ReturnType<typeof createMcpRequests>;
  savePartnerRecord: LiveClient["savePartnerRecord"];
  refreshPanel: (options: { fresh: true }) => Promise<boolean>;
  reportDealFailure: (operation: string, error: unknown) => void;
  showToast: (message: string, options?: { error: boolean }) => void;
};

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

function requiredChild<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const child = root.querySelector<T>(selector);
  if (!child) throw new TypeError(`Missing ${selector}`);
  return child;
}

function requiredClosest<T extends Element = HTMLElement>(node: Element, selector: string): T {
  const ancestor = node.closest<T>(selector);
  if (!ancestor) throw new TypeError(`Missing ${selector}`);
  return ancestor;
}

const isStepOwner = (row: unknown): row is StepOwner =>
  (field(row, "slug") === "joe" || field(row, "slug") === "dell") &&
  typeof field(row, "label") === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(field(row, "owner_party_id")));

export function namedControl<T extends Element>(
  form: HTMLFormElement,
  name: string,
  type: { new (): T; prototype: T },
) {
  const control = form.elements.namedItem(name);
  return control instanceof type ? control : null;
}

const emailDay = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: BUSINESS_TIME_ZONE,
});

function suggestionSource({
  sender_name,
  sender,
  happened_at,
}: {
  sender_name?: string | null;
  sender?: string | null;
  happened_at?: string | null;
}) {
  const name = (sender_name || sender || "")
    .split("<", 1)[0]
    ?.trim()
    .replace(/^["']|["']$/g, "")
    .split(/\s+/, 1)[0];
  const from = name && !name.includes("@") ? `From ${name}'s email` : "From an email";
  const date = Date.parse(happened_at ?? "");
  return Number.isFinite(date) ? `${from}, ${emailDay.format(date)}` : from;
}

export function createDealSuggestions(ports: DealSuggestionsPorts) {
  const { document, window, mcpRequest = createMcpRequests() } = ports;
  const { el } = dom(document);

  // Each suggestion reads its email once. Null is pending, and false is unreadable.
  const suggestionEmails = new Map<string, SuggestionEmailBody | false | null>();
  // One deal read shares each proposal read between its email and pending-ask slots; a fresh deal read reads again.
  const proposalReads = new WeakMap<SuggestionDetail, Map<string, Promise<unknown>>>();
  function readDealProposal(detail: SuggestionDetail, id: string) {
    const reads = proposalReads.get(detail) ?? new Map<string, Promise<unknown>>();
    proposalReads.set(detail, reads);
    const known = reads.get(id);
    if (known) return known;
    const read = fetchDealProposal(detail, id).then((payload) => {
      if (payload === null) reads.delete(id);
      return payload;
    });
    reads.set(id, read);
    return read;
  }
  async function fetchDealProposal(detail: SuggestionDetail, id: string) {
    try {
      const result = await mcpRequest("read-engine-home-proposal", { id }, { timeoutMs: 10000 });
      return result.kind === "payload" && !result.isError ? result.payload : null;
    } catch (error) {
      if (ports.getPanelDetail() === detail) ports.reportDealFailure("read deal proposal", error);
      return null;
    }
  }
  function cleanedEmailHtml(email: SuggestionEmailBody | null | undefined) {
    return email
      ? [
          el(
            "p",
            { class: "deal-suggestion-from" },
            "From ",
            email.sender,
            " · ",
            el("time", { datetime: email.occurredAt }, email.sent),
          ),
          email.paragraphs.map((paragraph) => el("p", null, paragraph)),
        ]
      : "";
  }
  function loadSuggestionEmails(detail: SuggestionDetail | null) {
    if (!detail || !isEngineDealDetail(detail)) return;
    const slot = (id: string) =>
      ports.getPanelBody().querySelector<HTMLElement>(`[data-suggestion-email="${ports.escapeSelector(id)}"]`);
    const show = (node: HTMLElement | null, id: string) => {
      if (!node) return;
      const markup = suggestionEmailSlot(node.dataset.fallback, id);
      if (!node.isEqualNode(markup)) node.replaceWith(markup);
    };
    for (const { proposal_id: id, email } of detail.email_follow_ups ?? []) {
      const node = slot(id);
      if (!node) continue;
      const cached = suggestionEmails.get(id);
      if (cached !== undefined) {
        if (cached !== null) show(node, id);
        continue;
      }
      suggestionEmails.set(id, null);
      void readDealProposal(detail, id).then((read) => {
        suggestionEmails.set(id, ports.suggestionEmail(read, email?.activity_id) || false);
        show(slot(id), id);
      });
    }
  }
  const suggestionFormMarkup = new WeakMap<Element, Node>();
  const deferredSuggestions = new WeakMap<Element, Element>();

  function sameSuggestionMarkup(current: Element, fresh: Element) {
    const forms = [...current.querySelectorAll("[data-suggestion-decision]")];
    if (!forms.some((form) => suggestionFormMarkup.has(form))) return false;
    const snapshot = current.cloneNode(true);
    if (!(snapshot instanceof window.Element)) return false;
    snapshot.querySelectorAll("[data-suggestion-decision]").forEach((form, index) => {
      const original = forms[index];
      const markup = original && suggestionFormMarkup.get(original);
      if (markup) form.replaceWith(markup.cloneNode(true));
    });
    for (const slot of snapshot.querySelectorAll<HTMLElement>("[data-proposal-ask]")) slot.hidden = true;
    for (const button of snapshot.querySelectorAll<HTMLButtonElement>("[data-proposal-handoff]")) {
      button.disabled = false;
      delete button.dataset.pending;
      button.textContent = "Hand off";
    }
    return sameChildren(snapshot, fresh);
  }

  function suggestionReplacement(form: HTMLElement, fresh: Element) {
    return fresh.querySelector(
      `[data-suggestion-decision="${ports.escapeSelector(form.dataset.suggestionDecision ?? "")}"]`,
    );
  }

  function patchSuggestions(current: Element, fresh: Element) {
    if (sameChildren(current, fresh) || sameSuggestionMarkup(current, fresh)) {
      deferredSuggestions.delete(current);
      return;
    }
    const editors = [...current.querySelectorAll("[data-suggestion-edit]:not([hidden])")].map((edit) => {
      const form = requiredClosest<HTMLFormElement>(edit, "form");
      return { form, replacement: suggestionReplacement(form, fresh) };
    });
    if (editors.some(({ form, replacement }) => !suggestionFormMarkup.get(form)?.isEqualNode(replacement))) {
      deferredSuggestions.set(current, fresh);
      return;
    }
    deferredSuggestions.delete(current);
    const focused = current.contains(document.activeElement) ? document.activeElement : null;
    for (const { form, replacement } of editors) replacement?.replaceWith(form);
    current.replaceWith(fresh);
    ports.restoreDetailFocus(fresh, focused);
    loadSuggestionEmails(ports.getPanelDetail());
  }

  function suggestionChanged(suggestion: HTMLFormElement) {
    const current = suggestion.closest('[data-detail-read="suggested"]');
    const fresh = current && deferredSuggestions.get(current);
    return Boolean(
      fresh &&
        !(suggestionFormMarkup.get(suggestion) ?? suggestion).isEqualNode(suggestionReplacement(suggestion, fresh)),
    );
  }

  function closeSuggestionEdit(form: HTMLFormElement, focus = true) {
    setSuggestionEdit(form, false, focus);
    const current = form.closest('[data-detail-read="suggested"]');
    const fresh = current && deferredSuggestions.get(current);
    if (!fresh) return;
    patchSuggestions(current, fresh);
    if (fresh.isConnected) readProposalAsks(ports.getPanelDetail());
  }

  // Both partners as step owners, read once per page; a failed or incomplete read is read again next time.
  let stepOwners: Promise<StepOwner[] | null> | null = null;
  function readStepOwners() {
    stepOwners ??= fetchStepOwners().then(
      (partners) => {
        if (!partners) stepOwners = null;
        return partners;
      },
      (error: unknown) => {
        stepOwners = null;
        throw error;
      },
    );
    return stepOwners;
  }
  async function fetchStepOwners() {
    const response = await ports.fetchRead("/api/engine/deals/step-owners");
    const rows: unknown = response.ok ? await response.json() : null;
    if (!Array.isArray(rows)) return null;
    const partners = (["joe", "dell"] as const).flatMap(
      (slug) => rows.find((row): row is StepOwner => isStepOwner(row) && row.slug === slug) ?? [],
    );
    return partners.length === 2 ? partners : null;
  }

  async function loadSuggestionOwners(select: HTMLSelectElement) {
    const partners = await readStepOwners();
    if (!partners || !select.isConnected || !select.disabled) return;
    const original = select.dataset.ownerSlug;
    if (!partners.some((row) => row.slug === original))
      select.add(el("option", { value: "", selected: "" }, "Suggested owner"));
    for (const { slug, owner_party_id } of partners) {
      const selected = slug === original ? "" : undefined;
      select.add(el("option", { value: owner_party_id, selected }, ports.actorName(slug)));
    }
    select.disabled = false;
    requiredClosest(select, "[data-suggestion-owner]").hidden = false;
  }

  function suggestionOwnerEdit(select: HTMLSelectElement | null | undefined) {
    return select?.value && !select.selectedOptions[0]?.defaultSelected ? select.value : undefined;
  }

  function setSuggestionEdit(form: HTMLFormElement | null | undefined, editing: boolean, focus = true) {
    const fields = form?.querySelector<HTMLElement>("[data-suggestion-edit]");
    if (!form || !fields) return;
    if (editing && !suggestionFormMarkup.has(form)) suggestionFormMarkup.set(form, form.cloneNode(true));
    fields.hidden = !editing;
    requiredChild(form, "[data-edit-suggestion]").hidden = editing;
    requiredChild(form, "[data-cancel-edit]").hidden = !editing;
    const { owner_party_id: owner, due_on: dueOn, what } = suggestionFields(form);
    if (editing) {
      ports.enhanceDealDate(dueOn, "Due date");
      if (owner.disabled)
        void loadSuggestionOwners(owner).catch((error) => {
          if (owner.isConnected && !fields.hidden) ports.reportDealFailure("read suggestion owners", error);
        });
    } else {
      what.value = what.defaultValue;
      ports.setDealDate(dueOn, dueOn.defaultValue);
      owner.selectedIndex = [...owner.options].findIndex((option) => option.defaultSelected);
    }
    if (focus) (editing ? what : requiredChild(form, "[data-edit-suggestion]")).focus();
  }
  // A suggestion's edit form always renders these three named controls; see suggestionHtml.
  function suggestionFields(form: HTMLFormElement) {
    const required = <T extends Element>(name: string, type: { new (): T; prototype: T }) => {
      const control = namedControl(form, name, type);
      if (!control) throw new TypeError(`Missing ${name}`);
      return control;
    };
    return {
      owner_party_id: required("owner_party_id", window.HTMLSelectElement),
      due_on: required("due_on", window.HTMLInputElement),
      what: required("what", window.HTMLInputElement),
    };
  }
  function suggestionEmailSlot(fallback: string | undefined, id: string) {
    const cleaned = suggestionEmails.get(id);
    const body = cleaned ? cleanedEmailHtml(cleaned) : cleaned === false && fallback ? el("p", null, fallback) : null;
    return el(
      "div",
      {
        class: "deal-suggestion-email",
        "data-suggestion-email": id,
        "data-fallback": fallback,
        ...(body ? null : { hidden: "" }),
      },
      body,
    );
  }

  function proposalAttentionHtml(holder: ProposalHolder | null | undefined, actionable: boolean) {
    if (!holder) return "";
    const id = holder.proposal_id;
    const signedIn = document.documentElement.dataset.partnerSignIn === "engine";
    return [
      el("p", null, "With ", holder.display_name),
      "\n    ",
      actionable && holder.routing_revision !== "0"
        ? el("p", { "data-proposal-ask": id, hidden: "" }, "Pending partner ask")
        : "",
      "\n    ",
      actionable && signedIn
        ? el(
            "button",
            {
              class: "btn btn-quiet",
              type: "button",
              "data-proposal-handoff": id,
              "data-detail-focus": `handoff-${id}`,
            },
            "Hand off",
          )
        : "",
    ];
  }

  function readProposalAsks(detail: SuggestionDetail | null) {
    if (!detail) return;
    const holders = ports.dealProposalHolders(detail.proposal_ball_holders);
    for (const slot of ports.getPanelBody().querySelectorAll<HTMLElement>("[data-proposal-ask]")) {
      const holder = holders.get(slot.dataset.proposalAsk ?? "");
      if (!holder) continue;
      void readDealProposal(detail, holder.proposal_id).then((answer) => {
        if (slot.isConnected && ports.getPanelDetail() === detail)
          slot.hidden = !ports.hasPendingProposalAsk(answer, holder);
      });
    }
  }

  // The one other partner who can take the proposal, once confirmed; null when the handoff stops.
  async function handoffRecipient(button: HTMLButtonElement, detail: SuggestionDetail, holder: ProposalHolder) {
    const partners = (await readStepOwners()) ?? [];
    const owner = partners.find((row) => row.slug === ports.getSelfActor());
    const recipients = partners.filter((row) => row.owner_party_id !== holder.user_id);
    const [recipient] = recipients;
    if (!button.isConnected || ports.getPanelDetail() !== detail) return null;
    if (owner?.owner_party_id !== holder.user_id || recipients.length !== 1 || !recipient) {
      ports.showToast("Partner handoff is unavailable.", { error: true });
      return null;
    }
    if (!window.confirm(`Hand off to ${recipient.label}?`)) return null;
    if (!button.isConnected || ports.getPanelDetail() !== detail) return null;
    return recipient;
  }
  function showHandoffOutcome(
    button: HTMLButtonElement,
    result: SaveResult,
    { id, changed }: { id: string; changed: boolean },
  ) {
    if (result.ok && result.data.proposal_id === id && result.data.ball_user_id === result.sent.recipient_id)
      ports.showToast("Proposal handed off.");
    else if (changed)
      ports.showToast("The proposal changed. Review the current holder before handing it off.", { error: true });
    else if (!result.ok && result.pending) {
      button.dataset.pending = "true";
      button.textContent = "Check handoff";
      ports.showToast("Handoff outcome unavailable. Check the handoff to retry.", { error: true });
    } else ports.showToast("Could not hand off this proposal.", { error: true });
  }
  async function handoffProposal(button: HTMLButtonElement) {
    const detail = ports.getPanelDetail();
    const holder = ports.dealProposalHolders(detail?.proposal_ball_holders).get(button.dataset.proposalHandoff ?? "");
    if (!detail || !holder || button.disabled) return;
    button.disabled = true;
    try {
      const id = holder.proposal_id;
      const path = "/api/engine/home/handoff";
      const key = `proposal-handoff:${id}`;
      let args: Record<string, unknown> | undefined;
      if (button.dataset.pending !== "true") {
        const recipient = await handoffRecipient(button, detail, holder);
        if (!recipient) return;
        args = {
          proposal_id: id,
          expected_ball_user_id: holder.user_id,
          expected_routing_revision: holder.routing_revision,
          recipient_id: recipient.owner_party_id,
        };
      }
      const result = await ports.savePartnerRecord(path, key, "partner_ask_id", args);
      if (!button.isConnected || ports.getPanelDeal() !== detail.deal.id) return;
      const changed =
        !result.ok && (result.problem.error === "handoff_changed" || result.problem.error === "version_conflict");
      if (result.ok || changed) await ports.refreshPanel({ fresh: true });
      showHandoffOutcome(button, result, { id, changed });
    } catch {
      if (button.isConnected) ports.showToast("Partner handoff is unavailable.", { error: true });
    } finally {
      button.disabled = false;
    }
  }

  // The accept button names what accepting does.
  const suggestionAction = (kind: string | undefined) =>
    kind === "file_to_deal" ? "File to this deal" : kind === "phase_move" ? "Move phase" : "Add step";
  function suggestionChange(row: SuggestionRow, workflow: boolean) {
    if (workflow) return row.what;
    if (row.kind === "file_to_deal") return "File email to this deal";
    if (row.kind === "phase_move") return `Move to ${columnBySlug(row.to_phase)?.label || "the next phase"}`;
    return (row.what && emailPlaceholderText(ports.redactEmailAddresses(row.what))) || "Review email";
  }
  function suggestionActions(row: SuggestionRow, step: boolean, idPrefix: string) {
    const id = row.proposal_id;
    return el(
      "form",
      { class: "deal-suggestion-actions", "data-suggestion-decision": id },
      el(
        "div",
        { class: "deal-suggestion-buttons" },
        el(
          "button",
          { class: "btn", type: "submit", value: "accept", "data-detail-focus": `accept-${id}` },
          suggestionAction(row.kind),
        ),
        "\n        ",
        step
          ? [
              el(
                "button",
                {
                  class: "btn btn-quiet",
                  type: "button",
                  "data-edit-suggestion": "",
                  "data-detail-focus": `edit-${id}`,
                },
                "Edit",
              ),
              el(
                "button",
                {
                  class: "btn btn-quiet",
                  type: "button",
                  "data-cancel-edit": "",
                  "data-detail-focus": `cancel-${id}`,
                  hidden: "",
                },
                "Cancel",
              ),
            ]
          : "",
        "\n        ",
        el(
          "button",
          {
            class: "btn btn-quiet",
            type: "submit",
            value: "dismiss",
            formnovalidate: "",
            "data-detail-focus": `dismiss-${id}`,
          },
          "Dismiss",
        ),
      ),
      "\n      ",
      step ? suggestionStepFields(row, idPrefix) : "",
      "\n    ",
    );
  }
  function suggestionStepFields(row: SuggestionRow, idPrefix: string) {
    const id = row.proposal_id;
    return el(
      "div",
      { class: "deal-next-step-fields", "data-suggestion-edit": "", hidden: "" },
      el(
        "label",
        null,
        "Next step",
        el("input", { name: "what", value: row.what, maxlength: "10000", "data-detail-focus": `step-${id}` }),
      ),
      el(
        "label",
        null,
        "Due date",
        el("input", {
          type: "date",
          name: "due_on",
          value: row.due_on ?? "",
          "data-detail-focus": `date-${id}`,
        }),
      ),
      el(
        "div",
        { class: "field", "data-suggestion-owner": "", hidden: "" },
        el("label", { for: `${idPrefix}-owner-${id}` }, "Owner"),
        el("select", {
          id: `${idPrefix}-owner-${id}`,
          name: "owner_party_id",
          "data-owner-slug": row.owner || ports.getSelfActor(),
          "data-detail-focus": `owner-${id}`,
          disabled: "",
        }),
      ),
    );
  }
  function suggestionHtml(
    row: SuggestionRow,
    today: string | undefined,
    canDecide: boolean | undefined,
    showEmail: boolean,
    holder: ProposalHolder | null | undefined,
    idPrefix = "suggestion",
  ) {
    const workflow = row.kind === "workflow_step";
    const email: SuggestionEmailRef = row.email || {};
    const subject = emailSubject(ports.redactEmailAddresses(email.subject || ""));
    const change = suggestionChange(row, workflow);
    const title = workflow ? change : row.title || (subject === "(No subject)" ? "Email follow-up" : subject);
    const step = workflow || row.kind === "next_step";
    const line = [
      workflow ? row.evidence : suggestionSource(email),
      title !== change && change,
      step && row.owner && `For ${ports.actorName(row.owner)}`,
      row.due_on && ports.dueDateHtml(row.due_on, today),
    ]
      .filter(Boolean)
      .flatMap((part, index) => [index ? " · " : "", part]);
    const id = row.proposal_id;
    const actions = canDecide ? suggestionActions(row, step, idPrefix) : "";
    const emailBody = showEmail
      ? suggestionEmailSlot(ports.redactEmailAddresses(row.evidence || email.summary || ""), row.proposal_id)
      : "";
    return el(
      "li",
      { class: "deal-suggestion", "aria-labelledby": `${idPrefix}-${id}` },
      el(
        "div",
        { class: "deal-suggestion-row" },
        el(
          "div",
          null,
          el("h3", { id: `${idPrefix}-${id}`, tabindex: "-1" }, title),
          el("p", null, line),
          proposalAttentionHtml(holder, Boolean(row.ball_user_id && row.ball_user_id === holder?.user_id)),
        ),
        actions,
        "\n    ",
      ),
      emailBody,
    );
  }

  const stepWording = (text: unknown) =>
    typeof text === "string" ? text.trim().replace(/\s+/g, " ").toLowerCase() : "";

  function dealSuggestionsHtml(
    {
      deal,
      correspondence,
      email_follow_ups = [],
      workflow_suggestions = [],
      next_deal_saves,
      proposal_ball_holders,
    }: SuggestionDetail,
    openSteps: readonly { description: string }[],
    today: string | undefined,
  ) {
    const scope = new URLSearchParams(window.location.search);
    const selected = scope.get("deal") === deal.id ? scope.get("proposal") : null;
    const isSelected = (row: SuggestionRow) => selected !== null && row.proposal_id === selected;
    const filed = new Set(
      correspondence?.filter((entry) => entry.kind === "email" && entry.activity_id).map((entry) => entry.activity_id),
    );
    const openWording = new Set(openSteps.map((step) => stepWording(step.description)));
    const emailSuggestions = email_follow_ups.filter(
      (row) =>
        isSelected(row) ||
        (!(row.kind === "file_to_deal" && filed.has(row.email?.activity_id ?? "")) &&
          !(row.kind === "next_step" && openWording.has(stepWording(row.what)))),
    );
    const emailWording = new Set(
      emailSuggestions
        .filter((row) => row.kind === "next_step")
        .map((row) => stepWording(row.what))
        .filter(Boolean),
    );
    // Keep the email's evidence and decision when the checklist proposes the same step.
    const checklistSuggestions = workflow_suggestions
      .filter((row) => {
        const wording = stepWording(row.what);
        return isSelected(row) || (!openWording.has(wording) && !emailWording.has(wording));
      })
      .map((row) => ({ ...row, kind: "workflow_step" }));
    const holders = ports.dealProposalHolders(proposal_ball_holders);
    const seenEmails = new Set<string>();
    const suggestions = [...emailSuggestions, ...checklistSuggestions].map((row) => {
      const email = row.email?.activity_id ?? row.proposal_id;
      const showEmail = row.kind !== "workflow_step" && !seenEmails.has(email);
      if (showEmail) seenEmails.add(email);
      return suggestionHtml(row, today, next_deal_saves, showEmail, holders.get(row.proposal_id));
    });
    return suggestions.length
      ? el("ul", { class: "deal-suggestions", "aria-label": "Suggested steps", role: "list" }, suggestions)
      : el("p", null, "No suggested steps.");
  }

  return {
    closeSuggestionEdit,
    dealSuggestionsHtml,
    handoffProposal,
    loadSuggestionEmails,
    patchSuggestions,
    readProposalAsks,
    setSuggestionEdit,
    suggestionChanged,
    suggestionHtml,
    suggestionOwnerEdit,
  };
}
