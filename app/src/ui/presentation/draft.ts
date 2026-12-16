import type { Candidate, CandidateInput, PresentationDraft } from "../../../../shared/presentation-wire.ts";
import { dom } from "../dom.ts";
import { createPresentationWorkspace, PresentationRequestError, type PresentationWorkspace } from "./workspace.ts";

const offerings = [
  ["lease", "Lease"],
  ["sale", "Sale"],
  ["sale_and_lease", "Sale and lease"],
] as const;

export function mountPresentationDraft(host: HTMLElement, workspace: PresentationWorkspace) {
  const { el } = dom(host.ownerDocument);
  const status = el("p", { role: "status" });
  const rows = el("ol", { "aria-label": "Website order" });
  const properties = el("select", { name: "property" });
  const address = el("input", { name: "address", required: "", maxlength: 300 });
  const suite = el("input", { name: "suite", maxlength: 300 });
  const offering = el(
    "select",
    { name: "offering" },
    offerings.map(([value, label]) => el("option", { value }, label)),
  );
  const note = el("textarea", { name: "websiteNote", maxlength: 2400 });
  const noteField = el("label", { hidden: "" }, "Website note", note);
  const submit = el("button", { type: "submit", class: "btn" }, "Stage property");
  const cancel = el("button", { type: "button", class: "btn btn-quiet", hidden: "" }, "Cancel edit");
  const reload = el("button", { type: "button", class: "btn btn-quiet", hidden: "" }, "Load draft");
  const form = el(
    "form",
    null,
    el("label", null, "Linked property", properties),
    el("label", null, "Street address", address),
    el("label", null, "Suite", suite),
    el("label", null, "Offering", offering),
    noteField,
    el("div", { class: "deal-client-portal-line" }, submit, cancel),
  );
  let editing: { candidate: Candidate; revision: number } | undefined;
  let rowKey = crypto.randomUUID();
  let busy = false;

  function linkedProperty() {
    return workspace.draft?.properties.find(({ id }) => id === properties.value);
  }

  function select(candidate?: Candidate, revision = 0) {
    editing = candidate && { candidate, revision };
    properties.disabled = Boolean(candidate);
    properties.value = candidate?.propertyId ?? "";
    address.value = candidate?.identity.address.street ?? "";
    suite.value = candidate?.identity.suite ?? "";
    offering.value = candidate?.offering ?? "lease";
    note.value = candidate?.websiteNote ?? "";
    noteField.hidden = !candidate;
    cancel.hidden = !candidate;
    submit.textContent = candidate ? "Save property" : "Stage property";
  }

  function setBusy(value: boolean) {
    busy = value;
    submit.disabled = value || !workspace.draft;
    for (const button of rows.querySelectorAll("button")) {
      button.disabled = value;
    }
  }

  async function action(save: () => Promise<unknown>, after?: () => void) {
    if (busy) return;
    setBusy(true);
    try {
      await save();
      after?.();
    } catch (error) {
      if (error instanceof PresentationRequestError && error.status === 409) {
        const draft = workspace.draft;
        const candidate = editing && draft?.presentation.candidates[editing.candidate.id];
        if (candidate && draft) editing = { candidate, revision: draft.revision };
        status.textContent = "Another partner changed the draft. Review the latest order and apply your changes again.";
      } else {
        status.textContent = "Could not save. Try again.";
      }
    } finally {
      setBusy(false);
    }
  }

  function showDraft({ revision, properties: linked, presentation }: PresentationDraft) {
    const chosen = properties.value;
    properties.replaceChildren(
      el("option", { value: "" }, "Enter a property"),
      ...linked.map(({ id, address, name }) => el("option", { value: id }, name ? `${name} · ${address}` : address)),
    );
    properties.value = linked.some(({ id }) => id === chosen) ? chosen : "";
    const { candidates, websiteOrder } = presentation;
    rows.replaceChildren(
      ...websiteOrder.flatMap((id, position) => {
        const candidate = candidates[id];
        if (!candidate) return [];
        const { address, suite } = candidate.identity;
        const title = suite ? `${address.street}, Suite ${suite}` : address.street;
        const edit = el("button", { type: "button", class: "btn btn-quiet" }, title);
        edit.addEventListener("click", () => select(candidate, revision));
        const controls = [position - 1, position + 1].flatMap((target) => {
          const adjacent = websiteOrder[target];
          if (!adjacent) return [];
          const label = target < position ? "Move up" : "Move down";
          const move = el(
            "button",
            { type: "button", class: "btn btn-quiet", "aria-label": `${label} ${title}` },
            label,
          );
          move.addEventListener("click", () => {
            const order = [...websiteOrder];
            order[position] = adjacent;
            order[target] = id;
            void action(() => workspace.edit([{ op: "setWebsiteOrder", candidateIds: order }], revision));
          });
          return [move];
        });
        const drop = el(
          "button",
          { type: "button", class: "btn btn-quiet", "aria-label": `Remove ${title}` },
          "Remove",
        );
        drop.addEventListener(
          "click",
          () =>
            void action(
              () => workspace.edit([{ op: "dropCandidate", candidateId: id }], revision),
              () => {
                if (editing?.candidate.id === id) select();
              },
            ),
        );
        return [el("li", null, el("div", { class: "deal-client-portal-line" }, edit, controls, drop))];
      }),
    );
    status.textContent = revision ? `Draft revision ${revision}` : "No properties staged.";
    setBusy(busy);
  }

  properties.addEventListener("change", () => {
    address.value = linkedProperty()?.address ?? "";
  });
  cancel.addEventListener("click", () => select());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const street = address.value.trim();
    const value = offerings.find(([value]) => value === offering.value)?.[0];
    if (!street || !value) return;
    const identity = {
      ...editing?.candidate.identity,
      address: { ...editing?.candidate.identity.address, street },
      suite: suite.value.trim() || undefined,
    };
    const candidate = editing?.candidate;
    if (candidate) {
      void action(
        () =>
          workspace.edit(
            [
              { op: "setCandidateIdentity", candidateId: candidate.id, identity, offering: value },
              { op: "setWebsiteNote", candidateId: candidate.id, note: note.value.trim() || null },
            ],
            editing?.revision,
          ),
        () => select(),
      );
      return;
    }
    const input: CandidateInput = {
      source: { kind: "partner", rowKey, attestation: "Entered by a partner" },
      identity,
      propertyId: linkedProperty()?.id,
      offering: value,
      facts: {},
      media: [],
    };
    void action(
      () => workspace.stage({ schemaVersion: 1, candidates: [input] }),
      () => {
        rowKey = crypto.randomUUID();
        select();
      },
    );
  });

  async function load() {
    reload.hidden = true;
    status.textContent = "Loading draft…";
    try {
      await workspace.load();
    } catch {
      status.textContent = "Could not load the presentation draft.";
      reload.hidden = false;
    }
  }
  reload.addEventListener("click", () => void load());
  submit.disabled = true;
  host.append(rows, status, reload, form);
  workspace.subscribe(showDraft);
  void load();
}

if (typeof customElements !== "undefined" && !customElements.get("deal-presentation-draft")) {
  customElements.define(
    "deal-presentation-draft",
    class extends HTMLElement {
      #workspace: PresentationWorkspace | undefined;

      connectedCallback() {
        const deal = this.dataset.deal;
        if (!deal || this.#workspace) return;
        const details = dom(this.ownerDocument).el(
          "details",
          { class: "deal-client-portal" },
          dom(this.ownerDocument).el("summary", null, "Build presentation"),
        );
        details.addEventListener("toggle", () => {
          if (!details.open || this.#workspace) return;
          this.#workspace = createPresentationWorkspace(deal);
          mountPresentationDraft(details, this.#workspace);
        });
        this.append(details);
      }

      disconnectedCallback() {
        this.#workspace?.close();
        this.#workspace = undefined;
        this.replaceChildren();
      }
    },
  );
}
