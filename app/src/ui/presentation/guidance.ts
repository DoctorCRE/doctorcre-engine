import type { ListingFacts } from "../../../../shared/presentation-wire.ts";
import { dom } from "../dom.ts";

type Unit = "sq_ft" | "acre" | "USD" | "USD_per_sq_ft" | "year" | "text";
type GuidanceBody =
  | { kind: "heading_alias"; provider: string; heading: string; field: keyof ListingFacts; unit: Unit }
  | { kind: "presentation_copy"; text: string };
type Scope = "personal" | "shared";
export type StagedLesson = { body: GuidanceBody; scope: Scope };
export type GuidanceLessons = {
  suggestions: { body: GuidanceBody; deals: number; corrections: number }[];
  reviews: {
    itemId: string;
    version: number;
    status: "draft" | "proposed" | "approved" | "declined" | "retired";
    scope: Scope;
    body: GuidanceBody;
  }[];
};

const fieldNames: Record<keyof ListingFacts, string> = {
  buildingArea: "building area",
  offeredArea: "offered area",
  leasedArea: "leased area",
  landArea: "land area",
  salePrice: "sale price",
  leaseRate: "lease rate",
  operatingExpenses: "operating expenses",
  tenantAllowance: "tenant allowance",
  yearBuilt: "year built",
  use: "use",
  parking: "parking",
  availability: "availability",
  parcelId: "parcel ID",
  ownerOfRecord: "owner of record",
  assessedValue: "assessed value",
  marketValue: "market value",
  taxableValue: "taxable value",
  landUse: "land use",
  zoning: "zoning",
};
const unitNames: Record<Unit, string> = {
  sq_ft: "sq ft",
  acre: "acres",
  USD: "dollars",
  USD_per_sq_ft: "dollars per sq ft",
  year: "year",
  text: "text",
};
const scopeNames: Record<Scope, string> = {
  personal: "Personal preference",
  shared: "Shared standard",
};
const statusNames: Record<GuidanceLessons["reviews"][number]["status"], string> = {
  draft: "Draft",
  proposed: "Waiting for approval",
  approved: "Approved",
  declined: "Declined",
  retired: "Retired",
};

function lessonText(body: GuidanceBody) {
  return body.kind === "heading_alias"
    ? `Read “${body.heading}” from ${body.provider} as ${fieldNames[body.field]} (${unitNames[body.unit]})`
    : body.text;
}

export function mountPresentationGuidance(
  host: HTMLElement,
  { suggestions, reviews }: GuidanceLessons,
  stage: (lesson: StagedLesson) => Promise<void>,
) {
  const { el } = dom(host.ownerDocument);
  const alert = el("p", { role: "alert" });

  function scopeChoice() {
    return el(
      "select",
      { name: "scope" },
      el("option", { value: "personal" }, scopeNames.personal),
      el("option", { value: "shared" }, `${scopeNames.shared} (needs partner approval)`),
    );
  }

  async function save(lesson: StagedLesson, status: HTMLElement) {
    alert.textContent = "";
    try {
      await stage(lesson);
      status.textContent = lesson.scope === "shared" ? "Staged for partner approval." : "Staged for your approval.";
      return true;
    } catch (error) {
      alert.textContent = error instanceof Error ? error.message : "Could not stage this lesson. Try again.";
      return false;
    }
  }

  const suggested = suggestions.map(({ body, deals, corrections }) => {
    const scope = scopeChoice();
    const button = el("button", { type: "button", class: "btn" }, "Stage for review");
    const status = el("span", { role: "status" });
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.disabled = await save({ body, scope: scope.value === "shared" ? "shared" : "personal" }, status);
    });
    return el(
      "li",
      { "data-suggestion": "" },
      el("p", null, lessonText(body)),
      el("p", null, `From your accepted corrections on ${deals} deals (${corrections} edits)`),
      el("div", { class: "deal-client-portal-line" }, el("label", null, "Scope ", scope), button, status),
    );
  });

  const text = el("textarea", { name: "text", maxlength: 2400, required: "" });
  const rememberScope = scopeChoice();
  const rememberStatus = el("span", { role: "status" });
  const remember = el(
    "form",
    { "data-remember": "" },
    el("label", null, "Lesson ", text),
    el(
      "div",
      { class: "deal-client-portal-line" },
      el("label", null, "Scope ", rememberScope),
      el("button", { type: "submit", class: "btn" }, "Remember for future presentations"),
      rememberStatus,
    ),
  );
  remember.addEventListener("submit", async (event) => {
    event.preventDefault();
    const lesson = text.value.trim();
    if (!lesson) return;
    const scope = rememberScope.value === "shared" ? "shared" : "personal";
    if (await save({ body: { kind: "presentation_copy", text: lesson }, scope }, rememberStatus)) text.value = "";
  });

  host.replaceChildren(
    el("h3", null, "Reusable lessons"),
    suggested.length ? el("ol", null, suggested) : el("p", null, "No repeated corrections yet."),
    remember,
    alert,
    el("h4", null, "Reviewed lessons"),
    reviews.length
      ? el(
          "ul",
          null,
          reviews.map(({ body, scope, version, status }) =>
            el(
              "li",
              { "data-review": "" },
              el("span", null, lessonText(body)),
              el("small", null, `${scopeNames[scope]} · Version ${version} · ${statusNames[status]}`),
            ),
          ),
        )
      : el("p", null, "No reviewed lessons yet."),
  );
}
