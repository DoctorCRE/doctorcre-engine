import {
  type CaptureProposal,
  type CaptureSave,
  type CaptureSubject,
  type CaptureSubjects,
  type CaptureTarget,
  defaultTarget,
  planSave,
  proposeCapture,
  resolveCaptureSubject,
  selectSubject,
  undoRequest,
} from "../../../shared/capture.ts";
import type { SearchRecords } from "../../../shared/search.ts";
import { readSearchRecords } from "./directory-readers.ts";
import { reportAppFailure } from "./failure-report.ts";

type RecordSave = Extract<CaptureSave, { route: "next-steps" | "activities" }>;
type Receipt = { next_step_id?: string; change_id?: number | null };
type Undo = NonNullable<ReturnType<typeof undoRequest>>;

export type CaptureHost = {
  active(): CaptureSubject | null;
  find(name: string): Promise<Pick<SearchRecords, "parties" | "deals"> | null>;
  save(save: RecordSave): Promise<Receipt | "open-step" | null>;
  undo(request: Undo): Promise<"undone" | "changed" | "refused">;
  openCriticalDate(subject: CaptureSubject): boolean;
};

const kindLabels: Record<CaptureProposal["kind"], string> = {
  note: "Note",
  task: "Task",
  private_reminder: "Private reminder",
  date_review: "Date review",
};

const subjectLabel = ({ name, roles, city, kind }: CaptureSubject) =>
  [name, kind === "deal" ? "Deal" : roles.join(", "), city].filter(Boolean).join(" · ");

type Post = { ok: true; data: unknown } | { ok: false; error?: string };
export type CaptureTransport = Pick<CaptureHost, "active" | "openCriticalDate"> & {
  find(name: string): Promise<unknown>;
  post(path: string, receipt: string, body: object): Promise<Post>;
};

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function createCaptureHost(transport: CaptureTransport): CaptureHost {
  return {
    active: transport.active,
    openCriticalDate: transport.openCriticalDate,
    async find(name) {
      return readSearchRecords(await transport.find(name));
    },
    async save(plan) {
      const step = plan.route === "next-steps";
      const result = await transport.post(
        `/api/engine/${plan.route}`,
        step ? "next_step_id" : "activity_id",
        plan.body,
      );
      if (!result.ok) return result.error === "open_step_exists" ? "open-step" : null;
      if (!object(result.data)) return null;
      const { next_step_id, change_id } = result.data;
      return {
        ...(typeof next_step_id === "string" && { next_step_id }),
        ...(typeof change_id === "number" && { change_id }),
      };
    },
    async undo({ path, body }) {
      const result = await transport.post(`/api/engine/${path}`, "next_step_id", body);
      if (result.ok) return "undone";
      return result.error === "version_conflict" ? "changed" : "refused";
    },
  };
}

