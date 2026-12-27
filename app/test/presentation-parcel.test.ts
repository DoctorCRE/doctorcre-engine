import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import type { Candidate, PresentationDraft } from "../../shared/presentation-wire.ts";
import * as parcelContract from "../src/ui/presentation/parcel-contract.ts";
import { mountPresentationParcelPanel } from "../src/ui/presentation/parcel-panel.ts";
import { createPresentationWorkspace } from "../src/ui/presentation/workspace.ts";

const deal = crypto.randomUUID();
const candidateId = crypto.randomUUID();
const listingDocId = crypto.randomUUID();

const listingSource = {
  kind: "listing" as const,
  documentId: listingDocId,
  digest: "a".repeat(64),
  page: 3,
  anchor: "summary-row",
  provider: "Example Listings",
  reportDate: "2026-11-01",
};

function makeCandidate(overrides?: Partial<Candidate>): Candidate {
  return {
    id: candidateId,
    source: listingSource,
    identity: {
      address: { street: "100 Example Parkway", city: "Austin", region: "TX", postalCode: "78701" },
      suite: "200",
    },
    offering: "lease",
    facts: {
      buildingArea: { state: "sourced", value: { amount: 6800, unit: "sq_ft" }, evidence: [listingSource] },
      leaseRate: {
        state: "sourced",
        value: { amount: 34, unit: "USD_per_sq_ft", period: "year", basis: "nnn" },
        evidence: [listingSource],
      },
    },
    media: [],
    ...overrides,
  };
}

function makeDraft(revision: number, candidate: Candidate): PresentationDraft {
  return {
    revision,
    presentation: {
      candidates: { [candidate.id]: candidate },
      websiteOrder: [candidate.id],
      brand: { kind: "practice" },
    },
    properties: [],
  };
}

function flushMicrotasks(): Promise<void> {
  return Promise.resolve()
    .then(() => Promise.resolve())
    .then(() => Promise.resolve())
    .then(() => Promise.resolve());
}

