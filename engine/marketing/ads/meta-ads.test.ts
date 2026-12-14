import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import {
	AmountRejected,
	type ApprovedVersion,
	adBody,
	adSetBody,
	campaignBody,
	centsFromAmount,
	createObject,
	creativeBody,
	findByName,
	insightsUrl,
	type MetaAdsAccess,
	type MetaReadback,
	matchesApproval,
	matchesCreative,
	metaDailyBudget,
	metaOutcome,
	readBack,
	readEffectiveStatus,
	readInsights,
	readInstagramAccount,
	setStatus,
	uploadImage,
} from "./meta-ads.ts";

const graph = "https://graph.facebook.com/v25.0";
const token = "example-ads-token-not-real";
const adAccount = "act_100000000000001";
const adId = "00000000-0000-4000-8000-000000000301";
const campaignId = "120000000000000001";
const adSetId = "120000000000000002";
const creativeId = "120000000000000003";
const metaAdId = "120000000000000004";
const pageId = "900000000000010";
const instagramId = "17840000000000002";
const imageHash = "0123456789abcdef0123456789abcdef";
const trackedLink = "https://engine.example.test/go/ad7k2q9";

const version: ApprovedVersion = {
	audience: {
		places: [
			{ kind: "city", key: "2400001", name: "Harbor City", radius_miles: 25 },
		],
		age_min: 30,
		age_max: 65,
		interests: [{ id: "6003000000001", name: "Dentistry" }],
	},
	placements: ["facebook", "instagram"],
	starts_at: "2027-01-11T14:00:00Z",
	ends_at: "2027-01-25T14:00:00Z",
	daily_cap_cents: 5000,
	lifetime_cap_cents: 50000,
};
const housingVersion: ApprovedVersion = {
	...version,
	special_ad_category: "housing",
	audience: { ...version.audience, age_min: 18, interests: [] },
};
const readbackOk: MetaReadback = {
	spend_cap: "50000",
	objective: "OUTCOME_TRAFFIC",
	special_ad_categories: [],
	daily_budget: "2857",
	start_time: "2027-01-11T08:00:00-06:00",
	end_time: "2027-01-25T08:00:00-06:00",
	age_min: 30,
	age_max: 65,
	publisher_platforms: ["instagram", "facebook"],
	advantage_audience: 0,
	places: ["city:2400001:25 mile"],
	interests: ["6003000000001"],
	creative: {
		id: creativeId,
		page_id: pageId,
		message: "Two new dental suites near Harbor City.",
		link: trackedLink,
		image_hash: imageHash,
		headline: "Dental suites near Harbor City",
		call_to_action: "LEARN_MORE",
		call_to_action_link: trackedLink,
	},
	statuses: ["PAUSED", "PAUSED", "PAUSED"],
};

type Sent = { url: string; init: RequestInit };

function fakeGraph(responses: (Response | Error)[]) {
	const sent: Sent[] = [];
	const fetcher: typeof fetch = async (input, init = {}) => {
		sent.push({ url: String(input), init });
		const next = responses.shift();
		assert.ok(next, "Unexpected Graph request");
		if (next instanceof Error) throw next;
		return next;
	};
	const access: MetaAdsAccess = { fetcher, ad_account_id: adAccount, token };
	return { access, sent };
}

function assertTokenOnlyInHeader(sent: Sent[]) {
	assert.ok(sent.length > 0);
	for (const { url, init } of sent) {
		assert.equal(
			new Headers(init.headers).get("authorization"),
			`Bearer ${token}`,
		);
		assert.ok(!url.includes(token));
		assert.ok(!String(init.body ?? "").includes(token));
		for (const [name, value] of new Headers(init.headers)) {
			if (name !== "authorization") assert.ok(!value.includes(token));
		}
		assert.equal(init.redirect, "manual");
	}
}

function watchConsole(t: TestContext) {
	return (["log", "info", "warn", "error", "debug"] as const).map((method) =>
		t.mock.method(console, method, () => {}),
	);
}

function jsonBody(sent: Sent | undefined) {
	assert.ok(sent);
	assert.equal(sent.init.method, "POST");
	assert.equal(
		new Headers(sent.init.headers).get("content-type"),
		"application/json",
	);
	return JSON.parse(String(sent.init.body));
}

