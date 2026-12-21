export const PARTNERS = ["joe", "dell"] as const;
export type Partner = (typeof PARTNERS)[number];

export const DIRECTORY_CONTRACTS = [
	"vendor-directory.v1",
	"vendor-directory.v2",
] as const;
export type Contract = (typeof DIRECTORY_CONTRACTS)[number];
export const PAGE_SIZE = 25;
const SORTS = [
	"name",
	"recent",
	"vertical",
	"deal_type",
	"last_deal_desc",
	"last_deal_asc",
] as const;
export const CLIENT_CHECK_IN_PARAM = "check_in";
export const CLIENT_CHECK_IN_SORTS = ["last_contact", "next_date"] as const;
export const CLIENT_SORTS = [
	...SORTS,
	"status",
	"owner",
	"territory",
	...CLIENT_CHECK_IN_SORTS,
] as const;
export const VENDOR_SORTS = [...SORTS, "territory", "relationship"] as const;
// The tile includes clients without an open deal or closed work.
export const NO_DEAL_YET = "no_deal_yet";
export const PIPELINES = ["any", "active", "other", "unknown"] as const;

export type Dataset = "clients" | "vendors";
export type DirectoryQuery<D extends Dataset, Sort extends string> = {
	dataset: D;
	contract?: Contract;
	scope: "team" | "mine";
	q: string | null;
	owner: "all" | Partner;
	territory: string | null;
	sort: Sort;
	page: number;
	page_size: typeof PAGE_SIZE;
};
export type ClientQuery = DirectoryQuery<
	"clients",
	(typeof CLIENT_SORTS)[number]
> & {
	status: string | null;
	type: string | null;
	pipeline: (typeof PIPELINES)[number];
	// "" selects clients with no practice type.
	practice_type?: string;
	// "any", or one account’s party ID.
	national_account?: string;
	tiles?: true;
	check_in?: true;
};
export type VendorQuery = DirectoryQuery<
	"vendors",
	(typeof VENDOR_SORTS)[number]
> & {
	category: string | null;
	stage: string | null;
	disposition: string | null;
	quiet?: true;
	no_category?: true;
	markets?: true;
};

export type DirectoryIdentity = { id: string; name: string };
type DirectoryRow = DirectoryIdentity & {
	ref: string | null;
	party_kind: string;
	city: string | null;
	state: string | null;
	owner_label: string | null;
	owned_by_viewer: boolean | null;
	updated_at: string | null;
};
export type ClientTileGroup =
	| "chiropractic"
	| "dental"
	| "medical"
	| "wellness"
	| "veterinary"
	| "optometry"
	| "national";
// Checked in order, so a pediatric dentist is dental and functional medicine is wellness.
const TILE_GROUPS: [ClientTileGroup, RegExp][] = [
	["chiropractic", /\bchiro/],
	["dental", /\bdent|orthodont|endodont|periodont|prosthodont|oral surgery/],
	["veterinary", /\bvet/],
	["optometry", /\boptometr|\boptical/],
	[
		"wellness",
		/wellness|med ?spa|aesthetic|longevity|functional|iv therapy|fitness/,
	],
	[
		"medical",
		/medic|health|clinic|physician|dermatolog|primary care|therapy|wound|urgent care|cardiolog|orthop|podiatr|\bent\b|pediatric|ob\/?gyn|ophthalmolog|nephrolog/,
	],
];

export function clientTileGroupOf(
	isNationalAccount: boolean,
	vertical: string | null,
	specialty: string | null,
): ClientTileGroup | null {
	if (isNationalAccount) return "national";
	const practice = (vertical?.trim() || specialty?.trim() || "").toLowerCase();
	return TILE_GROUPS.find(([, pattern]) => pattern.test(practice))?.[0] ?? null;
}
export type ClientCheckIn = {
	last_touch: string | null;
	next_date: string | null;
	next_date_label: string | null;
};

export type ClientDirectoryRow = DirectoryRow &
	Partial<ClientCheckIn> & {
		recorded_status: string | null;
		recorded_status_label: string | null;
		recorded_status_active_pipeline: boolean | null;
		recorded_etl_status: string | null;
		recorded_client_type: string | null;
		recorded_client_type_label: string | null;
		vertical: string | null;
		deal_type?: string | null;
		last_deal_at?: string | null;
		active_deals?: DirectoryIdentity[];
		is_national_account?: boolean;
		client_tile_group?: ClientTileGroup | null;
	};
export type VendorDirectoryRow = DirectoryRow & {
	recorded_category: string | null;
	recorded_category_label: string | null;
	recorded_stage: string | null;
	recorded_stage_label: string | null;
	recorded_disposition: string | null;
	recorded_disposition_label: string | null;
	relationship_level: number | null;
	relationship_level_label: string | null;
	referral_active: boolean | null;
	is_target: boolean | null;
	out_of_market: boolean | null;
	last_touch: string | null;
	revision?: string;
};

