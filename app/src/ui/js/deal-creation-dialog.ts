import { icon } from "../primitives/index.ts";
import type { showToast } from "./toast.ts";
import { uuidv4 } from "./uuid.ts";
import { formatCalendarDate } from "./visual-system.ts";

type DealClientChoice = {
  id: string;
  name: string;
  renewal?: { lease: string; version: string; address: string; decision: string };
};
type PickerProspect = {
  party_id: string;
  name: string;
  review?: { client?: DealClientChoice; details: string[] };
};
type ProspectDetail = Pick<PickerProspect, "party_id" | "name"> & {
  owner: string | null;
  latest_note: { summary: string | null } | null;
  review: { changeId: number; client: DealClientChoice | undefined; details: string[] } | undefined;
};
type ProspectConversion = { prospect: ProspectDetail; completed: () => void };
type PickerProps = {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  onPick: () => void;
  leaseDate: (day: string | null) => string | null;
  labels: { kind: string; reason: string };
} & ({ prospect: PickerProspect; client?: never } | { prospect?: never; client?: DealClientChoice });
type MountClientPicker = (host: HTMLElement, props: PickerProps) => () => void;
type ReadRenewalClient = (params: URLSearchParams, signal: AbortSignal) => Promise<DealClientChoice | undefined>;

export type DealCreationRequest = {
  [field: string]: unknown;
  name: string;
  client: string;
  owner: string;
  client_id?: FormDataEntryValue | undefined;
  prospect_id?: string | undefined;
  seen_lease_version_id?: FormDataEntryValue | undefined;
  next_deal_save: boolean;
  idempotency_key: string;
};
export type DealCreationReceipt = { status?: string; deal_id?: string; deal?: { id?: string } } | null | undefined;

type DealCreationDialogPorts = {
  document: Document;
  getSelfActor: () => string | null;
  getNextDealSaves: () => boolean;
  renewalBlocked: () => boolean;
  loadRenewalClient: () => Promise<ReadRenewalClient>;
  loadDealClientPicker: () => Promise<MountClientPicker>;
  fetchRead: PickerProps["request"];
  pickerLabels: PickerProps["labels"];
  createDeal: (request: DealCreationRequest) => Promise<DealCreationReceipt>;
  selectBoardOwner: (owner: string) => void;
  writeHistory: (url: URL) => void;
  loadBoard: () => Promise<unknown>;
  showBoard: () => void;
  openWorkspace: (id: string) => Promise<unknown>;
  showToast: (...args: Parameters<typeof showToast>) => void;
  reportDealFailure: (operation: string, error: unknown) => void;
  escapeSelector: (value: string) => string;
};

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
const formText = (value: FormDataEntryValue | undefined) => (typeof value === "string" ? value.trim() : "");

function pickerProspect({ review, ...prospect }: ProspectDetail): PickerProspect {
  if (!review) return prospect;
  const { client, details } = review;
  return { ...prospect, review: { details, ...(client && { client }) } };
}

export function refusedCreationText(error: unknown, request: Pick<DealCreationRequest, "client" | "next_deal_save">) {
  const clientOptions = "Check the spelling or pick an existing client.";
  const reasons: Record<string, string> = {
    deal_save_unavailable: "Adding a deal is temporarily unavailable.",
    subject_not_found: `There’s no client named “${request.client}”. ${clientOptions}`,
    not_a_client: `“${request.client}” is not an existing client. ${clientOptions}`,
    needs_disambiguation: "More than one client matches. Use the client reference.",
    deal_name_exists: "A deal with this name already exists. Open it or enter a distinct name for another location.",
    version_conflict: "The lead changed. Reopen it to review the latest facts.",
    link_conflict: "Use the client already linked to this lead.",
  };
  const payload = field(error, "payload");
  return (
    String(field(error, "creationHint") || "") ||
    String(((request.next_deal_save || field(payload, "error") === "reload_deals") && field(payload, "hint")) || "") ||
    reasons[String(field(payload, "error"))] ||
    "Deal creation was refused. Check the client, name, type, and stage."
  );
}

