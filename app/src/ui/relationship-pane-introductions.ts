import { dom } from "./dom.ts";
import { readAppResponseJson, reportAppFailure } from "./failure-report.ts";

type Suggestion = {
  id: string;
  version: string;
  quote: string;
  from: string;
  to: string;
  maker: string;
  recipients: string[];
  deal: string;
  date: string;
};

function isSuggestion(value: unknown): value is Suggestion {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    /^[0-9a-f-]{36}$/i.test(value.id) &&
    "version" in value &&
    typeof value.version === "string" &&
    /^[0-9a-f]{64}$/.test(value.version) &&
    "quote" in value &&
    typeof value.quote === "string" &&
    value.quote.trim() !== "" &&
    "from" in value &&
    typeof value.from === "string" &&
    "to" in value &&
    typeof value.to === "string" &&
    "maker" in value &&
    typeof value.maker === "string" &&
    "deal" in value &&
    typeof value.deal === "string" &&
    "date" in value &&
    typeof value.date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.date) &&
    "recipients" in value &&
    Array.isArray(value.recipients) &&
    value.recipients.every((recipient) => typeof recipient === "string")
  );
}

const dateLabel = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function mountFiledIntroductions(
  document: Document,
  confirm: (id: string, version: string) => Promise<boolean>,
) {
  const { el } = dom(document);
  const list = el("ul", { class: "rel-connections rel-filed-introductions" });
  const status = el("p", { class: "rel-detail-notice", role: "status", hidden: true });
  const items = el(
    "section",
    { class: "rel-detail-section", "aria-labelledby": "relationshipFiledIntroductions" },
    el("h3", { id: "relationshipFiledIntroductions" }, "Introductions found in email"),
    list,
  );
  const element = el("div", { class: "rel-filed-review", hidden: true }, items, status);
  let record = "";
  let active: AbortController | undefined;

  function message(text: string) {
    status.textContent = text;
    status.hidden = !text;
  }

  function row(suggestion: Suggestion, signal: AbortSignal) {
    const button = el("button", { type: "button", class: "v2-btn v2-btn--secondary" }, "Confirm introduction");
    const item = el(
      "li",
      { class: "rel-filed-introduction" },
      el("p", { class: "v2-row-title" }, `${suggestion.from} → ${suggestion.to}`),
      el(
        "dl",
        { class: "v2-pane-facts" },
        el("dt", null, "Introduced by"),
        el("dd", null, suggestion.maker),
        el("dt", null, "Recipients"),
        el("dd", null, suggestion.recipients.join(", ")),
        el("dt", null, "Date"),
        el("dd", null, el("time", { datetime: suggestion.date }, dateLabel.format(new Date(suggestion.date)))),
        el("dt", null, "Deal"),
        el("dd", null, suggestion.deal),
      ),
      el("blockquote", null, suggestion.quote),
      button,
    );
    button.onclick = async () => {
      button.disabled = true;
      const saved = await confirm(suggestion.id, suggestion.version);
      if (signal.aborted) return;
      if (!saved) {
        button.disabled = false;
        message("Could not confirm the introduction. Refresh Relationships and try again.");
        return;
      }
      if (document.activeElement === button) document.getElementById("relationshipTitle")?.focus();
      item.remove();
      items.hidden = !list.childElementCount;
      message("Introduction confirmed.");
    };
    return item;
  }

  async function load() {
    active?.abort();
    active = undefined;
    element.hidden = true;
    list.replaceChildren();
    message("");
    if (!record) return;
    active = new AbortController();
    const { signal } = active;
    try {
      const response = await fetch(`/api/engine/relationships/mail-introductions?${new URLSearchParams({ record })}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      if (!response.ok) throw Object.assign(new Error("Introduction read failed"), { status: response.status });
      const value = await readAppResponseJson(response, "Read email introductions");
      if (signal.aborted) return;
      if (
        typeof value !== "object" ||
        value === null ||
        !("suggestions" in value) ||
        !Array.isArray(value.suggestions) ||
        !value.suggestions.every(isSuggestion)
      )
        throw Error("Invalid introductions response");
      list.replaceChildren(...value.suggestions.map((suggestion) => row(suggestion, signal)));
      items.hidden = false;
      element.hidden = !list.childElementCount;
    } catch (error) {
      if (signal.aborted) return;
      reportAppFailure("Read email introductions", error);
      if (error instanceof Error && "status" in error && (error.status === 401 || error.status === 403)) return;
      items.hidden = true;
      element.hidden = false;
      message("Could not read email introductions.");
    }
  }

  return {
    element,
    show(id: string) {
      if (record === id) return;
      record = id;
      void load();
    },
    refresh() {
      if (record) void load();
    },
  };
}
