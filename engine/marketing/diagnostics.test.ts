import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	type CohortMember,
	diagnosePaidFunnel,
	evaluateLearningCandidate,
	type LearningCandidate,
	type PaidFunnelMetrics,
	type Reading,
	rollingChannelRankings,
	wilsonLowerBound,
} from "./diagnostics.ts";

const now = new Date("2027-03-01T12:00:00Z");
const daysAgo = (days: number) =>
	new Date(now.getTime() - days * 86_400_000).toISOString();

describe("Wilson lower bound", () => {
	test("returns the 90% bound, zero without trials and stays within [0, 1]", () => {
		assert.ok(Math.abs(wilsonLowerBound(50, 100) - 0.41884) < 1e-4);
		assert.ok(wilsonLowerBound(50, 100, 1.96) < wilsonLowerBound(50, 100));
		assert.equal(wilsonLowerBound(5, 0), 0);
		assert.equal(wilsonLowerBound(5, -1), 0);
		assert.equal(wilsonLowerBound(0, 100), 0);
		const capped = wilsonLowerBound(300, 100);
		assert.ok(capped > 0.9 && capped <= 1);
	});

	test("a big steady sample outranks a lucky small one", () => {
		assert.ok(wilsonLowerBound(500, 10_000) > wilsonLowerBound(2, 20));
	});
});

describe("channel rankings", () => {
	const reading = (
		post_id: string,
		platform: string,
		published_at: string,
		metrics: Record<string, number | null>,
		idea_id: string | null = null,
	): Reading => ({
		post_id,
		platform,
		published_at,
		idea_id,
		design_template_id: null,
		metrics,
	});

	test("Simpson's paradox: the idea that wins blended loses inside every channel", () => {
		const readings = [
			reading(
				"a-facebook",
				"facebook",
				daysAgo(10),
				{ views: 10_000, shares: 1000 },
				"idea-a",
			),
			reading(
				"b-facebook",
				"facebook",
				daysAgo(10),
				{ views: 1000, shares: 120 },
				"idea-b",
			),
			reading(
				"a-linkedin",
				"linkedin",
				daysAgo(10),
				{ views: 1000, saves: 1 },
				"idea-a",
			),
			reading(
				"b-linkedin",
				"linkedin",
				daysAgo(10),
				{ views: 10_000, saves: 30 },
				"idea-b",
			),
		];
		const blended = (idea: string) => {
			const own = readings.filter(({ idea_id }) => idea_id === idea);
			const actions = own.reduce(
				(sum, { metrics }) => sum + (metrics.shares ?? metrics.saves ?? 0),
				0,
			);
			const views = own.reduce(
				(sum, { metrics }) => sum + (metrics.views ?? 0),
				0,
			);
			return actions / views;
		};
		assert.ok(blended("idea-a") > blended("idea-b"));

		const rankings = rollingChannelRankings(readings, now);
		assert.deepEqual(
			rankings.map(({ platform, basis, posts }) => ({
				platform,
				basis,
				order: posts.map(({ post_id }) => post_id),
			})),
			[
				{
					platform: "linkedin",
					basis: "native",
					order: ["b-linkedin", "a-linkedin"],
				},
				{
					platform: "facebook",
					basis: "native",
					order: ["b-facebook", "a-facebook"],
				},
			],
		);
	});

	test("ranks by the Wilson bound, not the raw rate", () => {
		const [channel] = rollingChannelRankings(
			[
				reading("lucky", "facebook", daysAgo(9), { views: 20, shares: 2 }),
				reading("steady", "facebook", daysAgo(9), {
					views: 10_000,
					shares: 500,
				}),
			],
			now,
		);
		assert.deepEqual(
			channel?.posts.map(({ post_id, rate }) => [post_id, rate]),
			[
				["steady", 0.05],
				["lucky", 0.1],
			],
		);
	});

	test("locks posts younger than seven days and older than thirty out of the window", () => {
		const [channel] = rollingChannelRankings(
			[
				reading("fresh", "facebook", daysAgo(6.9), { views: 100, shares: 9 }),
				reading("mature", "facebook", daysAgo(7), { views: 100, shares: 3 }),
				reading("stale", "facebook", daysAgo(31), { views: 100, shares: 9 }),
				reading("unseen", "facebook", daysAgo(8), { views: 0, shares: 0 }),
			],
			now,
		);
		assert.deepEqual(
			channel?.posts.map(({ post_id }) => post_id),
			["mature"],
		);
	});

	test("computes the median, relative index and sample floors per channel", () => {
		const posts = [1, 2, 3, 4, 5].map((n) =>
			reading(`post-${n}`, "facebook", daysAgo(8 + n), {
				views: 300,
				shares: 3 * n,
			}),
		);
		const [facebook] = rollingChannelRankings(posts, now);
		assert.equal(facebook?.median_rate, 0.03);
		assert.equal(facebook?.impressions, 1500);
		assert.equal(facebook?.sample_sufficient, true);
		assert.deepEqual(
			facebook?.posts.map(({ post_id, rpi_vs_median }) => [
				post_id,
				rpi_vs_median?.toFixed(4),
			]),
			[
				["post-5", "1.6667"],
				["post-4", "1.3333"],
				["post-3", "1.0000"],
				["post-2", "0.6667"],
				["post-1", "0.3333"],
			],
		);
		const linkedin = rollingChannelRankings(
			posts.map((post) => ({
				...post,
				platform: "linkedin",
				metrics: { views: 300, saves: 3 },
			})),
			now,
		)[0];
		assert.equal(linkedin?.sample_sufficient, false);
		const [even] = rollingChannelRankings(posts.slice(0, 4), now);
		assert.equal(even?.median_rate, 0.025);
		assert.equal(even?.sample_sufficient, false);
	});

	test("falls back to engagement per view for the whole channel when native actions are missing", () => {
		const [linkedin] = rollingChannelRankings(
			[
				reading("with-saves", "linkedin", daysAgo(9), {
					views: 100,
					saves: 4,
					reactions: 6,
					comments: 0,
					shares: 0,
				}),
				reading("without-saves", "linkedin", daysAgo(9), {
					views: 100,
					reactions: 8,
					comments: 1,
					shares: 1,
				}),
				reading("unmeasured", "linkedin", daysAgo(9), {
					views: 100,
					reactions: null,
					comments: 1,
					shares: 1,
				}),
			],
			now,
		);
		assert.equal(linkedin?.basis, "engagement");
		assert.deepEqual(
			linkedin?.posts.map(({ post_id, high_intent_actions }) => [
				post_id,
				high_intent_actions,
			]),
			[
				["with-saves", 10],
				["without-saves", 10],
			],
		);
	});

	test("ignores platforms outside the four channels", () => {
		assert.deepEqual(
			rollingChannelRankings(
				[reading("other", "all", daysAgo(9), { views: 100, shares: 1 })],
				now,
			),
			[],
		);
	});
});

