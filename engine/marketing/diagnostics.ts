const channels = ["linkedin", "instagram", "facebook", "x"] as const;
export type Channel = (typeof channels)[number];

const hour = 3_600_000;
const organicMaturityHours = 168;
const paidMaturityHours = 72;
const windowDays = 30;

function isChannel(platform: string): platform is Channel {
	return (channels as readonly string[]).includes(platform);
}

/** The 90% Wilson score lower bound of a success rate; z = 1.645 is one-sided 95%, two-sided 90%. */
export function wilsonLowerBound(successes: number, trials: number, z = 1.645) {
	return wilsonBounds(successes, trials, z).lower;
}

function wilsonBounds(successes: number, trials: number, z = 1.645) {
	if (!(trials > 0)) return { lower: 0, upper: 1 };
	const p = Math.min(Math.max(successes / trials, 0), 1);
	const z2 = z * z;
	const center = p + z2 / (2 * trials);
	const spread = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
	const denominator = 1 + z2 / trials;
	const clamp = (value: number) => Math.min(Math.max(value, 0), 1);
	return {
		lower: clamp((center - spread) / denominator),
		upper: clamp((center + spread) / denominator),
	};
}

function median(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	if (sorted.length === 0) return null;
	return sorted.length % 2
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

// Each channel's own high-intent actions. Platforms that do not report them fall back to all engagement.
const nativeMetrics: Record<Channel, readonly string[]> = {
	linkedin: ["saves"],
	instagram: ["shares", "saves"],
	facebook: ["shares"],
	x: ["saves", "comments"],
};
const engagementMetrics = ["reactions", "comments", "shares", "saves"];
const impressionFloor: Record<Channel, number> = {
	linkedin: 2500,
	instagram: 2500,
	facebook: 1500,
	x: 2500,
};
const minimumPosts = 5;

/** A key present with null is a reported metric that was not measured; an absent key was never reported. */
export type Reading = {
	post_id: string;
	platform: string;
	published_at: string;
	idea_id: string | null;
	design_template_id: string | null;
	// Labels the App shows beside a ranked post; the rankings never read them.
	social_account_id?: string;
	account_handle?: string;
	text_preview?: string | null;
	metrics: Record<string, number | null>;
};

type Basis = "native" | "engagement";

function actions(reading: Reading, names: readonly string[]) {
	let total = 0;
	for (const name of names) {
		const value = reading.metrics[name];
		if (value === null || value === undefined) return null;
		total += value;
	}
	return total;
}

function engagement(reading: Reading) {
	return actions(
		reading,
		engagementMetrics.filter((name) => name in reading.metrics),
	);
}

export function rollingChannelRankings(readings: Reading[], now: Date) {
	const matureBy = now.getTime() - organicMaturityHours * hour;
	const windowStart = now.getTime() - windowDays * 24 * hour;
	return channels.flatMap((platform) => {
		const mature = readings.filter((reading) => {
			const published = Date.parse(reading.published_at);
			const views = reading.metrics.views;
			return (
				reading.platform === platform &&
				published <= matureBy &&
				published >= windowStart &&
				typeof views === "number" &&
				views > 0
			);
		});
		const native = nativeMetrics[platform];
		// One basis per channel, so a rate never mixes native actions with all engagement.
		const basis: Basis = mature.every(
			(reading) => actions(reading, native) !== null,
		)
			? "native"
			: "engagement";
		const scored = mature.flatMap((reading) => {
			const successes =
				basis === "native" ? actions(reading, native) : engagement(reading);
			const impressions = reading.metrics.views as number;
			return successes === null
				? []
				: [{ reading, successes, impressions, rate: successes / impressions }];
		});
		if (scored.length === 0) return [];
		const median_rate = median(scored.map(({ rate }) => rate)) as number;
		const impressions = scored.reduce((sum, post) => sum + post.impressions, 0);
		const posts = scored
			.map(({ reading, successes, impressions, rate }) => ({
				post_id: reading.post_id,
				idea_id: reading.idea_id,
				design_template_id: reading.design_template_id,
				social_account_id: reading.social_account_id,
				account_handle: reading.account_handle,
				text_preview: reading.text_preview,
				published_at: reading.published_at,
				impressions,
				high_intent_actions: successes,
				rate,
				rpi_vs_median: median_rate > 0 ? rate / median_rate : null,
				wilson_lb_90: wilsonLowerBound(successes, impressions),
			}))
			.sort(
				(a, b) =>
					b.wilson_lb_90 - a.wilson_lb_90 ||
					(a.post_id < b.post_id ? -1 : a.post_id > b.post_id ? 1 : 0),
			);
		return [
			{
				platform,
				basis,
				median_rate,
				mature_posts: posts.length,
				impressions,
				sample_sufficient:
					posts.length >= minimumPosts &&
					impressions >= impressionFloor[platform],
				posts,
			},
		];
	});
}

export type PaidFunnelMetrics = {
	format: string;
	hours_running: number;
	impressions: number;
	cold_freq_7d: number | null;
	cold_freq_30d: number | null;
	warm_freq_7d: number | null;
	warm_freq_30d: number | null;
	plays_3s: number | null;
	thruplays_15s: number | null;
	outbound_clicks: number;
	landing_page_views: number;
	submits: number;
	qualified_calls: number;
};

const funnelActions = {
	hold_no_touch:
		"Change nothing until the ad has run 48 hours and 150 impressions.",
	fix_delivery_frequency:
		"Widen or refresh only the audience to lower frequency.",
	fix_hook: "Change only the first three seconds.",
	fix_body: "Change only the body after the first three seconds.",
	fix_offer_cta: "Change only the offer or call to action.",
	fix_handoff: "Change only the click-to-page handoff and page load.",
	fix_landing_page: "Change only the landing page.",
	fix_crm_quality: "Change only the targeting or qualifying questions.",
	healthy_or_winner: "No funnel change is indicated by the measured stages.",
} as const;
type FunnelFlag = keyof typeof funnelActions;

const ratio = (numerator: number | null, denominator: number | null) =>
	numerator !== null && denominator !== null && denominator > 0
		? numerator / denominator
		: null;

function funnelRatios(metrics: PaidFunnelMetrics) {
	return {
		thumbstop_rate:
			metrics.format === "video"
				? ratio(metrics.plays_3s, metrics.impressions)
				: null,
		// Hold is judged among viewers who stopped, never against impressions.
		conditional_hold_rate:
			metrics.format === "video"
				? ratio(metrics.thruplays_15s, metrics.plays_3s)
				: null,
		outbound_ctr: ratio(metrics.outbound_clicks, metrics.impressions),
		lpv_rate: ratio(metrics.landing_page_views, metrics.outbound_clicks),
		landing_cvr: ratio(metrics.submits, metrics.landing_page_views),
		qualified_rate: ratio(metrics.qualified_calls, metrics.submits),
	};
}

function saturationFlags(metrics: PaidFunnelMetrics) {
	return (
		[
			["cold_7d", metrics.cold_freq_7d, 2.5],
			["cold_30d", metrics.cold_freq_30d, 3.5],
			["warm_7d", metrics.warm_freq_7d, 4.5],
			["warm_30d", metrics.warm_freq_30d, 8],
		] as const
	).flatMap(([flag, frequency, limit]) =>
		frequency !== null && frequency >= limit ? [flag] : [],
	);
}

type FunnelReading = {
	metrics: PaidFunnelMetrics;
	ratios: ReturnType<typeof funnelRatios>;
	saturated: boolean;
};

const below = (value: number | null, floor: number) =>
	value !== null && value < floor;

const funnelStages: readonly [
	FunnelFlag,
	(reading: FunnelReading) => boolean,
][] = [
	[
		"hold_no_touch",
		({ metrics }) => metrics.hours_running < 48 || metrics.impressions < 150,
	],
	["fix_delivery_frequency", ({ saturated }) => saturated],
	["fix_hook", ({ ratios }) => below(ratios.thumbstop_rate, 0.2)],
	["fix_body", ({ ratios }) => below(ratios.conditional_hold_rate, 0.15)],
	[
		"fix_offer_cta",
		({ metrics, ratios }) =>
			metrics.impressions >= 300 && below(ratios.outbound_ctr, 0.005),
	],
	[
		"fix_handoff",
		({ metrics, ratios }) =>
			metrics.outbound_clicks >= 30 && below(ratios.lpv_rate, 0.6),
	],
	[
		"fix_landing_page",
		({ metrics: { landing_page_views, submits } }) =>
			landing_page_views >= 50 &&
			// A low conversion rate needs evidence of a high non-submit rate.
			wilsonLowerBound(landing_page_views - submits, landing_page_views) > 0.95,
	],
	[
		"fix_crm_quality",
		({ metrics, ratios }) =>
			metrics.submits >= 10 && below(ratios.qualified_rate, 0.25),
	],
];

/** Reads the funnel upstream to downstream and names the first stage to fix. All-click CTR is never read. */
export function diagnosePaidFunnel(metrics: PaidFunnelMetrics) {
	const ratios = funnelRatios(metrics);
	const saturation_flags = saturationFlags(metrics);
	const reading = { metrics, ratios, saturated: saturation_flags.length > 0 };
	const primary_flag: FunnelFlag =
		funnelStages.find(([, failing]) => failing(reading))?.[0] ??
		"healthy_or_winner";
	return {
		ratios,
		primary_flag,
		saturation_flags,
		action: funnelActions[primary_flag],
	};
}

/** One post (organic) or one completed sprint (paid) in a cohort that shares the trait being learned. */
export type CohortMember = {
	locator: string;
	platform: string;
	finished_at: string;
	impressions: number;
	successes: number;
};

export type LearningCandidate = {
	platform: string;
	mode: "organic" | "paid";
	horizon: "tactical" | "macro";
	baseline_rate: number;
	members: CohortMember[];
};

const learningGates = [
	"single_channel",
	"maturity",
	"sample_floor",
	"consistency",
	"effect_size",
	"bound_separation",
] as const;
type LearningGate = (typeof learningGates)[number];

// Ratios such as 21/1000 against 0.03 land a hair off an inclusive threshold in floating point.
const tolerance = 1e-9;

/** A repeated or unmeasured result adds no evidence, so only distinct sources with impressions count. */
function measuredUnits(members: CohortMember[]) {
	return new Set(
		members
			.filter(
				({ locator, impressions }) => impressions > 0 && locator.trim() !== "",
			)
			.map(({ locator }) => locator),
	).size;
}

export function evaluateLearningCandidate(
	candidate: LearningCandidate,
	now: Date,
) {
	const { platform, mode, members, baseline_rate } = candidate;
	const measured = measuredUnits(members);
	const impressions = members.reduce((sum, m) => sum + m.impressions, 0);
	const successes = members.reduce((sum, m) => sum + m.successes, 0);
	const rate = impressions > 0 ? successes / impressions : 0;
	const rpi_vs_median = baseline_rate > 0 ? rate / baseline_rate : null;
	const positive = rpi_vs_median !== null && rpi_vs_median >= 1;
	const bounds = wilsonBounds(successes, impressions);
	const maturity = mode === "paid" ? paidMaturityHours : organicMaturityHours;
	const agreeing = members.filter(({ impressions, successes }) => {
		const memberRate = impressions > 0 ? successes / impressions : 0;
		return positive ? memberRate > baseline_rate : memberRate < baseline_rate;
	}).length;
	const passed: Record<LearningGate, boolean> = {
		single_channel:
			isChannel(platform) &&
			members.every((member) => member.platform === platform),
		maturity:
			members.length > 0 &&
			members.every(
				({ finished_at }) =>
					now.getTime() - Date.parse(finished_at) >= maturity * hour,
			),
		sample_floor:
			mode === "paid"
				? measured >= 2
				: isChannel(platform) &&
					measured >= minimumPosts &&
					impressions >= impressionFloor[platform],
		consistency: members.length > 0 && agreeing / members.length >= 0.6,
		effect_size:
			rpi_vs_median !== null &&
			(rpi_vs_median >= 1.25 - tolerance || rpi_vs_median <= 0.7 + tolerance),
		bound_separation: positive
			? bounds.lower > baseline_rate
			: bounds.upper < baseline_rate,
	};
	return {
		direction: positive ? ("positive" as const) : ("negative" as const),
		rpi_vs_median,
		wilson_lb_90: bounds.lower,
		wilson_ub_90: bounds.upper,
		failed_gates: learningGates.filter((gate) => !passed[gate]),
	};
}