test("metaDailyBudget is four sevenths of the cap, so Meta's 75% overspend day stays within the cap", () => {
	assert.equal(metaDailyBudget({ daily_cap_cents: 5000 }), 2857);
	assert.equal(metaDailyBudget({ daily_cap_cents: 1000 }), 571);
	assert.equal(
		metaDailyBudget({ daily_cap_cents: Number.MAX_SAFE_INTEGER }),
		5_146_971_002_709_137,
	);
	for (let cap = 1000; cap <= 200000; cap++) {
		const budget = metaDailyBudget({ daily_cap_cents: cap });
		assert.ok(Number.isSafeInteger(budget));
		assert.ok(budget * 7 <= cap * 4, `1.75 x ${budget} exceeds ${cap}`);
		assert.ok(
			cap * 4 - budget * 7 < 7,
			`${budget} is not the floor for ${cap}`,
		);
	}
});

test("centsFromAmount reads Meta's decimal spend as whole cents and refuses every other form", () => {
	assert.equal(centsFromAmount({ amount: "12.34" }), 1234);
	assert.equal(centsFromAmount({ amount: "0.5" }), 50);
	assert.equal(centsFromAmount({ amount: "7" }), 700);
	assert.equal(centsFromAmount({ amount: "0" }), 0);
	assert.equal(centsFromAmount({ amount: "0.07" }), 7);
	assert.equal(
		centsFromAmount({ amount: "9999999999999.99" }),
		999999999999999,
	);
	for (const amount of [
		"1.234",
		"1e3",
		"-3.00",
		"",
		"012",
		"01.50",
		"1.",
		".5",
		" 1",
		"1,000",
		"10000000000000",
		"Infinity",
		"NaN",
	]) {
		assert.throws(
			() => centsFromAmount({ amount }),
			(error: unknown) =>
				error instanceof AmountRejected && error.name === "AmountRejected",
			amount,
		);
	}
});

test("campaignBody sends the drawn paused campaign with the lifetime cap as spend_cap, toggling the Housing special ad category", () => {
	const none = JSON.stringify(
		campaignBody({ ad_id: adId, lifetime_cap_cents: 50000 }),
	);
	assert.equal(
		none,
		'{"name":"dcre-00000000-0000-4000-8000-000000000301-campaign","objective":"OUTCOME_TRAFFIC","status":"PAUSED","buying_type":"AUCTION","special_ad_categories":[],"spend_cap":50000,"is_adset_budget_sharing_enabled":false}',
	);
	assert.equal(
		JSON.stringify(
			campaignBody({
				ad_id: adId,
				lifetime_cap_cents: 50000,
				special_ad_category: "none",
			}),
		),
		none,
	);
	assert.equal(
		JSON.stringify(
			campaignBody({
				ad_id: adId,
				lifetime_cap_cents: 50000,
				special_ad_category: "housing",
			}),
		),
		'{"name":"dcre-00000000-0000-4000-8000-000000000301-campaign","objective":"OUTCOME_TRAFFIC","status":"PAUSED","buying_type":"AUCTION","special_ad_categories":["HOUSING"],"special_ad_category_country":["US"],"spend_cap":50000,"is_adset_budget_sharing_enabled":false}',
	);
});

test("adSetBody sends the drawn paused ad set with the four-sevenths budget and a locked audience", () => {
	assert.equal(
		JSON.stringify(
			adSetBody({ ad_id: adId, campaign_id: campaignId, version }),
		),
		'{"name":"dcre-00000000-0000-4000-8000-000000000301-ad-set","campaign_id":"120000000000000001","status":"PAUSED","daily_budget":2857,"billing_event":"IMPRESSIONS","optimization_goal":"LINK_CLICKS","bid_strategy":"LOWEST_COST_WITHOUT_CAP","destination_type":"WEBSITE","start_time":"2027-01-11T14:00:00Z","end_time":"2027-01-25T14:00:00Z","targeting":{"geo_locations":{"cities":[{"key":"2400001","radius":25,"distance_unit":"mile"}]},"age_min":30,"age_max":65,"flexible_spec":[{"interests":[{"id":"6003000000001","name":"Dentistry"}]}],"publisher_platforms":["facebook","instagram"],"facebook_positions":["feed"],"instagram_positions":["stream"],"targeting_automation":{"advantage_audience":0}}}',
	);

	const regional = adSetBody({
		ad_id: adId,
		campaign_id: campaignId,
		version: {
			...version,
			audience: {
				places: [
					{ kind: "zip", key: "US:00001", name: "00001" },
					{ kind: "region", key: "3001", name: "Example State" },
					{ kind: "zip", key: "US:00002", name: "00002" },
				],
				age_min: 18,
				age_max: 65,
				interests: [],
			},
			placements: ["instagram"],
		},
	});
	assert.deepEqual(regional.targeting, {
		geo_locations: {
			regions: [{ key: "3001" }],
			zips: [{ key: "US:00001" }, { key: "US:00002" }],
		},
		age_min: 18,
		age_max: 65,
		publisher_platforms: ["instagram"],
		instagram_positions: ["stream"],
		targeting_automation: { advantage_audience: 0 },
	});

	const facebookOnly = adSetBody({
		ad_id: adId,
		campaign_id: campaignId,
		version: { ...version, placements: ["facebook"] },
	});
	assert.deepEqual(facebookOnly.targeting.publisher_platforms, ["facebook"]);
	assert.deepEqual(facebookOnly.targeting.facebook_positions, ["feed"]);
	assert.ok(!("instagram_positions" in facebookOnly.targeting));
	assert.ok(Number.isSafeInteger(facebookOnly.daily_budget));
});

