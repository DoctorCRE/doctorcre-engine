// Synthetic presentation builder & client portal fixture records. Every name, address, and email is invented.
import type { JsonValue } from "e2e";
import {
  fullPortalId,
  fullPortalRoom,
  fullRequests,
  fullSharing,
  fullThread,
  fullTours,
} from "./deal-client-portal-spatial.ts";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

export const presentationDealId = fullPortalId;
export const presentationDealRoom = fullPortalRoom;
export const presentationSharing = fullSharing;
export const presentationRequests = fullRequests;
export const presentationThread = fullThread;
export const presentationTours = fullTours;

export const propertyId = uuid(14001);
const suiteOneId = uuid(14002);
const suiteTwoId = uuid(14003);
export const cropOneId = uuid(14004);
const cropTwoId = uuid(14005);
const stopOneId = uuid(14006);
export const releaseId = uuid(14007);
export const propertyReleaseId = uuid(14008);
export const tourPlanId = uuid(14009);
export const itineraryId = uuid(14010);
const contactPartyId = uuid(12100);
export const digestSha = "d".repeat(64);
export const samplePdfText = "%PDF-1.4\n%%EOF";
export const sampleSvgText =
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#14213d"/></svg>';

export function makeDraft(revision: number, approval: "held" | "website" | "tour" | "both"): Json {
  return {
    revision,
    properties: [{ id: propertyId, address: "100 Example Medical Park", name: "Example Medical Park" }],
    presentation: {
      brand: { kind: "practice" },
      websiteOrder: [suiteOneId, suiteTwoId],
      candidates: {
        [suiteOneId]: {
          id: suiteOneId,
          propertyId,
          source: { kind: "partner", rowKey: "suite-200", attestation: "Partner entry" },
          identity: {
            address: { street: "100 Example Medical Park", city: "Austin", region: "TX", postalCode: "78701" },
            suite: "200",
          },
          offering: "lease",
          facts: {
            offeredArea: {
              state: "sourced",
              value: { amount: 2400, unit: "sq_ft" },
              evidence: [{ kind: "partner", rowKey: "area-200", attestation: "Listing survey" }],
            },
            leaseRate: {
              state: "sourced",
              value: { amount: 32, unit: "USD_per_sq_ft", period: "year", basis: "nnn" },
              evidence: [{ kind: "partner", rowKey: "rate-200", attestation: "Listing survey" }],
            },
          },
          media: [{ cropId: cropOneId, kind: "photo", approval }],
          websiteNote: "Ground floor suite with direct patient parking.",
        },
        [suiteTwoId]: {
          id: suiteTwoId,
          propertyId,
          source: { kind: "partner", rowKey: "suite-310", attestation: "Partner entry" },
          identity: {
            address: { street: "100 Example Medical Park", city: "Austin", region: "TX", postalCode: "78701" },
            suite: "310",
          },
          offering: "lease",
          facts: {
            offeredArea: {
              state: "sourced",
              value: { amount: 3100, unit: "sq_ft" },
              evidence: [{ kind: "partner", rowKey: "area-310", attestation: "Listing survey" }],
            },
          },
          media: [{ cropId: cropTwoId, kind: "floor_plan", approval }],
        },
      },
      tour: {
        target: { date: "2026-12-22", timeZone: "America/Chicago" },
        stops: [
          {
            id: stopOneId,
            candidateId: suiteOneId,
            appointmentLocal: "09:30",
            visitMinutes: 30,
            destination: { state: "pending" },
          },
        ],
      },
    },
  };
}

export function makeWebsiteReview(revision: number): Json {
  return {
    kind: "website",
    target: { kind: "website", revision, digest: digestSha, websiteBase: null },
    projection: {
      schemaVersion: 1,
      templateVersion: 1,
      brand: {
        name: "Example Practice Advisors",
        disclosure: "Independent brokerage disclosure.",
        primaryColor: "#1b4332",
        accentColor: "#c97a2b",
      },
      assets: [{ id: cropOneId, sha256: digestSha }],
      kind: "website",
      candidates: [
        {
          id: suiteOneId,
          propertyId,
          identity: {
            address: { street: "100 Example Medical Park", city: "Austin", region: "TX", postalCode: "78701" },
            suite: "200",
          },
          offering: "lease",
          facts: {},
          media: [{ cropId: cropOneId, kind: "photo" }],
          websiteNote: "Ground floor suite with direct patient parking.",
        },
        {
          id: suiteTwoId,
          propertyId,
          identity: {
            address: { street: "100 Example Medical Park", city: "Austin", region: "TX", postalCode: "78701" },
            suite: "310",
          },
          offering: "lease",
          facts: {},
          media: [{ cropId: cropTwoId, kind: "floor_plan" }],
        },
      ],
      compatibility: [{ propertyId, candidateId: suiteOneId, photoCropId: cropOneId }],
    },
    audience: [{ partyId: contactPartyId, name: "Demo Contact 1" }],
    sharing: [{ propertyId, label: "100 Example Medical Park", alreadyShared: false }],
    url: `https://portal.example.test/w/${releaseId}`,
  };
}

export function makeTourReview(revision: number, pdfSha: string): Json {
  return {
    kind: "tour",
    target: {
      kind: "tour",
      revision,
      digest: digestSha,
      planBase: null,
      tourReleaseBase: null,
      pdf: pdfSha,
    },
    timeZone: "America/Chicago",
    stops: [{ stopId: stopOneId, candidateId: suiteOneId, propertyId, appointmentLocal: "09:30" }],
    candidates: [
      {
        id: suiteOneId,
        propertyId,
        identity: {
          address: { street: "100 Example Medical Park", city: "Austin", region: "TX", postalCode: "78701" },
          suite: "200",
        },
        offering: "lease",
        facts: {},
        media: [{ cropId: cropOneId, kind: "photo" }],
      },
    ],
    audience: [{ partyId: contactPartyId, name: "Demo Contact 1" }],
  };
}
