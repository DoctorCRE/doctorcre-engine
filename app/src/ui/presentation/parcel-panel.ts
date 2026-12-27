import type {
  Candidate,
  EvidenceRef,
  Fact,
  ListingFacts,
  PresentationDraft,
} from "../../../../shared/presentation-wire.ts";
import { dom } from "../dom.ts";
import { readAppResponseJson } from "../failure-report.ts";
import {
  type ParcelApplyRequest,
  type ParcelLookupRequest,
  type ParcelLookupResult,
  parcelLookupResultSchema,
  SUPPORTED_PARCEL_COUNTIES,
} from "./parcel-contract.ts";
import { presentationSaveSchema } from "./schema.ts";
import { PresentationRequestError, type PresentationWorkspace } from "./workspace.ts";

async function defaultParcelFetch(path: string, options?: RequestInit) {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./ui-private-session.generated.js", import.meta.url).href
  );
  return sessionFetch(path, options);
}

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const exactCurrency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});
const numberFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function formatCitation(ref: EvidenceRef): string {
  switch (ref.kind) {
    case "listing":
      return `${ref.provider} (p. ${ref.page}${ref.reportDate ? `, ${ref.reportDate}` : ""})`;
    case "research":
      return `${ref.provider} · ${ref.field}${ref.asOf ? ` (as of ${ref.asOf})` : ""}`;
    case "partner":
      return `Partner (${ref.attestation})`;
  }
}

function formatCitations(evidence: readonly EvidenceRef[]): string {
  return evidence.map(formatCitation).join("; ");
}

function formatUnknown(reason: "not_reported" | "unavailable" | "unconfirmed"): string {
  if (reason === "not_reported") return "Unknown (not reported)";
  if (reason === "unconfirmed") return "Unknown (unconfirmed)";
  return "Unknown (unavailable)";
}

type FieldDescriptor = {
  key: keyof ListingFacts;
  label: string;
  format: (value: unknown) => string;
};

const PREVIEW_FIELDS: readonly FieldDescriptor[] = [
  { key: "parcelId", label: "Parcel ID", format: (value) => String(value) },
  { key: "ownerOfRecord", label: "Owner of record", format: (value) => String(value) },
  {
    key: "assessedValue",
    label: "Assessed value",
    format: (value) => formatAssessed(value),
  },
  {
    key: "marketValue",
    label: "Market value",
    format: (value) => formatAssessed(value),
  },
  {
    key: "taxableValue",
    label: "Taxable value",
    format: (value) => formatAssessed(value),
  },
  {
    key: "buildingArea",
    label: "Building area",
    format: (value) => formatArea(value),
  },
  {
    key: "landArea",
    label: "Land area",
    format: (value) => formatArea(value),
  },
  { key: "yearBuilt", label: "Year built", format: (value) => String(value) },
  { key: "landUse", label: "Land use", format: (value) => String(value) },
  {
    key: "zoning",
    label: "Zoning",
    format: (value) => (Array.isArray(value) ? value.join(", ") : String(value)),
  },
];

function formatAssessed(value: unknown): string {
  if (
    typeof value === "object" &&
    value !== null &&
    "amount" in value &&
    typeof value.amount === "number" &&
    "taxYear" in value &&
    typeof value.taxYear === "number"
  ) {
    return `${currency.format(value.amount)} (${value.taxYear} tax year)`;
  }
  return String(value);
}

function formatArea(value: unknown): string {
  if (
    typeof value === "object" &&
    value !== null &&
    "amount" in value &&
    typeof value.amount === "number" &&
    "unit" in value &&
    typeof value.unit === "string"
  ) {
    const unitLabel = value.unit === "acre" ? "acres" : "sq ft";
    return `${numberFmt.format(value.amount)} ${unitLabel}`;
  }
  return String(value);
}

function renderFactValue(
  el: ReturnType<typeof dom>["el"],
  fact: Fact<unknown> | undefined,
  format: (value: unknown) => string,
) {
  if (!fact) {
    return el("span", { "data-fact-state": "unknown" }, "Unknown (unavailable)");
  }
  if (fact.state === "unknown") {
    return el("span", { "data-fact-state": "unknown" }, formatUnknown(fact.reason));
  }
  if (fact.state === "sourced") {
    return el(
      "div",
      { "data-fact-state": "sourced" },
      el("strong", null, format(fact.value)),
      " ",
      el("small", null, `Source: ${formatCitations(fact.evidence)}`),
    );
  }
  return el(
    "ul",
    { "data-fact-state": "conflict", "aria-label": "Conflicting values" },
    fact.choices.map((choice) =>
      el(
        "li",
        null,
        el("strong", null, format(choice.value)),
        " ",
        el("small", null, `Source: ${formatCitations(choice.evidence)}`),
      ),
    ),
  );
}

