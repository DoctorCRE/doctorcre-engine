import { type DealItem, renderDealItemDetail } from "./deal-items.ts";
import { isClosedDeal } from "./deal-review-model.ts";
import { domChildren as childNodes, domElements } from "./navigation.ts";
import { privateSession, type TextDraft } from "./private-session.ts";

type ItemSelection = { deal: string; item: string; draft?: TextDraft | null | undefined; text?: string | undefined };
type ItemDetail = {
  items?: readonly DealItem[] | null | undefined;
  deal: Parameters<typeof isClosedDeal>[0] & { items?: readonly DealItem[] | null | undefined };
  next_deal_saves?: unknown;
  next_actions?: readonly { id: string; change_id?: unknown }[] | null | undefined;
};
type ItemSaveResult = {
  status?: string | undefined;
  code?: string | null | undefined;
  hint?: string | null | undefined;
  message?: string | null | undefined;
};
type PendingCommand = { status?: string | undefined; request?: Record<string, unknown> | undefined };

export type DealItemSheetOptions = {
  document: Document;
  read: (deal: string) => Promise<ItemDetail>;
  send: (
    key: string,
    command: { verb: string; args: Record<string, unknown>; summary: string },
  ) => Promise<ItemSaveResult | null | undefined>;
  refresh: () => void;
  pending?: ((key: string) => PendingCommand | null | undefined) | undefined;
  today?: (() => string) | undefined;
  textDraft?: ((deal: string, item: string) => TextDraft | null | undefined) | undefined;
};

