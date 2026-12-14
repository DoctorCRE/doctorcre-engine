import { z } from "zod";

const graph = "https://graph.facebook.com/v25.0";
const requestTimeoutMs = 20_000;
const transientCodes = new Set([1, 2, 4, 17, 32, 341, 613, 80004]);
const amountPattern = /^(0|[1-9][0-9]{0,12})(\.[0-9]{1,2})?$/;
const countPattern = /^(0|[1-9][0-9]{0,15})$/;

export type SpecialAdCategory = "none" | "housing";
type Placement = "facebook" | "instagram";
type Place =
	| { kind: "city"; key: string; name: string; radius_miles: number }
	| { kind: "region" | "zip"; key: string; name: string };
type Interest = { id: string; name: string };

export type ApprovedVersion = {
	special_ad_category?: SpecialAdCategory;
	audience: {
		places: readonly Place[];
		age_min: number;
		age_max: number;
		interests: readonly Interest[];
	};
	placements: readonly Placement[];
	starts_at: string;
	ends_at: string;
	daily_cap_cents: number;
	lifetime_cap_cents: number;
};

const metaCategories = {
	none: [],
	housing: ["HOUSING"],
} as const satisfies Record<SpecialAdCategory, readonly string[]>;

function objectName(
	ad_id: string,
	kind: "campaign" | "ad-set" | "creative" | "ad",
) {
	return `dcre-${ad_id}-${kind}`;
}

export function metaDailyBudget({
	daily_cap_cents,
}: {
	daily_cap_cents: number;
}) {
	return Number((BigInt(daily_cap_cents) * 4n) / 7n);
}

export class AmountRejected extends Error {
	constructor() {
		super("Meta amount is not whole cents");
		this.name = "AmountRejected";
	}
}

export function centsFromAmount({ amount }: { amount: string }) {
	const match = amountPattern.exec(amount);
	if (!match?.[1]) throw new AmountRejected();
	const fraction = (match[2] ?? ".").slice(1).padEnd(2, "0");
	return Number(match[1]) * 100 + Number(fraction);
}

export function campaignBody({
	ad_id,
	lifetime_cap_cents,
	special_ad_category = "none",
}: {
	ad_id: string;
	lifetime_cap_cents: number;
	special_ad_category?: SpecialAdCategory;
}) {
	return {
		name: objectName(ad_id, "campaign"),
		objective: "OUTCOME_TRAFFIC",
		status: "PAUSED",
		buying_type: "AUCTION",
		special_ad_categories: [...metaCategories[special_ad_category]],
		...(special_ad_category === "housing"
			? { special_ad_category_country: ["US"] }
			: {}),
		spend_cap: lifetime_cap_cents,
		is_adset_budget_sharing_enabled: false,
	};
}

function geoLocations(places: readonly Place[]) {
	const cities = places.flatMap((place) =>
		place.kind === "city"
			? [{ key: place.key, radius: place.radius_miles, distance_unit: "mile" }]
			: [],
	);
	const regions = places.flatMap((place) =>
		place.kind === "region" ? [{ key: place.key }] : [],
	);
	const zips = places.flatMap((place) =>
		place.kind === "zip" ? [{ key: place.key }] : [],
	);
	return {
		...(cities.length ? { cities } : {}),
		...(regions.length ? { regions } : {}),
		...(zips.length ? { zips } : {}),
	};
}

export function adSetBody({
	ad_id,
	campaign_id,
	version,
}: {
	ad_id: string;
	campaign_id: string;
	version: ApprovedVersion;
}) {
	const { audience, placements } = version;
	return {
		name: objectName(ad_id, "ad-set"),
		campaign_id,
		status: "PAUSED",
		daily_budget: metaDailyBudget(version),
		billing_event: "IMPRESSIONS",
		optimization_goal: "LINK_CLICKS",
		bid_strategy: "LOWEST_COST_WITHOUT_CAP",
		destination_type: "WEBSITE",
		start_time: version.starts_at,
		end_time: version.ends_at,
		targeting: {
			geo_locations: geoLocations(audience.places),
			age_min: audience.age_min,
			age_max: audience.age_max,
			...(audience.interests.length
				? {
						flexible_spec: [
							{
								interests: audience.interests.map(({ id, name }) => ({
									id,
									name,
								})),
							},
						],
					}
				: {}),
			publisher_platforms: [...placements],
			...(placements.includes("facebook")
				? { facebook_positions: ["feed"] }
				: {}),
			...(placements.includes("instagram")
				? { instagram_positions: ["stream"] }
				: {}),
			targeting_automation: { advantage_audience: 0 },
		},
	};
}