function renderPreviewFact(
  el: ReturnType<typeof dom>["el"],
  existing: Fact<unknown> | undefined,
  incoming: Fact<unknown> | undefined,
  format: (value: unknown) => string,
) {
  const hasExisting = existing !== undefined && existing.state !== "unknown";
  const hasIncoming = incoming !== undefined && incoming.state !== "unknown";
  if (hasExisting && hasIncoming) {
    return el(
      "ul",
      { "data-fact-state": "preview-compare", "aria-label": "Current and public-record values" },
      el("li", null, "Current: ", renderFactValue(el, existing, format)),
      el("li", null, "Public record: ", renderFactValue(el, incoming, format)),
    );
  }
  if (hasIncoming) return renderFactValue(el, incoming, format);
  if (hasExisting) return renderFactValue(el, existing, format);
  return renderFactValue(el, incoming ?? existing, format);
}

// A property records its state but not its county, and every listed county is in Texas.
const inSupportedState = ({ identity }: Candidate) => /^(?:TX|Texas)$/i.test(identity.address.region?.trim() ?? "");

export type ParcelPanelOptions = {
  candidateId?: string;
  fetchParcel?: typeof defaultParcelFetch;
};

export function mountPresentationParcelPanel(
  host: HTMLElement,
  workspace: PresentationWorkspace,
  options: ParcelPanelOptions = {},
) {
  const { el } = dom(host.ownerDocument);
  const fetchParcel = options.fetchParcel ?? defaultParcelFetch;
  const dealSegment = encodeURIComponent(workspace.deal);
  const lookupPath = `/api/engine/deals/${dealSegment}/presentation/parcel/lookup`;
  const applyPath = `/api/engine/deals/${dealSegment}/presentation/parcel/apply`;

  const candidateSelect = el("select", { name: "candidateId" });
  const countySelect = el(
    "select",
    { name: "countyFips" },
    el("option", { value: "" }, "Choose a county"),
    ...SUPPORTED_PARCEL_COUNTIES.map(({ fips, label }) => el("option", { value: fips }, label)),
  );
  const accountInput = el("input", { name: "parcelId", maxlength: 64, placeholder: "Optional account or parcel ID" });
  const lookupButton = el("button", { type: "submit", class: "btn" }, "Look up public records");
  const ownerCheckbox = el("input", { type: "checkbox", name: "includeOwnerOfRecord", checked: "" });
  const applyButton = el(
    "button",
    { type: "button", class: "btn", "data-action": "apply-parcel", disabled: "" },
    "Apply public records",
  );
  const status = el("p", { role: "status" });
  const sourcesList = el("ul", { "aria-label": "Public record sources" });
  const choicesRegion = el("div", { "data-region": "ambiguous-choices" });
  const previewRegion = el("dl", { "data-region": "parcel-preview" });
  const taxRegion = el("div", { "data-region": "tax-summary" });

  const form = el(
    "form",
    null,
    el("label", null, "Property", candidateSelect),
    el("label", null, "County", countySelect),
    el("label", null, "Account / parcel ID", accountInput),
    el("div", { class: "deal-client-portal-line" }, lookupButton),
  );

  const controls = el(
    "div",
    { class: "deal-client-portal-line" },
    el("label", null, ownerCheckbox, " Show the owner"),
    applyButton,
  );

  let selectedCandidateId = options.candidateId ?? "";
  let activeLookup: { result: ParcelLookupResult; identitySnapshot: string } | undefined;
  let pendingApply: { key: string; idempotencyKey: string } | undefined;
  let lookupCounter = 0;
  let busy = false;

  function currentCandidate(): { candidate: Candidate; revision: number; identitySnapshot: string } | undefined {
    const draft = workspace.draft;
    if (!draft) return undefined;
    const candidate = draft.presentation.candidates[selectedCandidateId];
    if (!candidate) return undefined;
    return {
      candidate,
      revision: draft.revision,
      identitySnapshot: JSON.stringify([candidate.identity, candidate.offering]),
    };
  }

  function isLookupCurrent(
    lookup: { result: ParcelLookupResult; identitySnapshot: string } | undefined,
  ): lookup is { result: ParcelLookupResult; identitySnapshot: string } {
    const current = currentCandidate();
    if (!lookup || !current) return false;
    return (
      lookup.result.candidateId === current.candidate.id &&
      lookup.result.baseRevision === current.revision &&
      lookup.identitySnapshot === current.identitySnapshot
    );
  }

  function renderPreview() {
    sourcesList.replaceChildren();
    choicesRegion.replaceChildren();
    previewRegion.replaceChildren();
    taxRegion.replaceChildren();

    const current = currentCandidate();
    if (!activeLookup || !isLookupCurrent(activeLookup) || !current) {
      applyButton.disabled = true;
      return;
    }
    const lookup = activeLookup.result;

    sourcesList.replaceChildren(
      ...lookup.sources.map((src) => {
        const meta = [src.status, src.rollStatus, src.taxYear ? String(src.taxYear) : undefined, src.asOf]
          .filter((item): item is string => Boolean(item))
          .join(" · ");
        return el("li", null, `${src.provider}: ${meta}${src.reason ? ` (${src.reason})` : ""}`);
      }),
    );

    if (lookup.status === "ambiguous") {
      applyButton.disabled = true;
      choicesRegion.replaceChildren(
        el("p", null, "Multiple parcels matched. Choose the exact parcel to join:"),
        el(
          "ul",
          null,
          lookup.matches.map((choice) => {
            const button = el(
              "button",
              { type: "button", class: "btn btn-quiet", "data-parcel-choice": choice.parcelId },
              `Select ${choice.parcelId}`,
            );
            button.addEventListener("click", () => {
              accountInput.value = choice.parcelId;
              void runLookup(choice.parcelId);
            });
            const details = [choice.situsAddress, choice.ownerOfRecord, choice.landUse]
              .filter((part): part is string => Boolean(part))
              .join(" · ");
            return el("li", null, button, details ? ` ${details}` : "");
          }),
        ),
      );
      return;
    }

    if (lookup.status !== "matched") {
      applyButton.disabled = true;
      return;
    }

    for (const descriptor of PREVIEW_FIELDS) {
      if (descriptor.key === "ownerOfRecord" && !ownerCheckbox.checked) {
        previewRegion.append(el("dt", null, descriptor.label), el("dd", null, "Held pending partner review approval"));
        continue;
      }
      previewRegion.append(
        el("dt", null, descriptor.label),
        el(
          "dd",
          null,
          renderPreviewFact(
            el,
            current.candidate.facts[descriptor.key],
            lookup.parcel.facts[descriptor.key],
            descriptor.format,
          ),
        ),
      );
    }

    const tax = lookup.parcel.taxSummary;
    if (tax) {
      const parts = [
        `${tax.taxYear} tax roll`,
        tax.billedAmountUsd !== undefined ? `Billed ${exactCurrency.format(tax.billedAmountUsd)}` : undefined,
        tax.paidAmountUsd !== undefined ? `Paid ${exactCurrency.format(tax.paidAmountUsd)}` : undefined,
        tax.delinquent
          ? `Delinquent${tax.delinquentAmountUsd !== undefined ? ` (${exactCurrency.format(tax.delinquentAmountUsd)})` : ""}`
          : "Current",
      ]
        .filter((part): part is string => Boolean(part))
        .join(" · ");
      taxRegion.replaceChildren(el("p", null, `${parts} — Source: ${formatCitation(tax.evidence)}`));
    }

    applyButton.disabled = busy;
  }

  function syncDraft(draft: PresentationDraft) {
    const candidates = draft.presentation.websiteOrder.flatMap((id) => {
      const candidate = draft.presentation.candidates[id];
      return candidate && inSupportedState(candidate) ? [candidate] : [];
    });
    host.hidden = !candidates.length;
    candidateSelect.replaceChildren(
      ...candidates.map(({ id, identity: { address, suite } }) =>
        el("option", { value: id }, suite ? `${address.street}, Suite ${suite}` : address.street),
      ),
    );
    if (!candidates.some(({ id }) => id === selectedCandidateId)) selectedCandidateId = candidates[0]?.id ?? "";
    candidateSelect.value = selectedCandidateId;
    if (activeLookup && !isLookupCurrent(activeLookup)) {
      activeLookup = undefined;
      pendingApply = undefined;
      status.textContent = "Property changed. Run a fresh public-record lookup.";
    }
    lookupButton.disabled = busy || !currentCandidate();
    renderPreview();
  }

  async function runLookup(explicitParcelId?: string) {
    const current = currentCandidate();
    if (!current || busy) return;
    const token = ++lookupCounter;
    busy = true;
    lookupButton.disabled = true;
    applyButton.disabled = true;
    pendingApply = undefined;
    status.textContent = "Looking up public parcel records…";

    const parcelIdValue = (explicitParcelId ?? accountInput.value).trim();
    const request: ParcelLookupRequest = {
      candidateId: current.candidate.id,
      baseRevision: current.revision,
      identity: current.candidate.identity,
      offering: current.candidate.offering,
      ...(countySelect.value && { countyFips: countySelect.value }),
      ...(parcelIdValue && { parcelId: parcelIdValue }),
    };

    try {
      const response = await fetchParcel(lookupPath, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new PresentationRequestError(response.status);
      const parsed = parcelLookupResultSchema.parse(
        await readAppResponseJson(response, "Could not read parcel lookup result."),
      );

      // Discard stale result if a newer lookup started or the candidate changed in flight.
      const latest = currentCandidate();
      if (
        token !== lookupCounter ||
        !latest ||
        latest.candidate.id !== current.candidate.id ||
        latest.revision !== current.revision ||
        latest.identitySnapshot !== current.identitySnapshot ||
        parsed.candidateId !== latest.candidate.id ||
        parsed.baseRevision !== latest.revision
      ) {
        activeLookup = undefined;
        status.textContent = "Earlier lookup discarded because the property changed.";
        return;
      }

      activeLookup = { result: parsed, identitySnapshot: current.identitySnapshot };
      if (parsed.status === "matched") {
        status.textContent = `Matched parcel ${parsed.parcel.parcelId}. Review sources before applying.`;
      } else if (parsed.status === "ambiguous") {
        status.textContent = `Found ${parsed.matches.length} matching parcels. Select one to continue.`;
      } else {
        status.textContent = parsed.reason;
      }
    } catch {
      if (token === lookupCounter) {
        activeLookup = undefined;
        status.textContent = "Public-record lookup failed. Existing listing values remain unchanged.";
      }
    } finally {
      if (token === lookupCounter) {
        busy = false;
        lookupButton.disabled = !currentCandidate();
        renderPreview();
      }
    }
  }

  async function applyLookup() {
    const current = currentCandidate();
    if (!current || !isLookupCurrent(activeLookup) || activeLookup.result.status !== "matched" || busy) {
      status.textContent = "Property changed. Run a fresh public-record lookup before applying.";
      applyButton.disabled = true;
      return;
    }
    const lookup = activeLookup.result;
    const includeOwnerOfRecord = ownerCheckbox.checked;
    const applyKey = JSON.stringify([
      current.candidate.id,
      current.revision,
      lookup.identityKey,
      lookup.parcel.parcelKey,
      includeOwnerOfRecord,
    ]);
    if (pendingApply?.key !== applyKey) {
      pendingApply = { key: applyKey, idempotencyKey: crypto.randomUUID() };
    }
    const applyRequest: ParcelApplyRequest = {
      candidateId: current.candidate.id,
      baseRevision: current.revision,
      idempotencyKey: pendingApply.idempotencyKey,
      identityKey: lookup.identityKey,
      includeOwnerOfRecord,
      lookup,
    };

    busy = true;
    applyButton.disabled = true;
    try {
      const response = await fetchParcel(applyPath, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(applyRequest),
      });
      if (!response.ok) throw new PresentationRequestError(response.status);
      presentationSaveSchema.parse(await readAppResponseJson(response, "Could not read parcel apply result."));
      activeLookup = undefined;
      pendingApply = undefined;
      await workspace.load();
      status.textContent = "Public records added to the property.";
    } catch (error) {
      if (error instanceof PresentationRequestError && error.status === 409) {
        activeLookup = undefined;
        pendingApply = undefined;
        try {
          await workspace.load();
          status.textContent = "Draft changed before apply. Run a fresh lookup on the latest revision.";
        } catch {
          status.textContent = "Draft changed before apply. Reload the draft before running a fresh lookup.";
        }
      } else {
        status.textContent = "Could not apply public-record evidence.";
      }
    } finally {
      busy = false;
      renderPreview();
    }
  }

  candidateSelect.addEventListener("change", () => {
    selectedCandidateId = candidateSelect.value;
    activeLookup = undefined;
    pendingApply = undefined;
    status.textContent = "";
    renderPreview();
  });
  ownerCheckbox.addEventListener("change", () => renderPreview());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void runLookup();
  });
  applyButton.addEventListener("click", () => void applyLookup());

  host.hidden = true;
  host.append(form, status, sourcesList, choicesRegion, previewRegion, taxRegion, controls);
  const unsubscribe = workspace.subscribe(syncDraft);
  return {
    destroy() {
      unsubscribe();
      host.replaceChildren();
    },
  };
}