export function capturePanel(root: Document, host: CaptureHost, close: () => void) {
  const panel = root.createElement("div");
  panel.className = "quick-capture";
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
    const element = root.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (label: string, run: () => void) => {
    const control = make("button", label);
    control.type = "button";
    control.className = "v2-btn v2-btn--quiet";
    control.addEventListener("click", run);
    return control;
  };
  const status = make("p");
  status.setAttribute("role", "status");

  const aboutLabel = make("label", "About");
  const about = make("input");
  about.className = "v2-field";
  about.value = host.active()?.name ?? "";
  aboutLabel.append(about);
  const wordsLabel = make("label", "Say or type a note, reminder or tasks");
  const words = make("textarea");
  words.rows = 5;
  words.maxLength = 10000;
  wordsLabel.append(words);
  const review = make("button", "Review");
  review.type = "submit";
  review.className = "v2-btn v2-btn--secondary";
  const cancel = button("Cancel", close);
  const footer = make("footer");
  footer.className = "v2-pane-actions";
  footer.append(cancel, review);
  const results = make("div");
  const fields = make("div");
  fields.append(aboutLabel, wordsLabel, status, results);
  const form = make("form");
  form.append(fields, footer);
  panel.append(form);

  async function subjects(): Promise<CaptureSubjects | null> {
    const active = host.active();
    if (active && about.value.trim() === active.name) return { status: "one", subject: active };
    if (!about.value.trim()) return { status: "none" };
    const records = await host.find(about.value.trim());
    return records && resolveCaptureSubject(records, about.value);
  }

  async function saveRecord(plan: RecordSave, row: HTMLElement, note: HTMLElement) {
    const receipt = await host.save(plan).catch((error) => {
      reportAppFailure("Could not save a Quick Add item.", error);
      return null;
    });
    if (receipt === "open-step") {
      note.textContent = " You already have an open step for this record. Finish it before adding another.";
      return false;
    }
    if (!receipt) {
      note.textContent = " Could not save.";
      return false;
    }
    note.textContent = " Saved.";
    if (!receipt.next_step_id) return true;
    const undo = undoRequest({ next_step_id: receipt.next_step_id, change_id: receipt.change_id ?? null });
    if (!undo) return true;
    const undoButton = button("Undo", async () => {
      undoButton.disabled = true;
      const outcome = await host.undo(undo).catch((error): "refused" => {
        reportAppFailure("Could not undo a Quick Add item.", error);
        return "refused";
      });
      note.textContent = {
        undone: " Undone.",
        changed: " Someone edited this since. It was left as it is.",
        refused: " Could not undo.",
      }[outcome];
      if (outcome === "undone") undoButton.remove();
    });
    row.append(undoButton);
    return true;
  }

  function showProposals(proposals: CaptureProposal[], found: CaptureSubjects) {
    let chosen: string | undefined;
    const list = make("div");
    const rows = proposals.map((proposal) => {
      const row = make("div");
      const include = make("input");
      include.type = "checkbox";
      include.checked = true;
      include.setAttribute("aria-label", `Save ${kindLabels[proposal.kind].toLowerCase()}`);
      const detail = [
        proposal.kind !== "note" && proposal.kind !== "date_review" && proposal.due_on && `Due ${proposal.due_on}`,
        proposal.kind !== "note" && proposal.kind !== "date_review" && proposal.repeat_cadence?.replaceAll("_", " "),
      ].filter(Boolean);
      const label = make("label");
      label.append(include, make("strong", kindLabels[proposal.kind]), make("span", ` ${proposal.text}`));
      row.append(label);
      if (detail.length) row.append(make("small", ` (${detail.join(", ")})`));
      let due: HTMLInputElement | undefined;
      if ("repeat_cadence" in proposal && proposal.repeat_cadence && !proposal.due_on) {
        due = make("input");
        due.type = "date";
        due.className = "v2-field";
        const dueLabel = make("label", "Due date");
        dueLabel.append(due);
        row.append(dueLabel);
      }
      const file = make("input");
      file.type = "checkbox";
      if (proposal.kind === "private_reminder") {
        const fileLabel = make("label", "File on the record");
        fileLabel.prepend(file);
        row.append(make("small", " Only you see this."), fileLabel);
      }
      const note = make("small");
      row.append(note);
      list.append(row);
      const markSaved = () => {
        include.checked = false;
        include.disabled = true;
        file.disabled = true;
        if (due) due.disabled = true;
      };
      return { proposal, include, file, due, row, note, markSaved };
    });
    const picks = make("fieldset");
    if (found.status === "choose") {
      picks.append(make("legend", "Several records have this name. Choose one."));
      for (const subject of found.subjects) {
        const label = make("label", subjectLabel(subject));
        const radio = make("input");
        radio.type = "radio";
        radio.name = "capture-subject";
        radio.addEventListener("change", () => {
          chosen = subject.id;
          save.disabled = false;
        });
        label.prepend(radio);
        picks.append(label);
      }
    }
    const save = make("button", "Save");
    save.type = "button";
    save.className = "v2-btn v2-btn--primary";
    save.disabled = found.status === "choose";
    save.addEventListener("click", async () => {
      const subject = selectSubject(found, chosen);
      save.disabled = true;
      review.disabled = true;
      picks.disabled = true;
      // eslint-disable-next-line no-restricted-syntax -- Saves run once per typed line, in order, with no polling or re-read.
      for (const { proposal, include, file, due, row, note, markSaved } of rows) {
        if (!include.checked) continue;
        const target: CaptureTarget | null =
          proposal.kind === "private_reminder" && file.checked && subject
            ? { scope: "record", subject }
            : defaultTarget(proposal, subject);
        if (!target) {
          note.textContent = " Choose a record first.";
          continue;
        }
        const plan = planSave(
          due?.value && "due_on" in proposal ? { ...proposal, due_on: due.value } : proposal,
          target,
        );
        if (plan.route === "none") note.textContent = " Kept private. Nothing was filed.";
        else if (plan.route === "needs-due-date") note.textContent = " Add a due date to repeat this.";
        else if (plan.route === "critical-date") {
          note.textContent =
            target.scope === "record" && host.openCriticalDate(target.subject)
              ? " Opened the critical date form."
              : " Critical dates are saved on a deal.";
        } else if (await saveRecord(plan, row, note)) markSaved();
      }
      save.disabled = rows.every(({ include }) => include.disabled);
      picks.disabled = save.disabled;
      review.disabled = rows.some(({ include }) => include.disabled);
      about.readOnly = review.disabled;
      words.readOnly = review.disabled;
    });
    results.replaceChildren(list, ...(found.status === "choose" ? [picks] : []));
    footer.replaceChildren(cancel, review, save);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const proposals = proposeCapture(words.value);
    if (!proposals.length) return;
    status.textContent = "Finding the record…";
    const found = await subjects().catch((error) => {
      reportAppFailure("Could not look up a Quick Add record.", error);
      return null;
    });
    if (!found) {
      status.textContent = "Could not look up that record. Try again.";
      return;
    }
    if (found.status === "none" && proposals.some((proposal) => proposal.kind !== "private_reminder")) {
      status.textContent = "No record has that name. Check the name or open the record first.";
      return;
    }
    status.textContent = "";
    showProposals(proposals, found);
  });
  return panel;
}