type ContactDetails = {
	county: string | null;
	title: string | null;
	phone: string | null;
	cell: string | null;
	email: string | null;
	contact_state: string | null;
	contact_state_reason: string | null;
	contact_state_until: string | null;
	contact_state_cadence: string | null;
	record_version: number | null;
	created_at: string | null;
	party_id?: string;
};

export type ClientDirectoryRecord = ClientDirectoryRow &
	ContactDetails & {
		specialty: string | null;
		npi: string | null;
		recorded_status_note: string | null;
		subtype: string | null;
		acquisition_source: string | null;
		referred_by_party_id?: string | null;
		referred_by_name?: string | null;
		acquisition_detail: string | null;
		contact_label: string | null;
		deal_type_label: string | null;
		specialty_type_label: string | null;
		possible_duplicate_label: string | null;
		notes: string | null;
		practice_type?: string | null;
		practice_stage?: string | null;
		record_links?: { text: string; url: string }[];
		also_vendor?: boolean;
	};

type VendorDirectoryRecord = VendorDirectoryRow &
	ContactDetails & {
		relationship_level_note: string | null;
		verticals: string[] | null;
		territory: string | null;
		offers: string | null;
		seeking: string | null;
		rivalry_group: string | null;
		originated: string | null;
		intro_notes: string | null;
		links_label: string | null;
		loan_programs?: string[] | null;
		also_client?: boolean;
	};

export type DirectorySource = {
	source: string;
	source_ref: string;
	observed_at: string;
	valid_until: string;
	freshness: "fresh" | "stale" | "missing" | "unknown";
	correlation_id: string;
	safe_explanation: string;
};
export type DirectoryPartial = {
	kind: "unlabelled_recorded_codes";
	count: number;
	fields: string[];
	note: string;
} | null;

type DirectoryAnswer = {
	viewer: string;
	dataset: Dataset;
	partial: DirectoryPartial;
	recorded_field_note: string;
	source: DirectorySource;
};
export type DirectoryList = DirectoryAnswer & {
	query: DirectoryQuery<Dataset, string>;
	total: number;
	page: number;
	page_size: number;
	page_count: number;
	out_of_range: boolean;
	rows: DirectoryRow[];
	facets: object;
};
export type DirectoryRecord<
	Row extends ClientDirectoryRecord | VendorDirectoryRecord =
		| ClientDirectoryRecord
		| VendorDirectoryRecord,
> = DirectoryAnswer & {
	record: Row;
	not_in_this_read: string[];
};

export type VendorCounts = {
	count: number;
	relationship: Record<
		| "core"
		| "established"
		| "building"
		| "prospective"
		| "not_rated"
		| "parked"
		| "avoid",
		number
	>;
	quiet: number;
	markets: (DirectoryIdentity & { count: number })[];
	elsewhere: number;
	no_territory: number;
};
export type VendorSummary = {
	all: VendorCounts;
	no_category: VendorCounts;
	categories: (VendorCounts & { slug: string; label: string })[];
};

export const VENDOR_MEETINGS_SCHEMA = "vendor-meetings.v1";
export const VENDOR_MEETING_VIEWS = ["research"] as const;
export type MeetingView = (typeof VENDOR_MEETING_VIEWS)[number];
export type MeetingQuery = { q: string; limit: number; cursor?: string };
export type MeetingContact = DirectoryIdentity & {
	email: string | null;
	phone: string | null;
	cell: string | null;
};
export type MeetingOffice = {
	street_address: string;
	city: string;
	state: string;
	finding_id: string;
	source: string;
	observed_at: string;
	expires_on: string | null;
};
type PossibleMeeting = {
	title: string;
	start: string;
	end: string;
	location: string | null;
};
export type MeetingPerson = {
	vendor_id: string;
	ref: string;
	contact: MeetingContact | null;
	company: DirectoryIdentity | null;
	office: MeetingOffice | null;
	reason: string | null;
	missing: string[];
	possible_meetings: PossibleMeeting[];
};
export type MeetingPage = {
	schema: typeof VENDOR_MEETINGS_SCHEMA;
	view: MeetingView;
	total: number;
	items: MeetingPerson[];
	has_more: boolean;
	next_cursor: string | null;
	calendar: {
		state: "ready" | "empty" | "partial" | "unavailable";
		notes?: string[];
	};
};

export type VendorMeetingCandidate = Omit<
	MeetingPerson,
	"possible_meetings"
> & {
	party_id: string;
	research: {
		status: "not_researched";
		finding_id: null;
		observed_at: null;
		expires_on: null;
	};
	category: string | null;
	category_label: string | null;
	service_coverage: string | null;
};

export type VendorMeetingPage = MeetingPage & {
	items: (VendorMeetingCandidate & Pick<MeetingPerson, "possible_meetings">)[];
	calendar: MeetingPage["calendar"] & {
		scheduling: {
			state: string;
			note: string;
			window: { start: string; end: string };
			minimum_duration_minutes: number;
			items: { start: string; end: string }[];
			reason?: string;
		};
	};
	consistency: "live_keyset; restart after record changes";
};