export function mountDealItemSheet({
  document,
  read,
  send,
  refresh,
  pending = () => null,
  today = () => "",
  textDraft = (deal, item) => privateSession()?.textDraft("deal-item", deal, item),
}: DealItemSheetOptions) {
  const { el } = domElements(document);
  const dialog = document.createElement("dialog");
  dialog.className = "dialog deal-item-sheet";
  dialog.setAttribute("aria-labelledby", "dealItemTitle");
  const title = el("h2", { id: "dealItemTitle" });
  const body = el("div", { class: "dialog-body", "data-item-body": "" });
  dialog.replaceChildren(
    ...childNodes([
      el(
        "header",
        null,
        title,
        el("button", { class: "btn icon-btn", type: "button", "aria-label": "Close item", "data-close-item": "" }, "×"),
      ),
      body,
    ]),
  );
  document.body.append(dialog);
  let selected: ItemSelection | null = null;
  let sequence = 0;
  let trigger: HTMLElement | null = null;
  let baseVersion: number | undefined;
  const same = (selection: ItemSelection) => selected === selection && dialog.open;
  const operationKey = (verb: string, selection: ItemSelection) => `${verb}:${selection.deal}:${selection.item}`;
  const draftFor = (selection: ItemSelection) => (selection.draft ??= textDraft(selection.deal, selection.item));
  const statusLine = () => body.querySelector("[data-item-status]");
  function writeDraft(selection: ItemSelection, text: string) {
    selection.text = text;
    draftFor(selection)?.write(text, { evictOnFailure: true });
  }
  function syncPending(selection: ItemSelection) {
    const completion = pending(operationKey("complete-deal-item", selection));
    const textarea = body.querySelector("textarea");
    const submit = body.querySelector<HTMLButtonElement>('[type="submit"]');
    const done = body.querySelector<HTMLButtonElement>("[data-complete-item]");
    if (completion) {
      if (textarea) textarea.readOnly = true;
      if (submit) submit.disabled = true;
      if (done) {
        done.textContent = "Check outcome";
        done.disabled = completion.status === "pending";
      }
    }
  }
  function offerReload(message: string) {
    const button = body.querySelector<HTMLButtonElement>("[data-complete-item]");
    button?.removeAttribute("data-complete-item");
    button?.setAttribute("data-retry-item", "");
    if (button) button.textContent = "Reload item";
    const status = statusLine();
    if (status) status.textContent = message;
    return button;
  }
  function paint(selection: ItemSelection, item: DealItem, message: string, day: string) {
    title.textContent = item.title;
    body.replaceChildren(...renderDealItemDetail(document, item, { today: day }));
    selection.text ??= draftFor(selection)?.read() ?? "";
    const textarea = body.querySelector("textarea");
    if (textarea) textarea.value = selection.text;
    const status = statusLine();
    if (status) status.textContent = message;
    syncPending(selection);
  }
  async function load(selection: ItemSelection, message = "") {
    const ticket = ++sequence;
    try {
      const detail = await read(selection.deal);
      if (!same(selection) || ticket !== sequence) return;
      const item = (detail.items || detail.deal.items || []).find((row) => row.id === selection.item);
      if (!item) throw new Error("Item unavailable");
      baseVersion = undefined;
      if (detail.next_deal_saves === true && item.status === "open") {
        const version = detail.next_actions?.find((step) => step.id === item.id)?.change_id;
        if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0)
          throw new Error("Invalid item version");
        baseVersion = version;
      }
      paint(selection, item, message, detail.deal && isClosedDeal(detail.deal) ? "" : today());
    } catch {
      if (same(selection) && ticket === sequence) {
        const reload = el("button", { type: "button", class: "btn" }, "Retry");
        reload.dataset.retryItem = "";
        body.replaceChildren(el("p", { role: "status" }, "Item unavailable."), reload);
      }
    }
  }
  dialog.addEventListener("input", (event) => {
    const target = event.target;
    const textAreaCtor =
      document.defaultView?.HTMLTextAreaElement ??
      (typeof HTMLTextAreaElement === "function" ? HTMLTextAreaElement : null);
    if (selected && textAreaCtor && target instanceof textAreaCtor) writeDraft(selected, target.value);
  });
  const controls = () => body.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>("button,textarea");
  async function save() {
    const verb = "complete-deal-item";
    const selection = selected;
    if (!selection || body.getAttribute("aria-busy") === "true") return;
    const key = operationKey(verb, selection);
    const retained = pending(key);
    const args = retained?.request ?? {
      deal: selection.deal,
      item_id: selection.item,
      ...(baseVersion !== undefined && { base_version: baseVersion }),
    };
    body.setAttribute("aria-busy", "true");
    controls().forEach((node) => {
      node.disabled = true;
    });
    let result: ItemSaveResult | null | undefined;
    try {
      result = await send(key, { verb, args, summary: "Complete item" });
    } catch {
      result = { message: "Change not confirmed. Check outcome before trying again." };
    }
    if (result?.status === "ok") {
      if (same(selection)) writeDraft(selection, "");
      refresh();
    }
    const visible = selected;
    if (!visible || !dialog.open || visible.deal !== selection.deal || visible.item !== selection.item) return;
    body.removeAttribute("aria-busy");
    if (result?.status === "ok") await load(visible, "Item marked done");
    else if (body.querySelector("[data-complete-item]")) showUnsaved(visible, result);
  }
  function showUnsaved(visible: ItemSelection, result: ItemSaveResult | null | undefined) {
    controls().forEach((node) => {
      node.disabled = false;
    });
    const submit = body.querySelector<HTMLButtonElement>('[type="submit"]');
    if (submit) submit.disabled = true;
    if (result?.code === "version_conflict") {
      offerReload(result.hint || "This item changed while it was open. Reload it before marking it done.")?.focus();
      return;
    }
    const status = statusLine();
    if (status) status.textContent = result?.message || "Change not confirmed";
    syncPending(visible);
    if (result?.status === "failed") return;
    const textarea = body.querySelector("textarea");
    if (textarea) textarea.readOnly = true;
    const button = body.querySelector("[data-complete-item]");
    if (button) button.textContent = "Check outcome";
  }
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
  });
  dialog.addEventListener("click", (event) => {
    const target = event.target;
    const elCtor = document.defaultView?.Element ?? (typeof Element === "function" ? Element : null);
    if (!elCtor || !(target instanceof elCtor)) return;
    if (target.closest("[data-close-item]")) dialog.close();
    if (target.closest("[data-complete-item]")) void save();
    if (target.closest("[data-retry-item]")) {
      body.replaceChildren(...childNodes(el("p", { role: "status" }, "Updating…")));
      if (selected) void load(selected);
    }
  });
  dialog.addEventListener("close", () => {
    if (selected) writeDraft(selected, "");
    const deal = selected?.deal;
    selected = null;
    ++sequence;
    const fallback = [...document.querySelectorAll<HTMLElement>(".kanban-card")]
      .find((card) => card.dataset.id === deal)
      ?.querySelector<HTMLElement>(".card-open");
    (trigger?.isConnected ? trigger : fallback)?.focus();
  });
  return {
    open(deal: string, item: string, element: HTMLElement | null = null) {
      const selection = { deal, item };
      selected = selection;
      trigger = element;
      body.removeAttribute("aria-busy");
      body.replaceChildren(...childNodes(el("p", { role: "status" }, "Updating…")));
      title.textContent = "Deal item";
      if (!dialog.open) dialog.showModal();
      void load(selection);
    },
  };
}