function travisMatchedResponse(
  candidate: Candidate,
  baseRevision = 1,
  identityKey = `server-key:${candidate.id}:${baseRevision}`,
) {
  return {
    status: "matched" as const,
    candidateId: candidate.id,
    baseRevision,
    identityKey,
    countyFips: "48453",
    adapterVersion: "parcel-v1",
    retrievedOn: "2026-12-16",
    sources: [
      {
        source: "stratmap" as const,
        provider: "Texas StratMap",
        status: "matched" as const,
        dataset: "stratmap_land_parcels_48_most_recent@parcel-v1",
        taxYear: 2026,
        retrievedOn: "2026-12-16",
      },
      {
        source: "travis_cad" as const,
        provider: "Travis Central Appraisal District",
        status: "matched" as const,
        dataset: "tcad-2026-certified@parcel-v1",
        rollStatus: "certified" as const,
        taxYear: 2026,
        asOf: "2026-07-25",
        retrievedOn: "2026-12-16",
      },
      {
        source: "austin_zoning" as const,
        provider: "City of Austin Zoning GIS",
        status: "matched" as const,
        dataset: "austin-zoning-gis@parcel-v1",
        retrievedOn: "2026-12-16",
      },
    ],
    parcel: {
      parcelKey: "48453:R-900101",
      countyFips: "48453",
      parcelId: "R-900101",
      geoId: "0204010001",
      situsAddress: "100 EXAMPLE PKWY",
      rollStatus: "certified" as const,
      facts: {
        parcelId: {
          state: "sourced" as const,
          value: "R-900101",
          evidence: [
            {
              kind: "research" as const,
              provider: "Travis Central Appraisal District",
              recordKey: "48453:R-900101",
              field: "prop_id",
              asOf: "2026-07-25",
              retrievedOn: "2026-12-16",
              dataset: "tcad-2026-certified@parcel-v1",
            },
          ],
        },
        ownerOfRecord: {
          state: "sourced" as const,
          value: "Example Medical Holdings LLC",
          evidence: [
            {
              kind: "research" as const,
              provider: "Travis Central Appraisal District",
              recordKey: "48453:R-900101",
              field: "owner_name",
              asOf: "2026-07-25",
              retrievedOn: "2026-12-16",
              dataset: "tcad-2026-certified@parcel-v1",
            },
          ],
        },
        assessedValue: {
          state: "sourced" as const,
          value: { amount: 1_850_000, unit: "USD" as const, taxYear: 2026 },
          evidence: [
            {
              kind: "research" as const,
              provider: "Travis Central Appraisal District",
              recordKey: "48453:R-900101",
              field: "assessed_val",
              asOf: "2026-07-25",
              retrievedOn: "2026-12-16",
              dataset: "tcad-2026-certified@parcel-v1",
            },
          ],
        },
        marketValue: {
          state: "sourced" as const,
          value: { amount: 2_100_000, unit: "USD" as const, taxYear: 2026 },
          evidence: [
            {
              kind: "research" as const,
              provider: "Texas StratMap",
              recordKey: "48453:R-900101",
              field: "mkt_value",
              retrievedOn: "2026-12-16",
              dataset: "stratmap_land_parcels_48_most_recent@parcel-v1",
            },
          ],
        },
        taxableValue: {
          state: "sourced" as const,
          value: { amount: 1_790_000, unit: "USD" as const, taxYear: 2026 },
          evidence: [
            {
              kind: "research" as const,
              provider: "Travis Central Appraisal District",
              recordKey: "48453:R-900101",
              field: "taxable_val",
              asOf: "2026-07-25",
              retrievedOn: "2026-12-16",
              dataset: "tcad-2026-certified@parcel-v1",
            },
          ],
        },
        buildingArea: {
          state: "sourced" as const,
          value: { amount: 6400, unit: "sq_ft" as const },
          evidence: [
            {
              kind: "research" as const,
              provider: "Travis Central Appraisal District",
              recordKey: "48453:R-900101",
              field: "imp_sqft",
              asOf: "2026-07-25",
              retrievedOn: "2026-12-16",
              dataset: "tcad-2026-certified@parcel-v1",
            },
          ],
        },
        landArea: {
          state: "unknown" as const,
          reason: "unavailable" as const,
        },
        landUse: {
          state: "sourced" as const,
          value: "F1 - Commercial Real",
          evidence: [
            {
              kind: "research" as const,
              provider: "Travis Central Appraisal District",
              recordKey: "48453:R-900101",
              field: "land_use_code",
              asOf: "2026-07-25",
              retrievedOn: "2026-12-16",
              dataset: "tcad-2026-certified@parcel-v1",
            },
          ],
        },
        zoning: {
          state: "sourced" as const,
          value: ["GR-MU", "NP"],
          evidence: [
            {
              kind: "research" as const,
              provider: "City of Austin Zoning GIS",
              recordKey: "48453:R-900101",
              field: "ZONING_ZTYPE",
              retrievedOn: "2026-12-16",
              dataset: "austin-zoning-gis@parcel-v1",
            },
          ],
        },
      },
      taxSummary: {
        taxYear: 2025,
        billedAmountUsd: 41250.5,
        paidAmountUsd: 41250.5,
        delinquent: false,
        delinquentAmountUsd: 0,
        evidence: {
          kind: "research" as const,
          provider: "Travis County Tax Office",
          recordKey: "48453:R-900101",
          field: "tax_roll",
          asOf: "2026-02-01",
          retrievedOn: "2026-12-16",
          dataset: "travis-tax-2025-roll@parcel-v1",
        },
      },
    },
  };
}