test("creativeBody and adBody send the drawn creative and paused ad", () => {
	const creative = {
		ad_id: adId,
		page_id: pageId,
		instagram_user_id: instagramId,
		message: "Two new dental suites near Harbor City.",
		headline: "Dental suites near Harbor City",
		call_to_action: "LEARN_MORE",
		link: trackedLink,
		image_hash: imageHash,
	} as const;
	assert.equal(
		JSON.stringify(creativeBody(creative)),
		'{"name":"dcre-00000000-0000-4000-8000-000000000301-creative","object_story_spec":{"page_id":"900000000000010","instagram_user_id":"17840000000000002","link_data":{"link":"https://engine.example.test/go/ad7k2q9","message":"Two new dental suites near Harbor City.","name":"Dental suites near Harbor City","image_hash":"0123456789abcdef0123456789abcdef","call_to_action":{"type":"LEARN_MORE","value":{"link":"https://engine.example.test/go/ad7k2q9"}}}}}',
	);
	assert.deepEqual(
		creativeBody({ ...creative, instagram_user_id: null, image_hash: null }),
		{
			name: "dcre-00000000-0000-4000-8000-000000000301-creative",
			object_story_spec: {
				page_id: pageId,
				link_data: {
					link: trackedLink,
					message: "Two new dental suites near Harbor City.",
					name: "Dental suites near Harbor City",
					call_to_action: { type: "LEARN_MORE", value: { link: trackedLink } },
				},
			},
		},
	);
	assert.equal(
		JSON.stringify(
			adBody({ ad_id: adId, ad_set_id: adSetId, creative_id: creativeId }),
		),
		'{"name":"dcre-00000000-0000-4000-8000-000000000301-ad","adset_id":"120000000000000002","creative":{"creative_id":"120000000000000003"},"status":"PAUSED"}',
	);
});

test("matchesApproval accepts the drawn readback and names every mismatch in the drawn order", () => {
	assert.deepEqual(
		matchesApproval({ approved: version, read: readbackOk }),
		[],
	);
	assert.deepEqual(
		matchesApproval({
			approved: { ...version, special_ad_category: "none" },
			read: readbackOk,
		}),
		[],
	);
	assert.deepEqual(
		matchesApproval({
			approved: version,
			read: {
				...readbackOk,
				start_time: "2027-01-11T08:00:00-0600",
				end_time: "2027-01-25T14:00:00+0000",
			},
		}),
		[],
	);
	assert.deepEqual(
		matchesApproval({
			approved: version,
			read: { ...readbackOk, daily_budget: "5000" },
		}),
		["daily_budget"],
	);
	assert.deepEqual(
		matchesApproval({
			approved: version,
			read: {
				...readbackOk,
				advantage_audience: 1,
				statuses: ["PAUSED", "ACTIVE", "PAUSED"],
			},
		}),
		["advantage_audience", "status"],
	);

	const housingRead = {
		...readbackOk,
		special_ad_categories: ["HOUSING"],
		age_min: 18,
		interests: [],
	};
	assert.deepEqual(
		matchesApproval({ approved: housingVersion, read: housingRead }),
		[],
	);
	assert.deepEqual(
		matchesApproval({
			approved: housingVersion,
			read: { ...housingRead, special_ad_categories: [] },
		}),
		["special_ad_categories"],
	);
	assert.deepEqual(
		matchesApproval({
			approved: version,
			read: { ...readbackOk, special_ad_categories: ["HOUSING"] },
		}),
		["special_ad_categories"],
	);

	assert.deepEqual(
		matchesApproval({
			approved: version,
			read: {
				spend_cap: "50001",
				objective: "OUTCOME_LEADS",
				special_ad_categories: ["EMPLOYMENT"],
				daily_budget: null,
				start_time: "2027-01-11T15:00:00Z",
				end_time: null,
				age_min: 18,
				age_max: 64,
				publisher_platforms: ["facebook", "audience_network"],
				advantage_audience: null,
				places: ["city:2400001:40 mile", "countries:unknown"],
				interests: ["6003000000001,6003000000002"],
				creative: null,
				statuses: ["ACTIVE", "PAUSED", "PAUSED"],
			},
		}),
		[
			"spend_cap",
			"objective",
			"special_ad_categories",
			"daily_budget",
			"start_time",
			"end_time",
			"age_min",
			"age_max",
			"publisher_platforms",
			"advantage_audience",
			"places",
			"interests",
			"status",
		],
	);
});

