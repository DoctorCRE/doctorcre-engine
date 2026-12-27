const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

export const deal = id(301);
export const release = id(302);
export const crops = { sale: id(303), partner: id(304), lease: id(305), stale: id(306) };
export const candidateIds = { sale: id(311), lease: id(312), unpinned: id(313) };
export const dealName = "Example Dental Relocation";

function cited<T>(value: T, page: number) {
  return {
    state: "sourced" as const,
    value,
    evidence: [{ provider: "Example Listing Service", reportDate: "2026-12-01", page }],
  };
}

export const portalMedia = (prefix: string, crop: string) => `${prefix}/deals/${deal}/media/${crop}?release=${release}`;

export function portalPresentation(prefix: string) {
  return {
    release_id: release,
    template_version: 1,
    brand: {
      name: "Example Advisory",
      disclosure: "Example brokerage disclosure.",
      primaryColor: "#14213d",
      accentColor: "#d97706",
    },
    candidates: [
      {
        id: candidateIds.sale,
        identity: { address: { street: "100 Example Parkway", city: "Austin", region: "TX", postalCode: "78701" } },
        offering: "sale",
        facts: {
          salePrice: cited({ amount: 1250000, unit: "USD" }, 1),
          buildingArea: cited({ amount: 6400, unit: "sq_ft" }, 1),
        },
        locator: { point: [-97.74, 30.27], precision: "approximate" },
        media: [
          { cropId: crops.sale, kind: "photo", href: portalMedia(prefix, crops.sale) },
          {
            cropId: crops.partner,
            kind: "floor_plan",
            href: `/api/engine/deals/${deal}/presentation/crops/${crops.partner}`,
          },
        ],
        websiteNote: "Corner lot <img src=x onerror=alert(1)> near the clinic.",
      },
      {
        id: candidateIds.lease,
        identity: { address: { street: "200 Example Avenue", city: "Austin", region: "TX" }, suite: "210" },
        offering: "lease",
        facts: {
          leaseRate: cited({ amount: 31, unit: "USD_per_sq_ft", period: "year", basis: "nnn" }, 2),
          offeredArea: cited({ amount: 2150, unit: "sq_ft" }, 2),
        },
        locator: { point: [-97.7, 30.3], precision: "reviewed_destination", source: { kind: "partner" } },
        media: [
          { cropId: crops.stale, kind: "photo", href: `${prefix}/deals/${deal}/media/${crops.stale}?release=${deal}` },
          { cropId: crops.lease, kind: "photo", href: portalMedia(prefix, crops.lease) },
        ],
      },
      {
        id: candidateIds.unpinned,
        identity: { address: { street: "300 Example Court", city: "Round Rock", region: "TX" } },
        offering: "sale_and_lease",
        facts: { salePrice: cited({ amount: 900000, unit: "USD" }, 3) },
        media: [],
      },
    ],
  };
}

export function portalWebsitePage(preview: boolean) {
  const prefix = preview ? "/preview" : "";
  return {
    viewer: {
      name: "Example Contact",
      preview,
      app_origin: preview ? "https://app.example.test" : null,
      deals: [{ id: deal, name: dealName, has_website: true, partner_first_name: preview ? "Dell" : "Joe" }],
    },
    deal_id: deal,
    release_id: release,
    properties: [],
    presentation: portalPresentation(prefix),
  };
}
