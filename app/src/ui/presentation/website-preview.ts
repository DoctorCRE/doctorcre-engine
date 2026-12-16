import type { Candidate, EvidenceRef, Fact, Presentation } from "../../../../shared/presentation-wire.ts";
import type { WebsiteCandidate, WebsiteCitation } from "./property-detail.ts";
import { renderWebsite, type Website } from "./website.ts";
import type { PresentationWorkspace } from "./workspace.ts";

function citation(evidence: EvidenceRef): WebsiteCitation {
  switch (evidence.kind) {
    case "listing":
      return { provider: evidence.provider, reportDate: evidence.reportDate, page: evidence.page };
    case "research":
      return { provider: evidence.provider, reportDate: evidence.asOf };
    case "partner":
      return { provider: "Broker" };
  }
}

type Sourced<T> = Extract<Fact<T>, { state: "sourced" }>;

function sourced<T>({
  value,
  evidence: [first, ...rest],
}: Sourced<T>): Extract<Fact<T, WebsiteCitation>, { state: "sourced" }> {
  return { state: "sourced", value, evidence: [citation(first), ...rest.map(citation)] };
}

function publicFact<T>(fact: Fact<T>): Fact<T, WebsiteCitation> {
  switch (fact.state) {
    case "sourced":
      return sourced(fact);
    case "conflict": {
      const [first, second, ...rest] = fact.choices;
      return { state: "conflict", choices: [sourced(first), sourced(second), ...rest.map(sourced)] };
    }
    case "unknown":
      return fact;
  }
}

function websiteCandidate({ id, propertyId, identity, offering, facts, locator, media, websiteNote }: Candidate) {
  const candidate: WebsiteCandidate = {
    id,
    propertyId,
    identity: { address: identity.address, suite: identity.suite },
    offering,
    facts: Object.fromEntries(
      Object.entries(facts).flatMap(([field, fact]) => (fact ? [[field, publicFact<unknown>(fact)]] : [])),
    ),
    locator: locator && { point: locator.point, precision: locator.precision },
    media: media.flatMap(({ cropId, kind, approval }) =>
      approval === "website" || approval === "both" ? [{ cropId, kind }] : [],
    ),
    websiteNote,
  };
  return candidate;
}

export function websiteFromDraft({ candidates, websiteOrder }: Presentation) {
  return websiteOrder.flatMap((id) => {
    const candidate = candidates[id];
    return candidate ? [websiteCandidate(candidate)] : [];
  });
}

type PreviewOptions = Pick<Website, "title" | "brand" | "views"> & { assets: ReadonlyMap<string, string> };

export function mountWebsitePreview(host: HTMLElement, workspace: PresentationWorkspace, options: PreviewOptions) {
  const crops = `/api/engine/deals/${encodeURIComponent(workspace.deal)}/presentation/crops/`;
  let website: ReturnType<typeof renderWebsite> | undefined;
  const unsubscribe = workspace.subscribe(({ presentation }) => {
    const candidates = websiteFromDraft(presentation);
    const assets = new Map(options.assets);
    for (const { cropId } of candidates.flatMap(({ media }) => media))
      assets.set(cropId, `${crops}${encodeURIComponent(cropId)}`);
    const next = { ...options, candidates, assets };
    if (website) website.update(next);
    else website = renderWebsite(host, next);
  });
  return () => {
    unsubscribe();
    website?.dispose();
  };
}
