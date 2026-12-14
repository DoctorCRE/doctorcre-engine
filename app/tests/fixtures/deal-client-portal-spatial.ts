// Made-up portal records for the Client portal tab's spatial specs. Every name, address and email is invented.
import type { JsonValue } from "e2e";
import { populatedDealRoom } from "./spatial-records.ts";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const day = (offset: number) => new Date(Date.UTC(2026, 11, 1 + offset)).toISOString().slice(0, 10);

const portalRoom = (id: string, name: string): Json => ({
  ...populatedDealRoom,
  id,
  deal_id: id,
  name,
  client_name: `${name} Group`,
  client_portal_url: "https://website.example.test/demo-portal",
  // A current workflow lets the partner prepare a client copy.
  checklist: {
    schema_version: "deal-checklist.v1",
    template_state: "current",
    workflow: { state: "current" },
    phases: [],
  },
});

export const fullPortalId = uuid(12001);
export const fullPortalRoom = portalRoom(fullPortalId, "Demo Busy Portal Practice");
export const sparsePortalId = uuid(12002);
export const sparsePortalRoom: Json = {
  ...portalRoom(sparsePortalId, "Demo Quiet Portal Practice"),
  client_portal_url: null,
};

const contact = (index: number, enrolled: boolean) => ({
  party_id: uuid(12100 + index),
  name: `Demo Contact ${index + 1}`,
  enrolled,
  email_id: enrolled ? uuid(12200 + index) : null,
  emails: index === 5 ? [] : [{ id: uuid(12200 + index), address: `contact${index + 1}@example.test` }],
});
const kinds = ["deal_summary", "next_step", "critical_date", "document_version", "client_copy", "property"];

/** Three people in the portal, three waiting, and a dozen items, half of them shared. */
export const fullSharing: Json = {
  portal_url: "https://portal.example.test/demo-busy",
  website_parity_revision: 2,
  contacts: Array.from({ length: 6 }, (_, index) => contact(index, index < 3)),
  shareable: Array.from({ length: 12 }, (_, index) => ({
    kind: kinds[index % kinds.length] ?? "deal_summary",
    subject_id: uuid(12300 + index),
    label: `Demo shared item ${index + 1} with a longer example label`,
    due_on: index % 2 ? day(index) : null,
  })),
  releases: Array.from({ length: 6 }, (_, index) => ({
    id: uuid(12400 + index),
    kind: kinds[(index * 2) % kinds.length] ?? "deal_summary",
    subject_id: uuid(12300 + index * 2),
  })),
};
export const sparseSharing: Json = { portal_url: "", contacts: [], shareable: [], releases: [] };

export const fullThread: Json = {
  visible_to: ["Demo Contact 1", "Demo Contact 2", "Demo Contact 3"],
  messages: Array.from({ length: 14 }, (_, index) => ({
    author: index % 2 ? "Demo Contact 1" : "Demo Broker",
    author_kind: index % 2 ? "client" : "broker",
    body: `Demo message ${index + 1}. The example suite walk-through moves to the made-up Thursday slot, and the sample floor plan is attached for review.`,
    sent_at: `${day(-index)}T15:00:00Z`,
  })),
};
export const sparseThread: Json = { visible_to: [], messages: [] };

export const fullRequests: Json = {
  contacts: [0, 1, 2].map((index) => ({ party_id: uuid(12100 + index), name: `Demo Contact ${index + 1}` })),
  requests: Array.from({ length: 6 }, (_, index) => ({
    id: uuid(12500 + index),
    label: `Demo requested file ${index + 1}`,
    contact: `Demo Contact ${(index % 3) + 1}`,
    due_on: day(index + 3),
    state: index % 2 ? "in_review" : "requested",
    chase: index % 2 ? "paused" : "active",
    review_note: null,
    uploads:
      index % 2
        ? [
            {
              id: uuid(12600 + index),
              state: "in_review",
              created_at: `${day(-index)}T12:00:00Z`,
              review_note: null,
              filed_as: null,
            },
          ]
        : [],
  })),
};
export const sparseRequests: Json = { contacts: [], requests: [] };

const stops = [0, 1, 2].map((index) => ({
  property_id: uuid(12700 + index),
  position: index + 1,
  address: `${100 + index * 10} Example Avenue`,
  planned_start_time: `${String(9 + index).padStart(2, "0")}:00`,
  suite_label: `Suite ${200 + index}`,
}));
export const fullTours: Json = {
  contacts: [0, 1, 2].map((index) => ({ party_id: uuid(12100 + index), name: `Demo Contact ${index + 1}` })),
  reactions: [0, 1, 2].map((index) => ({
    address: `${100 + index * 10} Example Avenue`,
    property: null,
    contact: `Demo Contact ${index + 1}`,
    reaction: (["love", "maybe", "pass"] as const)[index] ?? "maybe",
    note: "Demo note about parking and light.",
    tags: ["parking"],
  })),
  tours: [0, 1].map((index) => ({
    id: uuid(12800 + index),
    planned_on: day(index + 4),
    stops,
    revisions: [2, 1].map((revision) => ({
      id: uuid(12900 + index * 10 + revision),
      plan_revision: revision,
      release_id: revision === 2 ? uuid(12950 + index) : null,
      itinerary: {
        date: day(index + 4),
        time_zone: "America/Chicago",
        stops: stops.map(({ property_id, address, planned_start_time, suite_label }) => ({
          property_id,
          address,
          time: planned_start_time,
          suite: suite_label,
          note: null,
        })),
      },
      responses: [
        {
          party_id: uuid(12100),
          name: "Demo Contact 1",
          response: "confirmed",
          note: null,
          stop_notes: { "1": "Demo stop note" },
        },
      ],
    })),
  })),
};
export const sparseTours: Json = { contacts: [], reactions: [], tours: [] };

export const fullWebsiteDraft: Json = {
  revision: 2,
  properties: [0, 1, 2].map((index) => ({
    property_id: uuid(12700 + index),
    name: `Demo Plaza ${index + 1}`,
    address: `${100 + index * 10} Example Avenue`,
    size_sf: 2400 + index * 300,
    rate: "$28.00/SF/yr",
    photo_href: null,
  })),
  reactions: [{ property_id: uuid(12700), author: "Demo Contact 1", reaction: "love", note: null, tags: [] }],
};

export const clientCopyPreview: Json = {
  snapshot_id: uuid(12990),
  content: Array.from({ length: 40 }, (_, line) => `Demo client copy line ${line + 1}.`).join("\n"),
};