describe("paid funnel", () => {
	const healthy: PaidFunnelMetrics = {
		format: "video",
		hours_running: 96,
		impressions: 10_000,
		cold_freq_7d: 1,
		cold_freq_30d: 1,
		warm_freq_7d: 1,
		warm_freq_30d: 1,
		plays_3s: 3000,
		thruplays_15s: 900,
		outbound_clicks: 100,
		landing_page_views: 80,
		submits: 12,
		qualified_calls: 6,
	};
	const flag = (change: Partial<PaidFunnelMetrics>) =>
		diagnosePaidFunnel({ ...healthy, ...change }).primary_flag;

	test("reports every ratio and a healthy winner", () => {
		const result = diagnosePaidFunnel(healthy);
		assert.deepEqual(result, {
			ratios: {
				thumbstop_rate: 0.3,
				conditional_hold_rate: 0.3,
				outbound_ctr: 0.01,
				lpv_rate: 0.8,
				landing_cvr: 0.15,
				qualified_rate: 0.5,
			},
			primary_flag: "healthy_or_winner",
			saturation_flags: [],
			action: "No funnel change is indicated by the measured stages.",
		});
	});

	test("stage 0 holds an immature or small sample before reading anything else", () => {
		assert.equal(flag({ hours_running: 47.9, plays_3s: 0 }), "hold_no_touch");
		assert.equal(flag({ impressions: 149 }), "hold_no_touch");
	});

	test("stage 1 flags cold and warm frequency saturation", () => {
		const saturated = diagnosePaidFunnel({
			...healthy,
			cold_freq_7d: 2.5,
			warm_freq_30d: 8,
			plays_3s: 0,
		});
		assert.equal(saturated.primary_flag, "fix_delivery_frequency");
		assert.deepEqual(saturated.saturation_flags, ["cold_7d", "warm_30d"]);
		assert.equal(flag({ cold_freq_30d: 3.5 }), "fix_delivery_frequency");
		assert.equal(flag({ warm_freq_7d: 4.5 }), "fix_delivery_frequency");
		assert.equal(
			flag({
				cold_freq_7d: 2.4,
				cold_freq_30d: 3.4,
				warm_freq_7d: 4.4,
				warm_freq_30d: null,
			}),
			"healthy_or_winner",
		);
	});

	test("stage 2 fixes the hook below a 20% thumbstop rate", () => {
		assert.equal(flag({ plays_3s: 1999, thruplays_15s: 600 }), "fix_hook");
		assert.equal(
			flag({ plays_3s: 2000, thruplays_15s: 600 }),
			"healthy_or_winner",
		);
	});

	test("stage 3 judges hold among three-second viewers, never against impressions", () => {
		assert.equal(flag({ thruplays_15s: 449 }), "fix_body");
		const held = diagnosePaidFunnel({ ...healthy, thruplays_15s: 600 });
		assert.equal(held.ratios.conditional_hold_rate, 0.2);
		assert.equal(held.primary_flag, "healthy_or_winner");
	});

	test("stage 4 reads outbound clicks only and ignores all-click CTR", () => {
		const inflated = { ...healthy, outbound_clicks: 49, ctr_all: 0.09 };
		assert.equal(diagnosePaidFunnel(inflated).primary_flag, "fix_offer_cta");
		assert.equal(
			flag({
				impressions: 299,
				plays_3s: 90,
				thruplays_15s: 27,
				outbound_clicks: 1,
				landing_page_views: 1,
				submits: 0,
				qualified_calls: 0,
			}),
			"healthy_or_winner",
		);
	});

	test("stage 5 fixes the click-to-page handoff once 30 clicks arrive", () => {
		assert.equal(flag({ landing_page_views: 59, submits: 6 }), "fix_handoff");
		assert.equal(
			flag({
				impressions: 5000,
				plays_3s: 1500,
				thruplays_15s: 450,
				outbound_clicks: 29,
				landing_page_views: 10,
				submits: 1,
				qualified_calls: 1,
			}),
			"healthy_or_winner",
		);
	});

	test("photo ads and videos without playback data skip unmeasured video stages", () => {
		for (const format of ["photo", "single_image", "carousel"]) {
			const result = diagnosePaidFunnel({
				...healthy,
				format,
				plays_3s: 0,
				thruplays_15s: 0,
			});
			assert.equal(result.primary_flag, "healthy_or_winner");
			assert.equal(result.ratios.thumbstop_rate, null);
		}
		assert.equal(
			flag({ plays_3s: null, thruplays_15s: null }),
			"healthy_or_winner",
		);
	});

	test("stage 6 requires enough views and a clear landing-page shortfall", () => {
		assert.equal(
			flag({ outbound_clicks: 85, landing_page_views: 61, submits: 2 }),
			"healthy_or_winner",
		);
		assert.equal(
			flag({ outbound_clicks: 850, landing_page_views: 610, submits: 20 }),
			"fix_landing_page",
		);
		assert.equal(
			flag({
				outbound_clicks: 60,
				landing_page_views: 49,
				submits: 2,
				qualified_calls: 1,
			}),
			"healthy_or_winner",
		);
	});

	test("stage 7 fixes lead quality once 10 submits arrive", () => {
		assert.equal(flag({ qualified_calls: 2 }), "fix_crm_quality");
		assert.equal(flag({ submits: 9, qualified_calls: 0 }), "healthy_or_winner");
	});

	test("an upstream fault wins over every downstream fault", () => {
		const result = diagnosePaidFunnel({
			...healthy,
			plays_3s: 1000,
			thruplays_15s: 100,
			outbound_clicks: 40,
			landing_page_views: 10,
			submits: 0,
		});
		assert.equal(result.primary_flag, "fix_hook");
		assert.equal(result.action, "Change only the first three seconds.");
		assert.equal(result.ratios.landing_cvr, 0);
		assert.equal(result.ratios.qualified_rate, null);
	});
});

