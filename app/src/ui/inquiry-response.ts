import { z } from "zod";
import { dom } from "./dom.ts";

// Zod probes dynamic code support when compiling object schemas unless jitless is set.
z.config({ jitless: true });

const actions = {
  claim: "Take this request",
  zone: "Confirm time zone",
  email: "Log a manual email",
  call: "Log a call",
  text: "Log a manual text",
  reached: "Reached the prospect",
  replied: "Prospect replied",
  opt_out: "Record opt-out for this contact",
  prepared: "Review prepared",
  reviewed: "Checked the review",
  delivered: "Log actual delivery",
};

export const responseSchema = z.object({
  revision: z.number().int().nonnegative(),
  owner: z.string().nullable(),
  actions: z.array(
    z.enum([
      "claim",
      "zone",
      "email",
      "call",
      "text",
      "reached",
      "replied",
      "opt_out",
      "prepared",
      "reviewed",
      "delivered",
    ]),
  ),
  next: z.string(),
  zone: z.string().nullable(),
  target_at: z.iso.datetime({ offset: true }),
  first_attempt_at: z.iso.datetime({ offset: true }).nullable(),
  late: z.boolean(),
  deliverable: z.string(),
  draft: z.string().nullable(),
  evidence: z.string().nullable(),
  stage: z.string(),
});

const time = (instant: string) =>
  new Date(instant).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });

// Mirrors the Engine's calling hours so an open pane stops offering a call when they end.
export function callWindowOpen(zone: string) {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", hourCycle: "h23" }).format(new Date()),
  );
  return hour >= 8 && hour < 20;
}

export function responseCard(
  doc: Document,
  response: z.infer<typeof responseSchema>,
  save: (action: string, detail?: string) => Promise<void>,
) {
  const { el } = dom(doc);
  const block = el(
    "div",
    { class: "inquiry-response" },
    el("strong", null, response.owner ?? "Unclaimed", " · ", response.stage),
    el(
      "p",
      null,
      "Five-minute target · ",
      time(response.target_at),
      el(
        "span",
        { "data-response-target": response.first_attempt_at ? null : response.target_at },
        response.late ? " · Missed" : "",
      ),
    ),
    response.first_attempt_at && el("p", null, "First response · ", time(response.first_attempt_at)),
    el(
      "p",
      null,
      response.next,
      response.zone ? (response.zone === "America/Chicago" ? " · Central" : " · Eastern") : "",
    ),
    el("p", null, response.deliverable),
    response.evidence && el("p", null, "Review sources · ", response.evidence),
    response.draft && el("details", null, el("summary", null, "Email draft"), el("p", null, response.draft)),
  );
  if (!response.actions.length) return block;
  const choice = el(
    "select",
    { "aria-label": "Response action", required: "" },
    el("option", { value: "" }, "Choose an action"),
    response.actions.map((value) => el("option", { value }, actions[value])),
  );
  const extra = el("div", null);
  const status = el("span", { role: "status" });
  const submit = el("button", { type: "submit", class: "v2-btn v2-btn--secondary" }, "Record");
  const form = el("form", null, choice, extra, el("div", { class: "inquiry-actions" }, submit, status));
  choice.addEventListener("change", () => {
    extra.replaceChildren();
    const action = choice.value;
    if (action === "zone")
      extra.append(
        el(
          "select",
          { required: "", "aria-label": "Verified time zone" },
          el("option", { value: "" }, "Confirm prospect’s time zone"),
          el("option", { value: "America/New_York" }, "Eastern"),
          el("option", { value: "America/Chicago" }, "Central"),
        ),
      );
    if (action === "prepared" || action === "delivered")
      extra.append(
        el(
          "label",
          null,
          action === "prepared" ? "Verified source references" : "Delivery evidence reference",
          el("input", { required: "", maxlength: 300, autocomplete: "off" }),
        ),
      );
    if (action === "opt_out")
      extra.append(el("p", null, "This will stop contact across all addresses for this person."));
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled || !choice.value) return;
    submit.disabled = true;
    status.textContent = "Saving…";
    try {
      await save(
        choice.value,
        extra.querySelector<HTMLInputElement | HTMLSelectElement>("input, select")?.value.trim(),
      );
      status.textContent = "Recorded.";
    } catch {
      status.textContent = "Couldn’t save. Refresh and check the request.";
      submit.disabled = false;
    }
  });
  block.append(form);
  return block;
}