export function creativeBody({
	ad_id,
	page_id,
	instagram_user_id,
	message,
	headline,
	call_to_action,
	link,
	image_hash,
}: {
	ad_id: string;
	page_id: string;
	instagram_user_id: string | null;
	message: string;
	headline: string;
	call_to_action: "LEARN_MORE" | "CONTACT_US" | "SIGN_UP";
	link: string;
	image_hash: string | null;
}) {
	return {
		name: objectName(ad_id, "creative"),
		object_story_spec: {
			page_id,
			...(instagram_user_id === null ? {} : { instagram_user_id }),
			link_data: {
				link,
				message,
				name: headline,
				...(image_hash === null ? {} : { image_hash }),
				call_to_action: { type: call_to_action, value: { link } },
			},
		},
	};
}

export function adBody({
	ad_id,
	ad_set_id,
	creative_id,
}: {
	ad_id: string;
	ad_set_id: string;
	creative_id: string;
}) {
	return {
		name: objectName(ad_id, "ad"),
		adset_id: ad_set_id,
		creative: { creative_id },
		status: "PAUSED",
	};
}

export type MetaReadback = {
	spend_cap: string | null;
	objective: string;
	special_ad_categories: readonly string[];
	daily_budget: string | null;
	start_time: string;
	end_time: string | null;
	age_min: number;
	age_max: number;
	publisher_platforms: readonly string[];
	advantage_audience: number | null;
	statuses: readonly string[];
};

type ReadbackField =
	| "spend_cap"
	| "objective"
	| "special_ad_categories"
	| "daily_budget"
	| "start_time"
	| "end_time"
	| "age_min"
	| "age_max"
	| "publisher_platforms"
	| "advantage_audience"
	| "status";

function sameInstant(read: string | null, approved: string) {
	return read !== null && Date.parse(read) === Date.parse(approved);
}

function sameList(read: readonly string[], approved: readonly string[]) {
	return read.join(",") === approved.join(",");
}

export function matchesApproval({
	approved,
	read,
}: {
	approved: ApprovedVersion;
	read: MetaReadback;
}): ReadbackField[] {
	const checks: [ReadbackField, boolean][] = [
		["spend_cap", read.spend_cap === String(approved.lifetime_cap_cents)],
		["objective", read.objective === "OUTCOME_TRAFFIC"],
		[
			"special_ad_categories",
			sameList(
				read.special_ad_categories,
				metaCategories[approved.special_ad_category ?? "none"],
			),
		],
		["daily_budget", read.daily_budget === String(metaDailyBudget(approved))],
		["start_time", sameInstant(read.start_time, approved.starts_at)],
		["end_time", sameInstant(read.end_time, approved.ends_at)],
		["age_min", read.age_min === approved.audience.age_min],
		["age_max", read.age_max === approved.audience.age_max],
		[
			"publisher_platforms",
			sameList(
				read.publisher_platforms.toSorted(),
				approved.placements.toSorted(),
			),
		],
		["advantage_audience", read.advantage_audience === 0],
		["status", read.statuses.every((status) => status === "PAUSED")],
	];
	return checks.flatMap(([field, matches]) => (matches ? [] : [field]));
}

export type MetaOutcome =
	| "ok"
	| "retry"
	| "refused:needs_ads_token"
	| `refused:meta_refused_${number}`;

export function metaOutcome({
	status,
	error_code,
}: {
	status: number | null;
	error_code: number | null;
}): MetaOutcome {
	if (status === null) return "retry";
	if (status >= 200 && status < 300) return "ok";
	if (error_code !== null && transientCodes.has(error_code)) return "retry";
	if (status >= 400 && status < 500) {
		return error_code === 190
			? "refused:needs_ads_token"
			: `refused:meta_refused_${status}`;
	}
	return "retry";
}

export function insightsUrl({
	campaign_id,
	since,
	until,
}: {
	campaign_id: string;
	since: string;
	until: string;
}) {
	const query = new URLSearchParams({
		fields: "spend,impressions,inline_link_clicks,date_start",
		time_increment: "1",
		time_range: JSON.stringify({ since, until }),
		limit: "100",
	});
	return `${graph}/${encodeURIComponent(campaign_id)}/insights?${query}`;
}

export type MetaAdsAccess = {
	fetcher: typeof fetch;
	ad_account_id: string;
	token: string;
};

export type MetaCall<T> =
	| { outcome: "ok"; value: T }
	| { outcome: Exclude<MetaOutcome, "ok"> };