test("matchesApproval keeps interest group boundaries, so either-of and all-of never match", () => {
	const both = {
		...version,
		audience: {
			...version.audience,
			interests: [
				{ id: "6003000000001", name: "Dentistry" },
				{ id: "6003000000002", name: "Orthodontics" },
			],
		},
	};
	const read = (interests: string[]) => ({ ...readbackOk, interests });
	assert.deepEqual(
		matchesApproval({
			approved: both,
			read: read(["6003000000001,6003000000002"]),
		}),
		[],
	);
	assert.deepEqual(
		matchesApproval({
			approved: both,
			read: read(["6003000000001", "6003000000002"]),
		}),
		["interests"],
	);
});

test("matchesCreative accepts only the recorded creative with the approved Page, message, link and image", () => {
	const expected = readbackOk.creative;
	assert.ok(expected);
	assert.equal(matchesCreative({ expected, read: expected }), true);
	assert.equal(matchesCreative({ expected, read: null }), false);
	for (const changed of [
		{ id: "120000000000000009" },
		{ page_id: "900000000000099" },
		{ message: "Example other message." },
		{ message: null },
		{ link: "https://example.test/elsewhere" },
		{ image_hash: null },
		{ headline: "Example other headline" },
		{ call_to_action: "SIGN_UP" },
		{ call_to_action_link: "https://example.test/elsewhere" },
	])
		assert.equal(
			matchesCreative({ expected, read: { ...expected, ...changed } }),
			false,
			JSON.stringify(changed),
		);
});

test("metaOutcome classifies every Graph answer as drawn", () => {
	const cases: [number | null, number | null, string][] = [
		[200, null, "ok"],
		[204, null, "ok"],
		[null, null, "retry"],
		[500, null, "retry"],
		[503, 2, "retry"],
		[401, 190, "refused:needs_ads_token"],
		[400, 190, "refused:needs_ads_token"],
		[400, 100, "refused:meta_refused_400"],
		[403, null, "refused:meta_refused_403"],
		[429, null, "refused:meta_refused_429"],
	];
	for (const code of [1, 2, 4, 17, 32, 341, 613, 80004]) {
		cases.push([400, code, "retry"]);
	}
	for (const [status, error_code, expected] of cases) {
		assert.equal(
			metaOutcome({ status, error_code }),
			expected,
			`${status} ${error_code}`,
		);
	}
});

test("insightsUrl builds the drawn daily insights request", () => {
	assert.equal(
		insightsUrl({
			campaign_id: campaignId,
			since: "2027-01-11",
			until: "2027-01-20",
		}),
		"https://graph.facebook.com/v25.0/120000000000000001/insights?fields=spend%2Cimpressions%2Cinline_link_clicks%2Cdate_start&time_increment=1&time_range=%7B%22since%22%3A%222027-01-11%22%2C%22until%22%3A%222027-01-20%22%7D&limit=100",
	);
});

