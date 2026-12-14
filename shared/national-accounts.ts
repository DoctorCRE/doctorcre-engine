import { capitalize } from "./plain-activity.ts";

export type DealCohort = "open" | "closed_won" | "lost";

type LocationDeal = {
	deal_id: string;
	name: string;
	owner: string;
	referred_on: string;
	phase: string | null;
	phase_label: string | null;
	cohort: DealCohort;
	missing: { todo_key: string; label: string }[];
	files: string[];
};
type AccountLocation = {
	location_id: string;
	name: string;
	member_since: string;
	deals: LocationDeal[];
};
type TerritoryOverlap = {
	market_id: string;
	market: string;
	location_ids: string[];
};
export type NationalAccountRollup = {
	on: string;
	name: string;
	locations: AccountLocation[];
	territory_overlaps: TerritoryOverlap[];
};

// The program requirements a brand follows for each location. Comp, invoice and commission steps stay internal.
export const BRAND_PROGRAM_CHECKS = [
	"representation",
	"requirements",
	"financing_prework",
	"market_survey",
	"tour_notes",
	"loi_submission",
	"business_terms",
	"legal_review",
	"financing_commitment",
	"executed_lease",
	"purchase_close",
	"move_in",
] as const;
const brandChecks: ReadonlySet<string> = new Set(BRAND_PROGRAM_CHECKS);

// What a brand update may say about a deal. Files, notes and terms stay with the partners.
type UpdateDeal = Pick<
	LocationDeal,
	"name" | "owner" | "phase_label" | "cohort" | "missing"
>;
type BrandUpdateSource = Pick<NationalAccountRollup, "on" | "name"> & {
	locations: { name: string; deals: UpdateDeal[] }[];
};

const DAY = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeZone: "UTC",
});

function dealLine({ name, owner, phase_label, cohort, missing }: UpdateDeal) {
	if (cohort === "closed_won") return `- ${name}: Closed.`;
	if (cohort === "lost") return `- ${name}: Did not move forward.`;
	const program = missing.filter((step) => brandChecks.has(step.todo_key));
	const needed = program.length
		? ` Still needed: ${program.map((step) => step.label).join(", ")}.`
		: "";
	return `- ${name}: ${phase_label ?? "In progress"}. ${capitalize(owner)} is leading it.${needed}`;
}

/** The chosen day bounds which locations and referrals count; each deal's state and missing steps are today's. */
export const membershipCutoff = (on: string) =>
	`Locations as of ${DAY.format(new Date(on))}, with each deal's current status and open requirements.`;

/** A copyable update for one brand, built only from its own locations' deal states. */
export function brandUpdate({ on, name, locations }: BrandUpdateSource) {
	const sections = locations.map(({ name: place, deals }) =>
		[place, ...(deals.length ? deals.map(dealLine) : ["- No deals yet."])].join(
			"\n",
		),
	);
	return [
		`${name} location update\n${membershipCutoff(on)}`,
		...sections,
	].join("\n\n");
}

/** Plain words for one duplicate territory flag. */
export function territoryConflict(
	{ market, location_ids }: TerritoryOverlap,
	locations: Pick<AccountLocation, "location_id" | "name">[],
) {
	const names = location_ids.map(
		(id) => locations.find((place) => place.location_id === id)?.name ?? id,
	);
	const listed =
		names.length > 2
			? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
			: names.join(" and ");
	return `${listed} each have an open deal in ${market}.`;
}