describe("learning gates", () => {
	let serial = 0;
	const members = (
		count: number,
		successes: number,
		change: Partial<CohortMember> = {},
	): CohortMember[] =>
		Array.from({ length: count }, () => ({
			locator: `post:example-${serial++}`,
			platform: "linkedin",
			finished_at: daysAgo(8),
			impressions: 600,
			successes,
			...change,
		}));
	const organic: LearningCandidate = {
		platform: "linkedin",
		mode: "organic",
		horizon: "tactical",
		baseline_rate: 0.03,
		members: members(5, 30),
	};
	const failed = (change: Partial<LearningCandidate>) =>
		evaluateLearningCandidate({ ...organic, ...change }, now).failed_gates;

	test("a consistent, mature, large positive lift passes all six gates", () => {
		const result = evaluateLearningCandidate(organic, now);
		assert.equal(result.direction, "positive");
		assert.ok(Math.abs((result.rpi_vs_median ?? 0) - 5 / 3) < 1e-9);
		assert.ok(result.wilson_lb_90 > organic.baseline_rate);
		assert.deepEqual(result.failed_gates, []);
	});

	test("a consistent negative drop passes when the upper bound sits below the median", () => {
		const result = evaluateLearningCandidate(
			{ ...organic, members: members(5, 9) },
			now,
		);
		assert.equal(result.direction, "negative");
		assert.ok(result.wilson_ub_90 < organic.baseline_rate);
		assert.deepEqual(result.failed_gates, []);
	});

	test("gate 1 refuses blended or mixed channels", () => {
		assert.deepEqual(
			failed({ platform: "all", members: members(5, 30, { platform: "all" }) }),
			["single_channel", "sample_floor"],
		);
		assert.deepEqual(
			failed({
				members: [
					...members(4, 30),
					...members(1, 30, { platform: "facebook" }),
				],
			}),
			["single_channel"],
		);
	});

	test("gate 2 locks organic results for 168 hours and paid for 72", () => {
		const young = members(5, 30, { finished_at: daysAgo(167 / 24) });
		assert.deepEqual(failed({ members: young }), ["maturity"]);
		const paid = members(2, 40, { finished_at: daysAgo(80 / 24) });
		assert.deepEqual(failed({ mode: "paid", members: paid }), []);
		assert.deepEqual(failed({ members: [...paid, ...members(3, 30)] }), [
			"maturity",
		]);
		assert.deepEqual(
			failed({
				mode: "paid",
				members: members(2, 40, { finished_at: daysAgo(71 / 24) }),
			}),
			["maturity"],
		);
	});

	test("gate 3 needs five posts and the channel's impression floor, or two paid sprints", () => {
		assert.deepEqual(failed({ members: members(4, 30) }), ["sample_floor"]);
		assert.deepEqual(
			failed({ members: members(5, 24, { impressions: 480 }) }),
			["sample_floor"],
		);
		const facebook = members(5, 15, { platform: "facebook", impressions: 300 });
		assert.deepEqual(
			failed({ platform: "facebook", members: facebook, baseline_rate: 0.02 }),
			[],
		);
		assert.deepEqual(
			failed({ mode: "paid", members: members(1, 80, { impressions: 2000 }) }),
			["sample_floor"],
		);
	});

	test("gate 3 counts each source once and only when it was measured", () => {
		const four = members(4, 30, { impressions: 700 });
		assert.deepEqual(failed({ members: [...four, ...four.slice(0, 1)] }), [
			"sample_floor",
		]);
		const sprint = members(1, 40, { finished_at: daysAgo(4) });
		assert.deepEqual(
			failed({ mode: "paid", members: [...sprint, ...sprint] }),
			["sample_floor"],
		);
		const measured = members(1, 30, { impressions: 3000 });
		const unmeasured = members(4, 0, { impressions: 0 });
		assert.deepEqual(failed({ members: [...measured, ...unmeasured] }), [
			"sample_floor",
		]);
	});

	test("gate 4 needs 60% of the cohort on the same side of the median", () => {
		assert.deepEqual(
			failed({ members: [...members(2, 70), ...members(3, 10)] }),
			["consistency"],
		);
		assert.deepEqual(
			failed({ members: [...members(3, 50), ...members(2, 10)] }),
			[],
		);
	});

	test("gate 5 needs a lift of 1.25 or a drop to 0.70 of the median", () => {
		assert.deepEqual(failed({ members: members(5, 22) }), ["effect_size"]);
		assert.deepEqual(
			failed({ members: members(5, 21, { impressions: 1000 }) }),
			[],
		);
	});

	test("gate 6 needs the Wilson bound to clear the median", () => {
		const sprints = members(2, 8, {
			impressions: 100,
			finished_at: daysAgo(4),
		});
		assert.deepEqual(
			failed({ mode: "paid", members: sprints, baseline_rate: 0.06 }),
			["bound_separation"],
		);
		assert.deepEqual(
			failed({ mode: "paid", members: sprints, baseline_rate: 0.05 }),
			[],
		);
	});

	test("a candidate with no baseline or no members fails closed", () => {
		assert.deepEqual(failed({ baseline_rate: 0 }), [
			"consistency",
			"effect_size",
			"bound_separation",
		]);
		assert.deepEqual(failed({ members: [] }), [
			"maturity",
			"sample_floor",
			"consistency",
			"bound_separation",
		]);
	});
});