test("parcel panel sends current candidate identity, cites every numeric field without bogus StratMap asOf, keeps conflicts visible, and applies via engine /parcel/apply without App merge duplication", async () => {
  assert.equal("candidateIdentityKey" in parcelContract, false);
  assert.equal("mergeCandidateParcelFacts" in parcelContract, false);

  const { window } = new JSDOM();
  const candidate = makeCandidate();
  let currentRevision = 1;
  let workspacePostCount = 0;
  let lookupPayload: Record<string, unknown> | undefined;
  let applyPayload: Record<string, unknown> | undefined;
  const matched = travisMatchedResponse(candidate, 1);

  const workspace = createPresentationWorkspace(deal, async (_url, options) => {
    if (options?.method === "POST") workspacePostCount++;
    return Response.json(makeDraft(currentRevision, candidate));
  });

  const host = window.document.createElement("div");
  const panel = mountPresentationParcelPanel(host, workspace, {
    candidateId,
    fetchParcel: async (url, options) => {
      if (url === `/api/engine/deals/${deal}/presentation/parcel/lookup`) {
        lookupPayload = JSON.parse(String(options?.body));
        return Response.json(matched);
      }
      if (url === `/api/engine/deals/${deal}/presentation/parcel/apply`) {
        applyPayload = JSON.parse(String(options?.body));
        currentRevision = 2;
        return Response.json({ revision: 2, presentation: makeDraft(2, candidate).presentation });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  await workspace.load();

  const county = host.querySelector<HTMLSelectElement>('[name="countyFips"]');
  const form = host.querySelector("form");
  assert.ok(county && form);
  county.value = "48453";
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await flushMicrotasks();

  assert.deepEqual(lookupPayload?.identity, candidate.identity);
  assert.equal(lookupPayload?.offering, "lease");
  assert.equal(lookupPayload?.candidateId, candidateId);
  assert.equal(lookupPayload?.baseRevision, 1);

  const text = host.textContent ?? "";
  assert.match(text, /R-900101/);
  assert.match(text, /\$1,850,000/);
  assert.match(text, /\$2,100,000/);
  assert.match(text, /\$1,790,000/);
  assert.match(text, /2026 tax year/);
  assert.match(text, /6,800 sq ft/);
  assert.match(text, /6,400 sq ft/);
  assert.match(text, /Example Listings/);
  assert.match(text, /Travis Central Appraisal District/);
  assert.match(text, /City of Austin Zoning GIS/);
  assert.match(text, /GR-MU, NP/);
  assert.match(text, /\$41,250\.50/);
  const terms = [...host.querySelectorAll('[data-region="parcel-preview"] dt')];
  const marketValueTerm = terms.find((node) => node.textContent === "Market value");
  assert.match(marketValueTerm?.nextElementSibling?.textContent ?? "", /Texas StratMap · mkt_value/);
  assert.equal((marketValueTerm?.nextElementSibling?.textContent ?? "").includes("as of"), false);
  const landAreaTerm = terms.find((node) => node.textContent === "Land area");
  assert.equal(landAreaTerm?.nextElementSibling?.textContent, "Unknown (unavailable)");

  const apply = host.querySelector<HTMLButtonElement>('[data-action="apply-parcel"]');
  assert.ok(apply && !apply.disabled);
  const saved = new Promise<void>((resolve) =>
    workspace.subscribe((draft) => {
      if (draft.revision === 2) resolve();
    }),
  );
  apply.click();
  await saved;

  assert.equal(workspacePostCount, 0);
  assert.equal(applyPayload?.candidateId, candidateId);
  assert.equal(applyPayload?.baseRevision, 1);
  assert.equal(applyPayload?.identityKey, matched.identityKey);
  assert.equal(applyPayload?.includeOwnerOfRecord, true);
  assert.equal(typeof applyPayload?.idempotencyKey, "string");
  assert.deepEqual(applyPayload?.lookup, matched);
  panel.destroy();
  workspace.close();
});

test("the parcel lookup shows only for Texas properties and names counties plainly", async () => {
  const { window } = new JSDOM();
  const address = { street: "200 Example Road", city: "Example City", region: "FL", postalCode: "32501" };
  const texas = makeCandidate();
  const florida = makeCandidate({ id: crypto.randomUUID(), identity: { address } });
  const draftOf = (revision: number, candidates: Candidate[]): PresentationDraft => ({
    revision,
    presentation: {
      candidates: Object.fromEntries(candidates.map((candidate) => [candidate.id, candidate])),
      websiteOrder: candidates.map(({ id }) => id),
      brand: { kind: "practice" },
    },
    properties: [],
  });
  let draft = draftOf(1, [florida]);
  const workspace = createPresentationWorkspace(deal, async () => Response.json(draft));
  const host = window.document.createElement("div");
  const panel = mountPresentationParcelPanel(host, workspace);
  assert.equal(host.hidden, true);
  await workspace.load();
  assert.equal(host.hidden, true);

  draft = draftOf(2, [florida, texas]);
  await workspace.load();
  assert.equal(host.hidden, false);
  const options = (name: string) =>
    Array.from(host.querySelectorAll(`[name="${name}"] option`), (option) => option.textContent);
  assert.deepEqual(options("candidateId"), ["100 Example Parkway, Suite 200"]);
  assert.deepEqual(options("countyFips"), [
    "Choose a county",
    "Travis County, TX",
    "Williamson County, TX",
    "Bexar County, TX",
    "Dallas County, TX",
    "Harris County, TX",
  ]);
  assert.match(host.textContent ?? "", /Property.*County.*Show the owner/);
  assert.doesNotMatch(host.textContent ?? "", /FIPS|[Ss]taged|candidate/);

  draft = draftOf(3, [florida]);
  await workspace.load();
  assert.equal(host.hidden, true);
  panel.destroy();
  workspace.close();
});

test("ambiguous matches require explicit partner choice before Apply is enabled", async () => {
  const { window } = new JSDOM();
  const candidate = makeCandidate();
  const requests: Record<string, unknown>[] = [];
  const key = `server-key:${candidate.id}:1`;

  const workspace = createPresentationWorkspace(deal, async () => Response.json(makeDraft(1, candidate)));
  const host = window.document.createElement("div");
  const panel = mountPresentationParcelPanel(host, workspace, {
    candidateId,
    fetchParcel: async (_url, options) => {
      const payload: Record<string, unknown> = JSON.parse(String(options?.body));
      requests.push(payload);
      if (!payload.parcelId) {
        return Response.json({
          status: "ambiguous",
          candidateId,
          baseRevision: 1,
          identityKey: key,
          countyFips: "48453",
          adapterVersion: "parcel-v1",
          retrievedOn: "2026-12-16",
          sources: [
            {
              source: "stratmap",
              provider: "Texas StratMap",
              status: "ambiguous",
              retrievedOn: "2026-12-16",
            },
          ],
          matches: [
            {
              parcelKey: "48453:R-900101",
              countyFips: "48453",
              parcelId: "R-900101",
              situsAddress: "100 EXAMPLE PKWY UNIT A",
              ownerOfRecord: "Example Medical Holdings LLC",
              provider: "Texas StratMap",
            },
            {
              parcelKey: "48453:R-900102",
              countyFips: "48453",
              parcelId: "R-900102",
              situsAddress: "100 EXAMPLE PKWY UNIT B",
              ownerOfRecord: "Example Dental Holdings LLC",
              provider: "Texas StratMap",
            },
          ],
        });
      }
      return Response.json(travisMatchedResponse(candidate, 1));
    },
  });
  await workspace.load();

  const county = host.querySelector<HTMLSelectElement>('[name="countyFips"]');
  const form = host.querySelector("form");
  assert.ok(county && form);
  county.value = "48453";
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await flushMicrotasks();

  const applyBefore = host.querySelector<HTMLButtonElement>('[data-action="apply-parcel"]');
  assert.ok(applyBefore?.disabled);

  const choose = host.querySelector<HTMLButtonElement>('[data-parcel-choice="R-900101"]');
  assert.ok(choose);
  choose.click();
  await flushMicrotasks();

  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.parcelId, "R-900101");
  const applyAfter = host.querySelector<HTMLButtonElement>('[data-action="apply-parcel"]');
  assert.ok(applyAfter && !applyAfter.disabled);
  panel.destroy();
  workspace.close();
});

test("stale lookup result is rejected when candidate identity changes while lookup is in flight", async () => {
  const { window } = new JSDOM();
  const original = makeCandidate();
  let currentDraft = makeDraft(1, original);
  let resolveLookup: ((response: Response) => void) | undefined;

  const workspace = createPresentationWorkspace(deal, async (_url, options) => {
    if (options?.method === "POST") {
      const changed = makeCandidate({
        identity: {
          address: { street: "999 Changed Boulevard", city: "Austin", region: "TX" },
        },
      });
      currentDraft = makeDraft(2, changed);
      return Response.json({ revision: 2, presentation: currentDraft.presentation });
    }
    return Response.json(currentDraft);
  });

  const host = window.document.createElement("div");
  const panel = mountPresentationParcelPanel(host, workspace, {
    candidateId,
    fetchParcel: () =>
      new Promise<Response>((resolve) => {
        resolveLookup = resolve;
      }),
  });
  await workspace.load();

  const county = host.querySelector<HTMLSelectElement>('[name="countyFips"]');
  const form = host.querySelector("form");
  assert.ok(county && form);
  county.value = "48453";
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await flushMicrotasks();

  await workspace.edit([
    {
      op: "setCandidateIdentity",
      candidateId,
      identity: { address: { street: "999 Changed Boulevard", city: "Austin", region: "TX" } },
      offering: "lease",
    },
  ]);

  assert.ok(resolveLookup);
  resolveLookup(Response.json(travisMatchedResponse(original, 1)));
  await flushMicrotasks();

  const text = host.textContent ?? "";
  assert.equal(text.includes("R-900101"), false);
  const apply = host.querySelector<HTMLButtonElement>('[data-action="apply-parcel"]');
  assert.ok(apply?.disabled);
  panel.destroy();
  workspace.close();
});

test("owner of record can be withheld during partner review and strict schema rejects mailing fields", async () => {
  const { window } = new JSDOM();
  const candidate = makeCandidate();
  let currentRevision = 1;
  let applyPayload: Record<string, unknown> | undefined;

  const workspace = createPresentationWorkspace(deal, async () => Response.json(makeDraft(currentRevision, candidate)));

  const host = window.document.createElement("div");
  const panel = mountPresentationParcelPanel(host, workspace, {
    candidateId,
    fetchParcel: async (url, options) => {
      if (url.endsWith("/parcel/apply")) {
        applyPayload = JSON.parse(String(options?.body));
        currentRevision = 2;
        return Response.json({ revision: 2, presentation: makeDraft(2, candidate).presentation });
      }
      return Response.json(travisMatchedResponse(candidate, 1));
    },
  });
  await workspace.load();

  const county = host.querySelector<HTMLSelectElement>('[name="countyFips"]');
  const ownerCheck = host.querySelector<HTMLInputElement>('[name="includeOwnerOfRecord"]');
  const form = host.querySelector("form");
  assert.ok(county && ownerCheck && form);
  county.value = "48453";
  ownerCheck.checked = false;
  ownerCheck.dispatchEvent(new window.Event("change"));
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await flushMicrotasks();

  const apply = host.querySelector<HTMLButtonElement>('[data-action="apply-parcel"]');
  assert.ok(apply && !apply.disabled);
  const saved = new Promise<void>((resolve) =>
    workspace.subscribe((draft) => {
      if (draft.revision === 2) resolve();
    }),
  );
  apply.click();
  await saved;

  assert.equal(applyPayload?.includeOwnerOfRecord, false);

  const badWithMailing = {
    ...travisMatchedResponse(candidate, 1),
    parcel: { ...travisMatchedResponse(candidate, 1).parcel, mailingAddress: "PO Box 999" },
  };
  assert.equal(parcelContract.parcelLookupResultSchema.safeParse(badWithMailing).success, false);

  panel.destroy();
  workspace.close();
});