test("findByName searches each edge for the exact name and returns the one object, none or several", async () => {
	const name = `dcre-${adId}-campaign`;
	const { access, sent } = fakeGraph([
		Response.json({ data: [{ id: campaignId, name }] }),
		Response.json({ data: [] }),
		Response.json({
			data: [
				{ id: adSetId, name: `dcre-${adId}-ad-set` },
				{ id: "120000000000000009", name: `dcre-${adId}-ad-set` },
			],
		}),
		Response.json({ data: [{ id: metaAdId, name: `dcre-${adId}-ad-copy` }] }),
	]);
	assert.deepEqual(await findByName(access, { edge: "campaigns", name }), {
		outcome: "ok",
		value: { kind: "one", id: campaignId },
	});
	assert.deepEqual(await findByName(access, { edge: "campaigns", name }), {
		outcome: "ok",
		value: { kind: "none" },
	});
	assert.deepEqual(
		await findByName(access, { edge: "adsets", name: `dcre-${adId}-ad-set` }),
		{ outcome: "ok", value: { kind: "several" } },
	);
	assert.deepEqual(
		await findByName(access, { edge: "ads", name: `dcre-${adId}-ad` }),
		{ outcome: "ok", value: { kind: "none" } },
	);

	const first = new URL(sent[0]?.url ?? "");
	assert.equal(
		first.origin + first.pathname,
		`${graph}/${adAccount}/campaigns`,
	);
	assert.deepEqual(
		[...first.searchParams],
		[
			["fields", "id,name"],
			[
				"filtering",
				JSON.stringify([{ field: "name", operator: "EQUAL", value: name }]),
			],
			["limit", "200"],
		],
	);
	assert.equal(
		new URL(sent[2]?.url ?? "").pathname,
		`/v25.0/${adAccount}/adsets`,
	);
	assert.equal(new URL(sent[3]?.url ?? "").pathname, `/v25.0/${adAccount}/ads`);
	for (const { init } of sent) {
		assert.equal(init.method, "GET");
		assert.equal(init.body, undefined);
	}
	assertTokenOnlyInHeader(sent);
});

test("findByName reads every page before it calls a name absent, and an unread page is never absence", async () => {
	const name = `dcre-${adId}-creative`;
	const other = (n: number) => ({
		id: `12000000000000010${n}`,
		name: `Example creative ${n}`,
	});
	const next = (after: string) => ({
		next: `${graph}/${adAccount}/adcreatives?after=${after}`,
		cursors: { after },
	});
	const paged = fakeGraph([
		Response.json({ data: [other(1), other(2)], paging: next("page-2") }),
		Response.json({ data: [{ id: creativeId, name }] }),
	]);
	assert.deepEqual(
		await findByName(paged.access, { edge: "adcreatives", name }),
		{ outcome: "ok", value: { kind: "one", id: creativeId } },
	);
	assert.equal(
		new URL(paged.sent[1]?.url ?? "").searchParams.get("after"),
		"page-2",
	);

	const broken = fakeGraph([
		Response.json({ data: [other(1)], paging: next("page-2") }),
		new TypeError("Example network failure"),
	]);
	assert.deepEqual(
		await findByName(broken.access, { edge: "adcreatives", name }),
		{ outcome: "retry" },
	);
	const uncursored = fakeGraph([
		Response.json({ data: [other(1)], paging: { next: `${graph}/next` } }),
	]);
	assert.deepEqual(
		await findByName(uncursored.access, { edge: "adcreatives", name }),
		{ outcome: "retry" },
	);
	const endless = fakeGraph(
		Array.from({ length: 5 }, (_, n) =>
			Response.json({ data: [other(n)], paging: next(`page-${n + 2}`) }),
		),
	);
	assert.deepEqual(
		await findByName(endless.access, { edge: "adcreatives", name }),
		{ outcome: "retry" },
	);
	assert.equal(endless.sent.length, 5);
	const later = fakeGraph([
		Response.json({ data: [{ id: creativeId, name }], paging: next("p2") }),
		Response.json({ data: [{ id: "120000000000000009", name }] }),
	]);
	assert.deepEqual(
		await findByName(later.access, { edge: "adcreatives", name }),
		{ outcome: "ok", value: { kind: "several" } },
	);
	assertTokenOnlyInHeader([...paged.sent, ...endless.sent]);
});

