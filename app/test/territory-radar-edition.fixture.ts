import type { RadarCard, RadarEditionRead, RadarFeed, RadarSnapshotRead } from "../../shared/territory-radar-wire.ts";

// Synthetic Gulf Coast signals; nothing here is a real record.
export const LEAD = "00000000-0000-4000-8000-00000000e001";
export const BRIEF = "00000000-0000-4000-8000-00000000e002";
export const DINER = "00000000-0000-4000-8000-00000000e003";
export const RUMOR = "00000000-0000-4000-8000-00000000e004";
export const DEAL = "00000000-0000-4000-8000-00000000e401";

const card = (item_id: string, overrides: Partial<RadarCard> = {}): RadarCard => ({
  item_id,
  title: "Harbor Regional Hospital patient tower site plan",
  summary: "The review committee set a hearing for a four-story patient tower beside the emergency department.",
  corridor: "pensacola",
  category: "medical",
  stage: "hearing_scheduled",
  previous_stage: "filed",
  confidence: "official",
  signal_tier: 1,
  relevance: 95,
  source_name: "Example County Development Review",
  source_url: "https://records.example.test/agenda/1",
  published_at: "2026-12-11T18:00:00Z",
  my_state: null,
  corroborations: 1,
  ...overrides,
});

const lead = card(LEAD, {
  live_matches: {
    targets: [
      {
        kind: "space_need",
        id: DEAL,
        name: "Example Surgery Suite Search",
        segment: null,
        constraints: [
          { kind: "place", text: "Example Corridor" },
          { kind: "use", text: "Surgery" },
        ],
        next_move: "research",
      },
    ],
    sources: [
      {
        name: "Example County Development Review",
        url: "https://records.example.test/agenda/1",
        at: "2026-12-11T18:00:00Z",
        date_kind: "published",
        stage: "hearing_scheduled",
        area: "120,000 sf",
        delivery: null,
        use: "Hospital",
      },
    ],
    conflicts: [],
  },
});
const brief = card(BRIEF, {
  title: "Sunshine Drive-Thru Coffee double-lane pad",
  category: "restaurant",
  corridor: "okaloosa",
  stage: "approved",
  relevance: 70,
});
const diner = card(DINER, {
  title: "Bayside Bowling & Lanes entertainment center",
  category: "retail",
  corridor: "bay",
  stage: "filed",
  previous_stage: null,
  relevance: 65,
});
const rumor = card(RUMOR, {
  title: "Harbor Taproom brewery rumored for Example Corridor",
  category: "restaurant",
  corridor: "south-walton",
  stage: "rumored",
  previous_stage: null,
  confidence: "rumor",
  signal_tier: 4,
});

const story = (sources: RadarCard[], headline: string, kicker: string, writeup: string, why: string) => {
  const [first] = sources;
  if (!first) throw new Error("A story needs a source");
  return {
    headline,
    kicker,
    corridor: first.corridor,
    category: first.category,
    writeup,
    why_it_matters: why,
    sources,
  };
};

export const edition: RadarEditionRead = {
  masthead: "Gulf Coast Development Dispatch",
  editors_note:
    "Hospitals are growing up, not out, and the drive-thru lanes keep multiplying. Here is what lands on the public record before most of the coast hears about it.",
  lead_story: story(
    [lead],
    "Harbor Regional Hospital is going vertical",
    "Pensacola · Escambia · Medical",
    "A four-story patient tower is headed to its site plan hearing beside the emergency department. The plan adds beds and a new drop-off loop on the busy side of the campus. Construction staging would sit on the north lot for most of a year.",
    "More beds mean more staff, referrals and visitors circling the campus every day, which is exactly the traffic nearby medical offices want.",
  ),
  briefs: [
    story(
      [brief],
      "Two drive-thru lanes for Sunshine Coffee",
      "Fort Walton Beach · Restaurant",
      "Approved plans show a double-lane drive-thru coffee pad at a signalized corner.",
      "Morning commuters stack up in the lanes and see every sign on the corner.",
    ),
    story(
      [diner],
      "Bowling comes back to the beach",
      "Panama City Beach · Retail",
      "Bayside Bowling & Lanes filed for a twenty-lane entertainment center with a kitchen and arcade.",
      "Evening crowds mean free eyeballs for every office sign facing the lot.",
    ),
  ],
  corridor_dispatches: [
    {
      corridor: "okaloosa",
      headline: "Okaloosa keeps feeding commuters",
      writeup: "Coffee, a quick-serve chicken pad and a tire shop all moved this week along the same stretch.",
      sources: [brief],
    },
  ],
  rumor_mill: [
    {
      headline: "A taproom for the beach road?",
      corridor: "south-walton",
      writeup: "Talk of a brewery and taproom near the beach road. Nothing is filed yet.",
      sources: [rumor],
    },
  ],
  composed_by: "editorial",
  composed_at: "2026-12-14T03:00:00Z",
};

export const snapshot: RadarSnapshotRead = {
  schema_version: "territory-radar-snapshot.v1",
  week_of: "2026-12-14",
  window: { from: "2026-12-07T12:30:00Z", to: "2026-12-14T12:30:00Z" },
  collector: { last_run_finished_at: "2026-12-14T02:40:00Z", missing: false },
  top: [lead, brief, diner],
  corridors: [],
  rumor_watch: [rumor],
  counts: { stories: 4, items: 5, stage_changes: 2 },
  edition,
};

export const feed: RadarFeed = {
  schema_version: "territory-radar-feed.v1",
  sources: { enabled: 2, ok_last_run: 2, failed_last_run: 0, last_run_finished_at: "2026-12-14T02:40:00Z" },
  items: [],
  next_before: null,
};