const metaId = z.string().regex(/^[0-9]+$/);
const graphError = z.object({ error: z.object({ code: z.int() }) });
const createdObject = z.object({ id: metaId });
const namedObjects = z.object({
	data: z.array(z.object({ id: metaId, name: z.string() })),
});
const uploadedImages = z.object({
	images: z.record(
		z.string(),
		z.object({ hash: z.string().regex(/^[0-9a-f]+$/i) }),
	),
});
const statusChanged = z.object({ success: z.literal(true) });
const campaignRead = z.object({
	objective: z.string(),
	status: z.string(),
	spend_cap: z.string().optional(),
	special_ad_categories: z.array(z.string()).default([]),
});
const adSetRead = z.object({
	status: z.string(),
	daily_budget: z.string().optional(),
	start_time: z.string(),
	end_time: z.string().optional(),
	targeting: z.object({
		age_min: z.int(),
		age_max: z.int(),
		publisher_platforms: z.array(z.string()).default([]),
		targeting_automation: z
			.object({ advantage_audience: z.int().optional() })
			.optional(),
	}),
});
const adRead = z.object({ status: z.string() });
const pageRead = z.object({
	instagram_business_account: z.object({ id: metaId }).optional(),
});
const insightsRead = z.object({
	data: z.array(
		z.object({
			date_start: z.iso.date(),
			spend: z.string(),
			impressions: z.string().default("0"),
			inline_link_clicks: z.string().default("0"),
		}),
	),
});
const effectiveStatusRead = z.object({ effective_status: z.string() });

type GraphRequest = { method: "GET" } | { method: "POST"; body: object };

async function graphCall<T>(
	access: MetaAdsAccess,
	url: string,
	request: GraphRequest,
	schema: z.ZodType<T>,
): Promise<MetaCall<T>> {
	const authorization = { Authorization: `Bearer ${access.token}` };
	let response: Response;
	try {
		response = await access.fetcher(url, {
			redirect: "manual",
			signal: AbortSignal.timeout(requestTimeoutMs),
			...(request.method === "GET"
				? { method: "GET", headers: authorization }
				: {
						method: "POST",
						headers: { ...authorization, "Content-Type": "application/json" },
						body: JSON.stringify(request.body),
					}),
		});
	} catch {
		return { outcome: "retry" };
	}
	const body: unknown = await response.json().catch(() => undefined);
	const error = graphError.safeParse(body);
	const outcome = metaOutcome({
		status: response.status,
		error_code: error.success ? error.data.error.code : null,
	});
	if (outcome !== "ok") return { outcome };
	const parsed = schema.safeParse(body);
	return parsed.success
		? { outcome: "ok", value: parsed.data }
		: { outcome: "retry" };
}

function objectUrl(id: string, fields?: string) {
	const path = `${graph}/${encodeURIComponent(id)}`;
	return fields ? `${path}?${new URLSearchParams({ fields })}` : path;
}

function accountUrl(access: MetaAdsAccess, edge: string) {
	return `${graph}/${encodeURIComponent(access.ad_account_id)}/${edge}`;
}

export type NameMatch =
	| { kind: "none" }
	| { kind: "one"; id: string }
	| { kind: "several" };

export async function findByName(
	access: MetaAdsAccess,
	{
		edge,
		name,
	}: { edge: "campaigns" | "adsets" | "adcreatives" | "ads"; name: string },
): Promise<MetaCall<NameMatch>> {
	const query = new URLSearchParams({
		fields: "id,name",
		filtering: JSON.stringify([
			{ field: "name", operator: "EQUAL", value: name },
		]),
		limit: "2",
	});
	const found = await graphCall(
		access,
		`${accountUrl(access, edge)}?${query}`,
		{ method: "GET" },
		namedObjects,
	);
	if (found.outcome !== "ok") return found;
	const [first, second] = found.value.data.filter((item) => item.name === name);
	const value: NameMatch = second
		? { kind: "several" }
		: first
			? { kind: "one", id: first.id }
			: { kind: "none" };
	return { outcome: "ok", value };
}

export async function createObject(
	access: MetaAdsAccess,
	{
		edge,
		body,
	}: { edge: "campaigns" | "adsets" | "adcreatives" | "ads"; body: object },
): Promise<MetaCall<string>> {
	const created = await graphCall(
		access,
		accountUrl(access, edge),
		{ method: "POST", body },
		createdObject,
	);
	return created.outcome === "ok"
		? { outcome: "ok", value: created.value.id }
		: created;
}

