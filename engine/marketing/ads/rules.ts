import { z } from "zod";

const placeFields = {
	key: z.string().regex(/^[A-Za-z0-9:_-]{1,40}$/),
	name: z.string().regex(/\S/),
};
const adPlace = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("city"),
		...placeFields,
		radius_miles: z.int().min(10).max(50),
	}),
	z.strictObject({ kind: z.literal("region"), ...placeFields }),
	z.strictObject({ kind: z.literal("zip"), ...placeFields }),
]);

const audience = z
	.strictObject({
		places: z.array(adPlace).min(1).max(25),
		age_min: z.int().min(18).max(65),
		age_max: z.int().min(18).max(65),
		interests: z
			.array(
				z.strictObject({
					id: z.string().regex(/^[0-9]{6,20}$/),
					name: z.string().regex(/\S/),
				}),
			)
			.max(10),
	})
	.refine(({ age_min, age_max }) => age_min <= age_max);

export const adVersionInput = z.strictObject({
	headline: z
		.string()
		.max(40)
		.regex(/^\S(.*\S)?$/s),
	call_to_action: z.enum(["LEARN_MORE", "CONTACT_US", "SIGN_UP"]),
	special_ad_category: z.enum(["none", "housing"]).default("none"),
	audience,
	placements: z
		.array(z.enum(["facebook", "instagram"]))
		.min(1)
		.max(2)
		.refine((placements) => new Set(placements).size === placements.length),
	starts_at: z.iso.datetime({ offset: true }),
	ends_at: z.iso.datetime({ offset: true }),
	daily_cap_cents: z.int().min(1000),
	lifetime_cap_cents: z.int().min(10000),
});

export type AdVersionInput = z.infer<typeof adVersionInput>;

type RuleCode =
	| "invalid_ad"
	| "daily_over_lifetime"
	| "flight_too_long"
	| "ends_before_start"
	| "starts_in_past"
	| "instagram_needs_photo"
	| "format_not_supported"
	| "housing_forbids_zip"
	| "housing_min_radius_15"
	| "housing_requires_full_age_range"
	| "housing_forbids_interests";

export function checkAdVersion({
	version,
	format,
	now,
}: {
	version: unknown;
	format: string;
	now: string | Date;
}): RuleCode[] {
	const parsed = adVersionInput.safeParse(version);
	if (!parsed.success) return ["invalid_ad"];
	const ad = parsed.data;
	const startsAt = Date.parse(ad.starts_at);
	const endsAt = Date.parse(ad.ends_at);
	const codes: RuleCode[] = [];
	if (ad.daily_cap_cents > ad.lifetime_cap_cents)
		codes.push("daily_over_lifetime");
	if (endsAt - startsAt > 90 * 86400_000) codes.push("flight_too_long");
	if (endsAt <= startsAt) codes.push("ends_before_start");
	if (startsAt <= new Date(now).getTime()) codes.push("starts_in_past");
	if (ad.placements.includes("instagram") && format !== "photo")
		codes.push("instagram_needs_photo");
	if (format !== "photo" && format !== "text")
		codes.push("format_not_supported");
	if (ad.special_ad_category === "housing") {
		const { places, age_min, age_max, interests } = ad.audience;
		if (places.some(({ kind }) => kind === "zip"))
			codes.push("housing_forbids_zip");
		if (
			places.some((place) => place.kind === "city" && place.radius_miles < 15)
		)
			codes.push("housing_min_radius_15");
		if (age_min !== 18 || age_max !== 65)
			codes.push("housing_requires_full_age_range");
		if (interests.length) codes.push("housing_forbids_interests");
	}
	return codes;
}

const clinicalToken =
	/(?:^|[^a-z0-9])(?:patients?|symptoms?|diagnos[ie]s|treatments?|implants?|root[^a-z0-9]+canals?|appointments?|prescriptions?|medical[^a-z0-9]+records?|therapy[^a-z0-9]+sessions?)(?:$|[^a-z0-9])/i;

function hasClinicalToken(value: string) {
	const decoded = value.replace(/%([a-f0-9]{2})/gi, (_, hex: string) =>
		String.fromCharCode(Number.parseInt(hex, 16)),
	);
	return (
		clinicalToken.test(decoded) ||
		clinicalToken.test(decoded.replace(/([a-z0-9])([A-Z])/g, "$1 $2"))
	);
}

export function checkAdUrlNeutrality(
	urlOrSlug: string,
	params: Readonly<Record<string, string>> | URLSearchParams = {},
): boolean {
	const url = URL.parse(urlOrSlug, "https://example.test");
	if (!url || hasClinicalToken(url.pathname)) return false;
	const custom =
		params instanceof URLSearchParams ? params : Object.entries(params);
	return [...url.searchParams, ...custom].every(
		([key, value]) => !hasClinicalToken(key) && !hasClinicalToken(value),
	);
}

export function checkNoTouchWindow({
	lastSignificantEditAt,
	now,
	minHours = 72,
}: {
	lastSignificantEditAt: string | Date;
	now: string | Date;
	minHours?: number;
}): { locked: boolean; hoursRemaining: number } {
	const elapsedHours =
		(new Date(now).getTime() - new Date(lastSignificantEditAt).getTime()) /
		3_600_000;
	const hoursRemaining = Math.max(0, minHours - elapsedHours);
	return { locked: hoursRemaining > 0, hoursRemaining };
}