test("each create posts the drawn body to its edge and returns Meta's ID or the image hash", async () => {
	const campaign = campaignBody({
		ad_id: adId,
		lifetime_cap_cents: 50000,
		special_ad_category: "housing",
	});
	const adSet = adSetBody({ ad_id: adId, campaign_id: campaignId, version });
	const creative = creativeBody({
		ad_id: adId,
		page_id: pageId,
		instagram_user_id: instagramId,
		message: "Two new dental suites near Harbor City.",
		headline: "Dental suites near Harbor City",
		call_to_action: "LEARN_MORE",
		link: trackedLink,
		image_hash: imageHash,
	});
	const ad = adBody({
		ad_id: adId,
		ad_set_id: adSetId,
		creative_id: creativeId,
	});
	const { access, sent } = fakeGraph([
		Response.json({ id: campaignId }),
		Response.json({ id: adSetId }),
		Response.json({
			images: {
				bytes: { hash: imageHash, url: "https://media.example.test/a.jpg" },
			},
		}),
		Response.json({ id: creativeId }),
		Response.json({ id: metaAdId }),
	]);
	assert.deepEqual(
		await createObject(access, { edge: "campaigns", body: campaign }),
		{ outcome: "ok", value: campaignId },
	);
	assert.deepEqual(
		await createObject(access, { edge: "adsets", body: adSet }),
		{ outcome: "ok", value: adSetId },
	);
	assert.deepEqual(await uploadImage(access, { bytes_base64: "aW1hZ2U=" }), {
		outcome: "ok",
		value: imageHash,
	});
	assert.deepEqual(
		await createObject(access, { edge: "adcreatives", body: creative }),
		{ outcome: "ok", value: creativeId },
	);
	assert.deepEqual(await createObject(access, { edge: "ads", body: ad }), {
		outcome: "ok",
		value: metaAdId,
	});

	assert.deepEqual(
		sent.map(({ url }) => url),
		["campaigns", "adsets", "adimages", "adcreatives", "ads"].map(
			(edge) => `${graph}/${adAccount}/${edge}`,
		),
	);
	assert.deepEqual(
		sent.map((request) => jsonBody(request)),
		[campaign, adSet, { bytes: "aW1hZ2U=" }, creative, ad],
	);
	assertTokenOnlyInHeader(sent);
});

test("readBack reads the drawn fields of the campaign, ad set and ad into the readback matchesApproval checks", async () => {
	const { access, sent } = fakeGraph([
		Response.json({
			id: campaignId,
			name: `dcre-${adId}-campaign`,
			objective: "OUTCOME_TRAFFIC",
			status: "PAUSED",
			spend_cap: "50000",
			special_ad_categories: [],
		}),
		Response.json({
			id: adSetId,
			name: `dcre-${adId}-ad-set`,
			status: "PAUSED",
			daily_budget: "2857",
			start_time: "2027-01-11T08:00:00-0600",
			end_time: "2027-01-25T08:00:00-0600",
			targeting: {
				age_min: 30,
				age_max: 65,
				geo_locations: {
					cities: [{ key: "2400001", radius: 25, distance_unit: "mile" }],
					location_types: ["home", "recent"],
				},
				flexible_spec: [
					{ interests: [{ id: "6003000000001", name: "Dentistry" }] },
				],
				publisher_platforms: ["instagram", "facebook"],
				targeting_automation: { advantage_audience: 0 },
			},
		}),
		Response.json({
			id: metaAdId,
			name: `dcre-${adId}-ad`,
			status: "PAUSED",
			creative: {
				id: creativeId,
				object_story_spec: {
					page_id: pageId,
					link_data: {
						link: trackedLink,
						message: "Two new dental suites near Harbor City.",
						image_hash: imageHash,
						name: "Dental suites near Harbor City",
						call_to_action: {
							type: "LEARN_MORE",
							value: { link: trackedLink },
						},
					},
				},
			},
		}),
	]);
	const read = await readBack(access, {
		campaign_id: campaignId,
		ad_set_id: adSetId,
		ad_id: metaAdId,
	});
	assert.equal(read.outcome, "ok");
	assert.ok(read.outcome === "ok");
	assert.deepEqual(read.value, {
		...readbackOk,
		start_time: "2027-01-11T08:00:00-0600",
		end_time: "2027-01-25T08:00:00-0600",
	});
	assert.deepEqual(
		matchesApproval({ approved: version, read: read.value }),
		[],
	);
	assert.deepEqual(
		sent.map(({ url }) => url),
		[
			`${graph}/${campaignId}?fields=name%2Cobjective%2Cstatus%2Cspend_cap%2Cspecial_ad_categories`,
			`${graph}/${adSetId}?fields=name%2Cstatus%2Cdaily_budget%2Cstart_time%2Cend_time%2Ctargeting`,
			`${graph}/${metaAdId}?fields=name%2Cstatus%2Ccreative%7Bid%2Cobject_story_spec%7D`,
		],
	);
	assertTokenOnlyInHeader(sent);

	const widened = fakeGraph([
		Response.json({ objective: "OUTCOME_TRAFFIC", status: "PAUSED" }),
		Response.json({
			status: "ACTIVE",
			start_time: "2027-01-11T14:00:00+0000",
			targeting: { age_min: 30, age_max: 65 },
		}),
		Response.json({ status: "PAUSED" }),
	]);
	const loose = await readBack(widened.access, {
		campaign_id: campaignId,
		ad_set_id: adSetId,
		ad_id: metaAdId,
	});
	assert.ok(loose.outcome === "ok");
	assert.deepEqual(matchesApproval({ approved: version, read: loose.value }), [
		"spend_cap",
		"daily_budget",
		"end_time",
		"publisher_platforms",
		"advantage_audience",
		"places",
		"interests",
		"status",
	]);
	assert.equal(loose.value.creative, null);

	const refused = fakeGraph([
		Response.json({
			objective: "OUTCOME_TRAFFIC",
			status: "PAUSED",
			spend_cap: "50000",
		}),
		Response.json({ error: { code: 100 } }, { status: 400 }),
	]);
	assert.deepEqual(
		await readBack(refused.access, {
			campaign_id: campaignId,
			ad_set_id: adSetId,
			ad_id: metaAdId,
		}),
		{ outcome: "refused:meta_refused_400" },
	);
	assert.equal(refused.sent.length, 2);
});