export function createDealCreationDialog(ports: DealCreationDialogPorts) {
  const { document } = ports;
  const FormData = document.defaultView?.FormData ?? globalThis.FormData;
  function find<T extends HTMLElement = HTMLElement>(id: string): T {
    const element = document.querySelector<T>(`#${id}`);
    if (!element) throw new TypeError(`Missing #${id}`);
    return element;
  }

  let dealCreation: DealCreationRequest | null = null;
  let nextDealCreation = false;
  let prospectConversion: ProspectConversion | null = null;
  let unmountDealClientPicker: (() => void) | undefined;
  let creatingDeal = false;
  function syncDealCreation() {
    find<HTMLFieldSetElement>("addDealFields").disabled = creatingDeal || Boolean(dealCreation);
    find<HTMLButtonElement>("addDealSubmit").disabled = creatingDeal;
    find<HTMLButtonElement>("addDealCancel").disabled = creatingDeal;
    find("addDealSubmit").textContent = creatingDeal
      ? "Saving…"
      : dealCreation
        ? "Check creation outcome"
        : "Create deal";
  }

  async function reviewRenewal(params: URLSearchParams) {
    try {
      const renewalClient = await ports.loadRenewalClient();
      const client = ports.getNextDealSaves() && (await renewalClient(params, AbortSignal.timeout(10_000)));
      if (ports.renewalBlocked()) return;
      if (!client) return ports.showToast("Refresh Renewals in Clients before creating a deal.", { error: true });
      await openAddDeal(client);
    } catch (error) {
      ports.reportDealFailure("read lease for renewal", error);
      ports.showToast("Could not check that lease. Refresh Renewals in Clients.", { error: true });
    }
  }

  async function openAddDeal(client: DealClientChoice | null = null, conversion: ProspectConversion | null = null) {
    const dialog = find<HTMLDialogElement>("addDealDialog");
    if (dialog.open) return;
    if (!dealCreation && !(await resetAddDealForm(dialog, client, conversion))) return;
    syncDealCreation();
    dialog.showModal();
  }
  // False when the client picker failed to load or the dialog opened while it loaded.
  async function resetAddDealForm(
    dialog: HTMLDialogElement,
    client: DealClientChoice | null,
    conversion: ProspectConversion | null,
  ) {
    const prospect = conversion?.prospect;
    const next = ports.getNextDealSaves();
    const usePicker = Boolean(prospect || next);
    let mountDealClientPicker: MountClientPicker | undefined;
    if (usePicker) {
      try {
        mountDealClientPicker = await ports.loadDealClientPicker();
      } catch {
        ports.showToast("Could not open Add deal. Try again.", { error: true });
        return false;
      }
      if (dialog.open) return false;
    }

    prospectConversion = conversion;
    nextDealCreation = next;
    unmountDealClientPicker?.();
    find<HTMLFormElement>("addDealForm").reset();
    find("addDealLegacyClient").hidden = usePicker;
    find<HTMLInputElement>("addDealClient").disabled = usePicker;
    const picker = find("addDealClientPicker");
    picker.hidden = !usePicker;
    unmountDealClientPicker = mountDealClientPicker?.(picker, {
      ...(prospect ? { prospect: pickerProspect(prospect) } : client ? { client } : {}),
      labels: ports.pickerLabels,
      request: ports.fetchRead,
      leaseDate: formatCalendarDate,
      onPick: () => {
        find("addDealError").textContent = "";
      },
    });
    fillAddDealFields(dialog, { client, prospect, next, usePicker });
    return true;
  }
  function fillAddDealFields(
    dialog: HTMLDialogElement,
    {
      client,
      prospect,
      next,
      usePicker,
    }: { client: DealClientChoice | null; prospect: ProspectDetail | undefined; next: boolean; usePicker: boolean },
  ) {
    find<HTMLSelectElement>("addDealOwner").value = prospect ? (prospect.owner ?? "") : ports.getSelfActor() || "joe";
    find("addDealStageLabel").textContent = usePicker ? "Phase" : "Stage";
    find<HTMLSelectElement>("addDealStage").selectedIndex = prospect ? 0 : 1;
    const legacyType = find<HTMLSelectElement>("addDealType");
    dialog.classList.toggle("add-deal-with-terms", next);
    find("addDealTypeField").hidden = next;
    legacyType.disabled = next;
    legacyType.selectedIndex = 1;
    if (prospect) {
      find<HTMLInputElement>("addDealName").value = prospect.name;
      find<HTMLTextAreaElement>("addDealNotes").value = prospect.latest_note?.summary ?? "";
    } else if (client) {
      find<HTMLInputElement>("addDealClient").value = client.name;
      find<HTMLInputElement>("addDealName").value = client.renewal ? `${client.name} · Renewal` : client.name;
    }
    find("addDealError").textContent = "";
  }
  // Null when the form is incomplete; the error box then says what is missing.
  function draftDealCreation(errorBox: HTMLElement): DealCreationRequest | null {
    const { client_id, kind, reason, renews_lease_id, referred_by_party_id, ...fields } = Object.fromEntries(
      new FormData(find<HTMLFormElement>("addDealForm")),
    );
    const args = {
      ...fields,
      name: formText(fields.name),
      client: formText(fields.client),
      notes: formText(fields.notes),
    };
    if (!args.name || !args.client) {
      errorBox.textContent = "Enter a deal name and an existing client.";
      errorBox.focus();
      return null;
    }
    if ((nextDealCreation || prospectConversion) && !client_id) {
      errorBox.textContent = "Choose a client from the matches.";
      errorBox.focus();
      return null;
    }
    return {
      ...args,
      owner: formText(fields.owner),
      client_id,
      prospect_id: prospectConversion?.prospect.party_id,
      seen_prospect_change_id: prospectConversion?.prospect.review?.changeId,
      kind: kind || undefined,
      reason: reason || undefined,
      renews_lease_id,
      referred_by_party_id: formText(referred_by_party_id) || undefined,
      lane: "territory",
      next_deal_save: nextDealCreation,
      idempotency_key: uuidv4(),
    };
  }
  async function submitDeal(event: SubmitEvent) {
    event.preventDefault();
    if (creatingDeal) return;
    const errorBox = find("addDealError");
    if (!dealCreation) {
      const draft = draftDealCreation(errorBox);
      if (!draft) return;
      dealCreation = draft;
    }
    const request = dealCreation;
    creatingDeal = true;
    syncDealCreation();
    errorBox.textContent = "";
    try {
      const result = await ports.createDeal(request);
      if (result?.status !== "ok") throw new Error("Creation receipt unavailable");
      dealCreation = null;
      ports.selectBoardOwner(request.owner);
      const url = new URL(document.URL);
      url.searchParams.set("owner", request.owner);
      url.searchParams.delete("filter");
      url.searchParams.delete("renew");
      url.searchParams.delete("leaseVersion");
      if (request.prospect_id) {
        url.searchParams.delete("prospect");
        url.searchParams.delete("focus");
      }
      ports.writeHistory(url);
      await ports.loadBoard();
      ports.showBoard();
      find<HTMLDialogElement>("addDealDialog").close();
      const id = result.deal_id || result.deal?.id;
      if (request.prospect_id || request.seen_lease_version_id) {
        if (request.prospect_id) prospectConversion?.completed();
        if (id) await ports.openWorkspace(id);
      } else
        document
          .querySelector<HTMLElement>(`.kanban-card[data-id="${ports.escapeSelector(id || "")}"] .card-open`)
          ?.focus();
      ports.showToast("Deal created");
    } catch (error) {
      if (field(error, "creationRefused")) {
        dealCreation = null;
        errorBox.textContent = refusedCreationText(error, request);
      } else
        errorBox.textContent =
          "Creation not confirmed. The original request is retained. Check creation outcome to finish the same deal, owner, and notes.";
      errorBox.focus();
    } finally {
      creatingDeal = false;
      syncDealCreation();
    }
  }

  function wire(phases: DocumentFragment) {
    find<HTMLSelectElement>("addDealStage").replaceChildren(phases);
    find("addDealOpen").prepend(icon("plus", 16, document));
    find("addDealOpen").addEventListener("click", () => openAddDeal());
    find<HTMLFormElement>("addDealForm").addEventListener("submit", submitDeal);
    find("addDealCancel").addEventListener("click", () => find<HTMLDialogElement>("addDealDialog").close());
    find<HTMLDialogElement>("addDealDialog").addEventListener("cancel", (event) => {
      if (creatingDeal) event.preventDefault();
    });
    find<HTMLDialogElement>("addDealDialog").addEventListener("close", () => {
      if (!dealCreation && !find<HTMLDialogElement>("addDealDialog").open) {
        unmountDealClientPicker?.();
        unmountDealClientPicker = undefined;
      }
      // The close event fires after a save has already focused the new card.
      const active = document.activeElement;
      if (
        prospectConversion ||
        (active !== document.body && !find<HTMLDialogElement>("addDealDialog").contains(active))
      )
        return;
      find("addDealOpen").focus();
    });
  }

  return { wire, openAddDeal, reviewRenewal };
}
