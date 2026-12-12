import { type ButtonKind, button, onButtonAction, setButtonBusy } from "./button.ts";
import { segmented } from "./segmented.ts";
import { toast } from "./toast.ts";

export type PaneTab = "details" | "doc";
export type RecordAction = {
  label: string;
  run: () => void | Promise<void>;
  disabled?: boolean;
};
export type DocProposal = {
  finding: string;
  change: string;
  source: { label: string; href?: string };
  confirm: () => void | Promise<void>;
  dismiss: () => void | Promise<void>;
  undo?: () => void | Promise<void>;
};
export interface RecordDetail {
  eyebrow: string;
  title: string;
  facts: readonly { label: string; value: string; tone?: "danger"; clamp?: true }[];
  quote?: string;
  openHref?: string;
  renderDetails?: (body: HTMLElement) => void;
  doc?: { render?: (body: HTMLElement) => void; proposal?: DocProposal };
  actions?: { primary?: RecordAction; secondary?: readonly RecordAction[] };
}
/** A pane whose caller keeps Ask Doc under the details sets `docTab: false` and drops the Details and Doc switch. */
type PaneOptions = { record: RecordDetail; tab?: PaneTab; docTab?: boolean; onClose(): void };

function el<T extends keyof HTMLElementTagNameMap>(tag: T, attributes: { class: string }, text?: string) {
  const node = document.createElement(tag);
  node.className = attributes.class;
  if (text !== undefined) node.textContent = text;
  return node;
}

function actionButton(action: RecordAction, kind: ButtonKind, onSuccess?: () => void) {
  const control = button({ kind, label: action.label, disabled: action.disabled ?? false });
  onButtonAction(control, () => {
    setButtonBusy(control, true);
    void Promise.resolve()
      .then(action.run)
      .then(onSuccess)
      .catch(() => {
        toast("Couldn’t save. Try again.");
      })
      .finally(() => setButtonBusy(control, false));
  });
  return control;
}

export function decisionCard(proposal: DocProposal): HTMLElement {
  const card = el("section", { class: "v2-decision-card" });
  const source = proposal.source.href
    ? el("a", { class: "" }, proposal.source.label)
    : el("span", { class: "" }, proposal.source.label);
  if (source instanceof HTMLAnchorElement && proposal.source.href) source.href = proposal.source.href;
  const status = el("span", { class: "v2-decision-outcome" });
  status.setAttribute("role", "status");
  const actions = el("div", { class: "v2-decision-actions" });
  const confirm = actionButton({ label: "Confirm", run: proposal.confirm }, "primary", () => {
    status.textContent = "Saved";
    actions.replaceChildren(status);
    if (proposal.undo) {
      actions.append(actionButton({ label: "Undo", run: proposal.undo }, "quiet", reset));
    }
    toast("Saved");
  });
  confirm.dataset.panePrimary = "";
  const dismiss = actionButton({ label: "Not now", run: proposal.dismiss }, "quiet", () => {
    status.textContent = "Dismissed";
    actions.replaceChildren(status);
  });
  function reset() {
    actions.replaceChildren(confirm, dismiss);
  }
  reset();
  card.append(el("p", { class: "" }, proposal.finding), el("p", { class: "" }, proposal.change), source, actions);
  return card;
}

export function paneFacts(entries: RecordDetail["facts"]): HTMLElement {
  const facts = el("dl", { class: "v2-pane-facts" });
  for (const { label, value, tone, clamp } of entries) {
    const definition = el("dd", { class: "" }, value);
    if (tone) definition.dataset.tone = tone;
    if (clamp) definition.dataset.clamp = "";
    facts.append(el("dt", { class: "" }, label), definition);
  }
  return facts;
}

function renderDetails(record: RecordDetail) {
  const body = document.createElement("div");
  body.append(
    el("div", { class: "v2-pane-eyebrow" }, record.eyebrow),
    el("h2", { class: "v2-pane-title" }, record.title),
  );
  const facts = paneFacts(record.facts);
  if (facts.childElementCount) body.append(facts);
  if (record.quote) body.append(el("blockquote", { class: "v2-pane-quote" }, record.quote));
  record.renderDetails?.(body);
  return body;
}

function populatePane(container: HTMLElement, { record, tab = "details", docTab = true, onClose }: PaneOptions) {
  const band = el("header", { class: "v2-pane-band" });
  const body = el("div", { class: "v2-pane-body" });
  const actions = el("footer", { class: "v2-pane-actions" });
  const details = renderDetails(record);
  let doc: HTMLElement | undefined;
  const show = (selected: PaneTab) => {
    if (selected === "details") {
      body.replaceChildren(details);
      actions.hidden = false;
    } else {
      if (!doc) {
        doc = document.createElement("div");
        record.doc?.render?.(doc);
        if (record.doc?.proposal) doc.append(decisionCard(record.doc.proposal));
        if (!doc.childElementCount) doc.textContent = "No conversation for this record.";
      }
      body.replaceChildren(doc);
      actions.hidden = true;
    }
    body.scrollTop = 0;
  };
  if (docTab)
    band.append(
      segmented<PaneTab>({
        label: "Record view",
        options: [
          { value: "details", label: "Details" },
          { value: "doc", label: "Doc" },
        ],
        value: tab,
        onChange: show,
      }),
    );
  else band.classList.add("v2-pane-band--controls");
  if (record.openHref) {
    const open = el("a", { class: "v2-btn v2-btn--quiet" }, "Open");
    open.href = record.openHref;
    band.append(open);
  }
  const close = button({ label: "Close", icon: "close", iconOnly: true, kind: "quiet" });
  close.addEventListener("click", onClose);
  band.append(close);
  for (const action of record.actions?.secondary ?? []) actions.append(actionButton(action, "quiet"));
  if (record.actions?.primary) {
    const primary = actionButton(record.actions.primary, "primary");
    primary.dataset.panePrimary = "";
    actions.append(primary);
  }
  container.setAttribute("aria-label", record.title);
  container.replaceChildren(band, body, actions);
  show(docTab ? tab : "details");
}

export function pane(options: PaneOptions): HTMLElement {
  const container = el("aside", { class: "v2-pane" });
  populatePane(container, options);
  return container;
}

export function sheet(options: PaneOptions): HTMLDialogElement {
  const container = el("dialog", { class: "v2-sheet" });
  // close() queues its "close" event, so our own closes run onClose now and skip that event.
  let closing = false;
  const close = () => {
    closing = container.open;
    container.close();
    options.onClose();
  };
  populatePane(container, { ...options, onClose: close });
  container.addEventListener("close", () => {
    if (closing) closing = false;
    else options.onClose();
  });
  container.addEventListener("click", (event) => {
    if (event.target === container && event.clientY < container.getBoundingClientRect().top) close();
  });
  return container;
}