test("setStatus posts PAUSED, ACTIVE or ARCHIVED to the object", async () => {
	const { access, sent } = fakeGraph([
		Response.json({ success: true }),
		Response.json({ success: true }),
		Response.json({ success: true }),
		Response.json({ success: false }),
	]);
	assert.deepEqual(
		await setStatus(access, { object_id: metaAdId, status: "ACTIVE" }),
		{ outcome: "ok", value: null },
	);
	assert.deepEqual(
		await setStatus(access, { object_id: campaignId, status: "PAUSED" }),
		{ outcome: "ok", value: null },
	);
	assert.deepEqual(
		await setStatus(access, { object_id: campaignId, status: "ARCHIVED" }),
		{ outcome: "ok", value: null },
	);
	assert.deepEqual(
		await setStatus(access, { object_id: campaignId, status: "ACTIVE" }),
		{ outcome: "retry" },
	);
	assert.deepEqual(
		sent.map(({ url }) => url),
		[metaAdId, campaignId, campaignId, campaignId].map(
			(id) => `${graph}/${id}`,
		),
	);
	assert.deepEqual(
		sent.map((request) => jsonBody(request)),
		[
			{ status: "ACTIVE" },
			{ status: "PAUSED" },
			{ status: "ARCHIVED" },
			{ status: "ACTIVE" },
		],
	);
	assertTokenOnlyInHeader(sent);
});

test("readInstagramAccount returns the Page's Instagram business account or null", async () => {
	const { access, sent } = fakeGraph([
		Response.json({
			id: pageId,
			instagram_business_account: { id: instagramId },
		}),
		Response.json({ id: pageId }),
	]);
	assert.deepEqual(await readInstagramAccount(access, { page_id: pageId }), {
		outcome: "ok",
		value: instagramId,
	});
	assert.deepEqual(await readInstagramAccount(access, { page_id: pageId }), {
		outcome: "ok",
		value: null,
	});
	assert.equal(
		sent[0]?.url,
		`${graph}/${pageId}?fields=instagram_business_account`,
	);
	assertTokenOnlyInHeader(sent);
});

test("readInsights parses daily rows in whole cents and refuses a malformed amount or count; effective_status is read", async () => {
	const range = {
		campaign_id: campaignId,
		since: "2027-01-11",
		until: "2027-01-20",
	};
	const { access, sent } = fakeGraph([
		Response.json({
			data: [
				{
					spend: "12.34",
					impressions: "1500",
					inline_link_clicks: "21",
					date_start: "2027-01-11",
					date_stop: "2027-01-11",
				},
				{
					spend: "0",
					impressions: "0",
					date_start: "2027-01-12",
					date_stop: "2027-01-12",
				},
			],
		}),
		Response.json({
			data: [
				{
					spend: "1.234",
					impressions: "10",
					inline_link_clicks: "1",
					date_start: "2027-01-11",
				},
			],
		}),
		Response.json({
			data: [
				{
					spend: "1.23",
					impressions: "1e3",
					inline_link_clicks: "1",
					date_start: "2027-01-11",
				},
			],
		}),
		Response.json({
			data: [
				{
					spend: "1.23",
					impressions: "10",
					inline_link_clicks: "-1",
					date_start: "2027-01-11",
				},
			],
		}),
		Response.json({ id: metaAdId, effective_status: "DISAPPROVED" }),
	]);
	assert.deepEqual(await readInsights(access, range), {
		outcome: "ok",
		value: [
			{
				day: "2027-01-11",
				spend_cents: 1234,
				impressions: 1500,
				link_clicks: 21,
			},
			{ day: "2027-01-12", spend_cents: 0, impressions: 0, link_clicks: 0 },
		],
	});
	assert.deepEqual(await readInsights(access, range), { outcome: "rejected" });
	assert.deepEqual(await readInsights(access, range), { outcome: "rejected" });
	assert.deepEqual(await readInsights(access, range), { outcome: "rejected" });
	assert.deepEqual(await readEffectiveStatus(access, { ad_id: metaAdId }), {
		outcome: "ok",
		value: "DISAPPROVED",
	});
	assert.equal(sent[0]?.url, insightsUrl(range));
	assert.equal(sent[4]?.url, `${graph}/${metaAdId}?fields=effective_status`);
	assertTokenOnlyInHeader(sent);
});