export async function uploadImage(
	access: MetaAdsAccess,
	{ bytes_base64 }: { bytes_base64: string },
): Promise<MetaCall<string>> {
	const uploaded = await graphCall(
		access,
		accountUrl(access, "adimages"),
		{ method: "POST", body: { bytes: bytes_base64 } },
		uploadedImages,
	);
	if (uploaded.outcome !== "ok") return uploaded;
	const [image, ...others] = Object.values(uploaded.value.images);
	return image && !others.length
		? { outcome: "ok", value: image.hash }
		: { outcome: "retry" };
}

export async function readBack(
	access: MetaAdsAccess,
	{
		campaign_id,
		ad_set_id,
		ad_id,
	}: { campaign_id: string; ad_set_id: string; ad_id: string },
): Promise<MetaCall<MetaReadback>> {
	const get = { method: "GET" } as const;
	const campaign = await graphCall(
		access,
		objectUrl(
			campaign_id,
			"name,objective,status,spend_cap,special_ad_categories",
		),
		get,
		campaignRead,
	);
	if (campaign.outcome !== "ok") return campaign;
	const adSet = await graphCall(
		access,
		objectUrl(
			ad_set_id,
			"name,status,daily_budget,start_time,end_time,targeting",
		),
		get,
		adSetRead,
	);
	if (adSet.outcome !== "ok") return adSet;
	const ad = await graphCall(
		access,
		objectUrl(ad_id, "name,status,creative{id}"),
		get,
		adRead,
	);
	if (ad.outcome !== "ok") return ad;
	const { targeting } = adSet.value;
	return {
		outcome: "ok",
		value: {
			spend_cap: campaign.value.spend_cap ?? null,
			objective: campaign.value.objective,
			special_ad_categories: campaign.value.special_ad_categories,
			daily_budget: adSet.value.daily_budget ?? null,
			start_time: adSet.value.start_time,
			end_time: adSet.value.end_time ?? null,
			age_min: targeting.age_min,
			age_max: targeting.age_max,
			publisher_platforms: targeting.publisher_platforms,
			advantage_audience:
				targeting.targeting_automation?.advantage_audience ?? null,
			statuses: [campaign.value.status, adSet.value.status, ad.value.status],
		},
	};
}

export async function setStatus(
	access: MetaAdsAccess,
	{
		object_id,
		status,
	}: { object_id: string; status: "PAUSED" | "ACTIVE" | "ARCHIVED" },
): Promise<MetaCall<null>> {
	const changed = await graphCall(
		access,
		objectUrl(object_id),
		{ method: "POST", body: { status } },
		statusChanged,
	);
	return changed.outcome === "ok" ? { outcome: "ok", value: null } : changed;
}

export async function readInstagramAccount(
	access: MetaAdsAccess,
	{ page_id }: { page_id: string },
): Promise<MetaCall<string | null>> {
	const page = await graphCall(
		access,
		objectUrl(page_id, "instagram_business_account"),
		{ method: "GET" },
		pageRead,
	);
	return page.outcome === "ok"
		? {
				outcome: "ok",
				value: page.value.instagram_business_account?.id ?? null,
			}
		: page;
}

export type SpendDay = {
	day: string;
	spend_cents: number;
	impressions: number;
	link_clicks: number;
};

function countFrom(text: string) {
	if (!countPattern.test(text)) throw new AmountRejected();
	const count = Number(text);
	if (!Number.isSafeInteger(count)) throw new AmountRejected();
	return count;
}

export async function readInsights(
	access: MetaAdsAccess,
	range: { campaign_id: string; since: string; until: string },
): Promise<MetaCall<SpendDay[]> | { outcome: "rejected" }> {
	const insights = await graphCall(
		access,
		insightsUrl(range),
		{ method: "GET" },
		insightsRead,
	);
	if (insights.outcome !== "ok") return insights;
	try {
		const value = insights.value.data.map((row) => ({
			day: row.date_start,
			spend_cents: centsFromAmount({ amount: row.spend }),
			impressions: countFrom(row.impressions),
			link_clicks: countFrom(row.inline_link_clicks),
		}));
		return { outcome: "ok", value };
	} catch (error) {
		if (error instanceof AmountRejected) return { outcome: "rejected" };
		throw error;
	}
}

export async function readEffectiveStatus(
	access: MetaAdsAccess,
	{ ad_id }: { ad_id: string },
): Promise<MetaCall<string>> {
	const ad = await graphCall(
		access,
		objectUrl(ad_id, "effective_status"),
		{ method: "GET" },
		effectiveStatusRead,
	);
	return ad.outcome === "ok"
		? { outcome: "ok", value: ad.value.effective_status }
		: ad;
}