test("failed calls carry only the outcome class, never the response body, and log nothing", async (t) => {
	const logs = watchConsole(t);
	const secretish = `Invalid token ${token} for ${adAccount}`;
	const { access, sent } = fakeGraph([
		new TypeError("network down"),
		Response.json({ error: { code: 17, message: secretish } }, { status: 400 }),
		Response.json(
			{ error: { code: 190, message: secretish } },
			{ status: 401 },
		),
		Response.json(
			{ error: { code: 100, message: secretish } },
			{ status: 400 },
		),
		new Response(secretish, { status: 502 }),
		Response.json({ unexpected: secretish }),
		new Response("not json", { status: 200 }),
		Response.json({ images: {} }),
	]);
	const body = { status: "PAUSED" };
	const results = [
		await createObject(access, { edge: "campaigns", body }),
		await createObject(access, { edge: "campaigns", body }),
		await createObject(access, { edge: "campaigns", body }),
		await createObject(access, { edge: "campaigns", body }),
		await createObject(access, { edge: "campaigns", body }),
		await createObject(access, { edge: "campaigns", body }),
		await findByName(access, { edge: "campaigns", name: "x" }),
		await uploadImage(access, { bytes_base64: "aW1hZ2U=" }),
	];
	assert.deepEqual(results, [
		{ outcome: "retry" },
		{ outcome: "retry" },
		{ outcome: "refused:needs_ads_token" },
		{ outcome: "refused:meta_refused_400" },
		{ outcome: "retry" },
		{ outcome: "retry" },
		{ outcome: "retry" },
		{ outcome: "retry" },
	]);
	assert.ok(!JSON.stringify(results).includes("Invalid"));
	assertTokenOnlyInHeader(sent);
	for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test("every call aborts after 20 seconds, treats a timeout as retry, and logs nothing", async (t) => {
	const timeouts: { ms: number; signal: AbortSignal }[] = [];
	t.mock.method(AbortSignal, "timeout", (ms: number) => {
		const signal = AbortSignal.abort(
			new DOMException("timed out", "TimeoutError"),
		);
		timeouts.push({ ms, signal });
		return signal;
	});
	const logs = watchConsole(t);
	const signals: (AbortSignal | null | undefined)[] = [];
	const fetcher: typeof fetch = async (_input, init) => {
		signals.push(init?.signal);
		init?.signal?.throwIfAborted();
		throw new Error("signal was not aborted");
	};
	const access: MetaAdsAccess = { fetcher, ad_account_id: adAccount, token };
	const results = [
		await findByName(access, { edge: "campaigns", name: "x" }),
		await createObject(access, { edge: "campaigns", body: {} }),
		await uploadImage(access, { bytes_base64: "aW1hZ2U=" }),
		await readBack(access, {
			campaign_id: campaignId,
			ad_set_id: adSetId,
			ad_id: metaAdId,
		}),
		await setStatus(access, { object_id: campaignId, status: "PAUSED" }),
		await readInstagramAccount(access, { page_id: pageId }),
		await readInsights(access, {
			campaign_id: campaignId,
			since: "2027-01-11",
			until: "2027-01-20",
		}),
		await readEffectiveStatus(access, { ad_id: metaAdId }),
	];
	assert.ok(results.every((result) => result.outcome === "retry"));
	assert.equal(timeouts.length, 8);
	assert.ok(timeouts.every(({ ms }) => ms === 20_000));
	assert.deepEqual(
		signals,
		timeouts.map(({ signal }) => signal),
	);
	for (const log of logs) assert.equal(log.mock.callCount(), 0);
});
