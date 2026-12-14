import assert from "node:assert/strict";
import { test } from "node:test";
import type pg from "pg";
import replay from "../../../docs/marketing-paid-ads/replay-fixture.json" with {
	type: "json",
};
import state from "../../../docs/marketing-paid-ads/replay-starting-state.json" with {
	type: "json",
};
import { copyTest } from "../../test-copy.ts";
import { launchStep, runAdLauncher } from "./launcher.ts";
import {
	type ApprovedVersion,
	adBody,
	adSetBody,
	campaignBody,
	creativeBody,
} from "./meta-ads.ts";

test("launchStep returns the drawn action for every launch row of the replay", () => {
	const expected = new Map([
		["claim", "claim"],
		["first_step", "create:campaign"],
		["image_next", "upload:image"],
		["text_skips_image", "create:creative"],
		["verify", "verify"],
		["activate", "activate"],
		["live", "live"],
		["stop_requested", "stop"],
		["stuck", "fail:launch_unconfirmed"],
		["flight_passed", "fail:flight_passed"],
		["skip_live", "skip"],
	]);
	const rows = replay.events.filter(({ stage }) => stage === "launch");
	assert.deepEqual(
		rows.map(({ step }) => step),
		[...expected.keys()],
	);
	for (const { step, inputs } of rows)
		assert.equal(
			launchStep(inputs as Parameters<typeof launchStep>[0]),
			expected.get(step),
			step,
		);
});

const id = (n: number) =>
	`33000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const photoPost = id(4);
const textPost = id(6);
const imageDocument = id(5);
const at = new Date("2027-01-08T15:05:00Z");
const graph = "https://graph.facebook.com/v25.0";
const token = "example-ads-token";
const adAccount = "act_1001";
const imageBytes = new Uint8Array([1, 2, 3, 250]);

type Sent = { method: string; url: string; body: unknown };
type MetaObject = {
	edge: string;
	body: Record<string, unknown>;
	status: string;
};

// A fake Graph v25.0: it keeps every object it creates and refuses a call
// made while any transaction on the test database is open.
function fakeGraph(
	db: pg.Client,
	{
		answer,
		read,
		checkTransactions = true,
	}: {
		answer?: (sent: Sent) => Response | Promise<Response> | "drop" | undefined;
		read?: (object: MetaObject, value: Record<string, unknown>) => void;
		checkTransactions?: boolean;
	} = {},
) {
	const objects = new Map<string, MetaObject>();
	const sent: Sent[] = [];
	let next = 120000000000000001n;
	const make = (edge: string, body: Record<string, unknown>) => {
		const objectId = String(next++);
		objects.set(objectId, {
			edge,
			body,
			status: String(body.status ?? "PAUSED"),
		});
		return objectId;
	};
	const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
		if (checkTransactions) {
			const open = await db.query<{ count: string }>(
				`select count(*) from pg_stat_activity
				where datname = current_database() and state like 'idle in transaction%'`,
			);
			assert.equal(open.rows[0]?.count, "0", "fetch ran inside a transaction");
		}
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		const body: unknown =
			typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		assert.deepEqual(
			new Headers(init?.headers).get("authorization"),
			`Bearer ${token}`,
		);
		assert.ok(
			!String(input).includes(token) &&
				!String(init?.body ?? "").includes(token),
		);
		const request = { method, url: url.href, body };
		sent.push(request);
		const answered = answer?.(request);
		if (answered === "drop") throw new TypeError("Example network failure");
		if (answered) return answered;
		const [, , first, edge] = url.pathname.split("/");
		if (!first) return Response.json({}, { status: 404 });
		if (first === adAccount && edge) {
			if (method === "GET") {
				const [filter] = JSON.parse(url.searchParams.get("filtering") ?? "[]");
				return Response.json({
					data: [...objects]
						.filter(
							([, object]) =>
								object.edge === edge && object.body.name === filter.value,
						)
						.map(([objectId, object]) => ({
							id: objectId,
							name: object.body.name,
						})),
				});
			}
			const values = body as Record<string, unknown>;
			if (edge === "adimages")
				return Response.json({
					images: { bytes: { hash: "0123456789abcdef0123456789abcdef" } },
				});
			return Response.json({ id: make(edge, values) });
		}
		if (edge === "insights") return Response.json({ data: [] });
		if (method === "POST") {
			const object = objects.get(first);
			if (!object)
				return Response.json({ error: { code: 100 } }, { status: 400 });
			object.status = String((body as { status: string }).status);
			return Response.json({ success: true });
		}
		if (first === state.page_id)
			return Response.json({
				instagram_business_account: { id: state.instagram_user_id },
			});
		const object = objects.get(first);
		if (!object)
			return Response.json({ error: { code: 100 } }, { status: 400 });
		const value = readback(object, objects);
		read?.(object, value);
		return Response.json(value);
	};
	return { fetcher, sent, objects, make };
}

function readback(
	{ edge, body, status }: MetaObject,
	objects: ReadonlyMap<string, MetaObject>,
): Record<string, unknown> {
	switch (edge) {
		case "campaigns":
			return {
				name: body.name,
				objective: body.objective,
				status,
				spend_cap: String(body.spend_cap),
				special_ad_categories: body.special_ad_categories,
			};
		case "adsets":
			return {
				name: body.name,
				status,
				daily_budget: String(body.daily_budget),
				start_time: String(body.start_time).replace("Z", "-0000"),
				end_time: String(body.end_time).replace("Z", "-0000"),
				targeting: body.targeting,
			};
		default: {
			const { creative_id } = body.creative as { creative_id: string };
			return {
				name: body.name,
				status,
				creative: {
					id: creative_id,
					object_story_spec: objects.get(creative_id)?.body.object_story_spec,
				},
			};
		}
	}
}

type Fixture = ReturnType<typeof copyTest>;

async function withLauncher(
	run: (
		fixture: Fixture,
		env: Parameters<typeof runAdLauncher>[0],
	) => Promise<void>,
) {
	const fixture = copyTest();
	try {
		await fixture.setup();
		await fixture.db.query(`
			set engine.job = 'old_system';
			insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner A');
			insert into app_user (id, slug, is_account_partner) values ('${partner}', 'partner_a', true);
			insert into social_account (id, owner_party_id, platform, handle, platform_account_id)
			values ('${id(3)}', '${partner}', 'facebook', 'Example Partner A page', '${state.page_id}');
			insert into post (id, social_account_id, platform, format, scheduled_at, status, external_publisher, approval_reasons)
			values ('${photoPost}', '${id(3)}', 'facebook', 'photo', now() + interval '1 day', 'drafted', 'blotato', '{new_template}'),
				('${textPost}', '${id(3)}', 'facebook', 'text', now() + interval '1 day', 'drafted', 'blotato', '{new_template}');
			insert into post_text (post_id, version, body)
			values ('${photoPost}', 1, '${state.post_text}'), ('${textPost}', 1, 'Example text post.');
			insert into document (id, name, r2_key, content_type)
			values ('${imageDocument}', 'Example photo', '${imageDocument}', 'image/jpeg');
			insert into post_media (post_id, format, position, document_id, content_type)
			values ('${photoPost}', 'photo', 1, '${imageDocument}', 'image/jpeg');
			insert into ad_spend_ceiling values ('2027-01-01', 100000000);
		`);
		await run(fixture, {
			DATABASE_WRITER: { connectionString: fixture.connectionString },
			META_ADS_TOKEN: token,
			META_AD_ACCOUNT_ID: adAccount,
			OWN_CLAUDE_RESOURCE: "https://engine.example.test/mcp",
			POST_MEDIA: {
				get: async (key) =>
					key === imageDocument
						? { arrayBuffer: async () => imageBytes.slice().buffer }
						: null,
			},
		});
	} finally {
		await fixture.cleanup();
	}
}

type AdSetup = {
	post?: string;
	version?: Record<string, unknown>;
	status?: "draft" | "approved" | "launching" | "discarded";
	claimedAt?: string;
	handoffs?: Record<string, string>;
};

async function insertAd(db: pg.Client, n: number, setup: AdSetup = {}) {
	const ad = id(n);
	const post = setup.post ?? photoPost;
	const version: Record<string, unknown> = {
		...state.version,
		...setup.version,
	};
	await db.query("begin");
	await db.query(
		"insert into ad (id, created_by_user_id, post_id, name) values ($1, $2, $3, 'Example ad')",
		[ad, partner, post],
	);
	await db.query(
		`insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
			call_to_action, special_ad_category, audience, placements, starts_at, ends_at,
			daily_cap_cents, lifetime_cap_cents)
		values ($1, 1, $2, $3, 1, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
		[
			ad,
			partner,
			post,
			version.headline,
			version.call_to_action,
			version.special_ad_category ?? "none",
			JSON.stringify(version.audience),
			version.placements,
			version.starts_at,
			version.ends_at,
			version.daily_cap_cents,
			version.lifetime_cap_cents,
		],
	);
	await db.query(
		"insert into tracked_link (code, post_id, ad_id, destination) values ($1, $2, $3, 'https://www.example.test/listing')",
		[`ad${String(n).padStart(5, "0")}`, post, ad],
	);
	const status = setup.status ?? "approved";
	if (status === "discarded")
		await db.query(
			"update ad set status = 'discarded', final_at = now() where id = $1",
			[ad],
		);
	if (status === "approved" || status === "launching") {
		await db.query(
			"insert into ad_approval (ad_id, version, approved_by_user_id, approved_at) values ($1, 1, $2, '2027-01-08T15:00:00Z')",
			[ad, partner],
		);
		await db.query("update ad set status = 'approved' where id = $1", [ad]);
	}
	if (status === "launching")
		await db.query(
			"update ad set status = 'launching', launch_claimed_at = $2 where id = $1",
			[ad, setup.claimedAt ?? "2027-01-08T15:01:00Z"],
		);
	for (const [step, external_id] of Object.entries(setup.handoffs ?? {}))
		await db.query(
			"insert into ad_handoff (ad_id, step, external_id) values ($1, $2, $3)",
			[ad, step, external_id],
		);
	await db.query("commit");
	return ad;
}

async function adRow(db: pg.Client, ad: string) {
	const {
		rows: [row],
	} = await db.query<{
		status: string;
		reason: string | null;
		final: boolean;
		leased: boolean;
	}>(
		`select status, reason, final_at is not null as final, launch_claimed_until is not null as leased
		from ad where id = $1`,
		[ad],
	);
	return row;
}

async function handoffs(db: pg.Client, ad: string) {
	const { rows } = await db.query<{ step: string; external_id: string }>(
		"select step, external_id from ad_handoff where ad_id = $1 order by recorded_at, step",
		[ad],
	);
	return Object.fromEntries(
		rows.map(({ step, external_id }) => [step, external_id]),
	);
}

const posts = (sent: Sent[], path: string) =>
	sent.filter(
		({ method, url }) => method === "POST" && url === `${graph}/${path}`,
	);

test("an approved ad is built paused, verified, then switched on ad, ad set and campaign", async () => {
	await withLauncher(async ({ db }, env) => {
		const ad = await insertAd(db, 301);
		const meta = fakeGraph(db);
		await runAdLauncher(env, at, meta.fetcher);

		assert.deepEqual(await adRow(db, ad), {
			status: "live",
			reason: null,
			final: false,
			leased: false,
		});
		const campaign = "120000000000000001";
		const adSet = "120000000000000002";
		const creative = "120000000000000003";
		const metaAd = "120000000000000004";
		assert.deepEqual(await handoffs(db, ad), {
			campaign,
			ad_set: adSet,
			image: state.image_hash,
			creative,
			ad: metaAd,
			verified: campaign,
			activated: campaign,
		});
		const version = state.version as ApprovedVersion;
		const link = "https://engine.example.test/go/ad00301";
		assert.deepEqual(
			meta.sent
				.filter(({ method }) => method === "POST")
				.map(({ url, body }) => [url, body]),
			[
				[
					`${graph}/${adAccount}/campaigns`,
					campaignBody({ ad_id: ad, lifetime_cap_cents: 50000 }),
				],
				[
					`${graph}/${adAccount}/adsets`,
					adSetBody({ ad_id: ad, campaign_id: campaign, version }),
				],
				[
					`${graph}/${adAccount}/adimages`,
					{ bytes: Buffer.from(imageBytes).toString("base64") },
				],
				[
					`${graph}/${adAccount}/adcreatives`,
					creativeBody({
						ad_id: ad,
						page_id: state.page_id,
						instagram_user_id: state.instagram_user_id,
						message: state.post_text,
						headline: state.version.headline,
						call_to_action: "LEARN_MORE",
						link,
						image_hash: state.image_hash,
					}),
				],
				[
					`${graph}/${adAccount}/ads`,
					adBody({ ad_id: ad, ad_set_id: adSet, creative_id: creative }),
				],
				[`${graph}/${metaAd}`, { status: "ACTIVE" }],
				[`${graph}/${adSet}`, { status: "ACTIVE" }],
				[`${graph}/${campaign}`, { status: "ACTIVE" }],
			],
		);

		// The next minute leaves a live ad alone.
		const calls = meta.sent.length;
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal(meta.sent.length, calls);
	});
});

const housing = {
	special_ad_category: "housing",
	audience: {
		...state.version.audience,
		age_min: 18,
		age_max: 65,
		interests: [],
	},
	placements: ["facebook"],
};

test("a housing ad sends the housing category and fails on a readback that drops it", async () => {
	await withLauncher(async ({ db }, env) => {
		const good = await insertAd(db, 302, { post: textPost, version: housing });
		const meta = fakeGraph(db);
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal((await adRow(db, good))?.status, "live");
		const [campaign] = posts(meta.sent, `${adAccount}/campaigns`);
		assert.deepEqual(
			campaign?.body,
			campaignBody({
				ad_id: good,
				lifetime_cap_cents: 50000,
				special_ad_category: "housing",
			}),
		);
		assert.equal(posts(meta.sent, `${adAccount}/adimages`).length, 0);

		const bad = await insertAd(db, 303, { post: textPost, version: housing });
		const dropped = fakeGraph(db, {
			read: (object, value) => {
				if (object.edge === "campaigns") value.special_ad_categories = [];
			},
		});
		await runAdLauncher(env, at, dropped.fetcher);
		assert.deepEqual(await adRow(db, bad), {
			status: "failed",
			reason: "meta_mismatch",
			final: true,
			leased: false,
		});
		const madeCampaign = (await handoffs(db, bad)).campaign;
		assert.ok(madeCampaign);
		assert.equal(dropped.objects.get(madeCampaign)?.status, "ARCHIVED");
		assert.equal((await handoffs(db, bad)).archived, madeCampaign);
		assert.equal(posts(dropped.sent, `${adAccount}/ads`).length, 1);
		assert.equal(
			dropped.sent.some(
				({ body }) => JSON.stringify(body) === '{"status":"ACTIVE"}',
			),
			false,
		);
	});
});

test("two launcher runs at once create each Meta object once", async () => {
	await withLauncher(async ({ db }, env) => {
		const ad = await insertAd(db, 304, { post: textPost });
		const meta = fakeGraph(db, { checkTransactions: false });
		await Promise.all([
			runAdLauncher(env, at, meta.fetcher),
			runAdLauncher(env, at, meta.fetcher),
		]);
		assert.equal((await adRow(db, ad))?.status, "live");
		for (const edge of ["campaigns", "adsets", "adcreatives", "ads"])
			assert.equal(posts(meta.sent, `${adAccount}/${edge}`).length, 1, edge);
	});
});

test("a crash after Meta answered and before the record re-finds the object by name", async () => {
	await withLauncher(async ({ db }, env) => {
		const ad = await insertAd(db, 305, { post: textPost });
		let crash = true;
		const meta = fakeGraph(db, {
			answer: ({ method, url, body }) => {
				if (!crash || method !== "POST" || !url.endsWith("/campaigns")) return;
				crash = false;
				meta.make("campaigns", body as Record<string, unknown>);
				return "drop";
			},
		});
		await runAdLauncher(env, at, meta.fetcher);
		assert.deepEqual(await handoffs(db, ad), {});
		assert.equal((await adRow(db, ad))?.status, "launching");

		// The next run waits for the lease, then finds the campaign it made.
		await runAdLauncher(env, at, meta.fetcher);
		assert.deepEqual(await handoffs(db, ad), {});
		await db.query(
			"update ad set launch_claimed_until = now() - interval '1 second' where id = $1",
			[ad],
		);
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal((await adRow(db, ad))?.status, "live");
		assert.equal((await handoffs(db, ad)).campaign, "120000000000000001");
		assert.equal(posts(meta.sent, `${adAccount}/campaigns`).length, 1);
	});
});

test("a creative Meta made before its answer timed out is found by name, so the Page gets one ad post", async () => {
	await withLauncher(async ({ db }, env) => {
		const ad = await insertAd(db, 306, { post: textPost });
		let timeout = true;
		const meta = fakeGraph(db, {
			answer: ({ method, url, body }) => {
				if (!timeout || method !== "POST" || !url.endsWith("/adcreatives"))
					return;
				timeout = false;
				meta.make("adcreatives", body as Record<string, unknown>);
				return "drop";
			},
		});
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal((await handoffs(db, ad)).creative, undefined);
		await db.query(
			"update ad set launch_claimed_until = now() - interval '1 second' where id = $1",
			[ad],
		);
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal((await adRow(db, ad))?.status, "live");
		assert.equal(posts(meta.sent, `${adAccount}/adcreatives`).length, 1);
		const creatives = [...meta.objects].filter(
			([, { edge }]) => edge === "adcreatives",
		);
		assert.equal(creatives.length, 1);
		assert.equal((await handoffs(db, ad)).creative, creatives[0]?.[0]);
	});
});

// Meta's creative list ignores the name filter, so the lookup gets every creative a page at a time.
function unfilteredCreatives(
	meta: () => ReturnType<typeof fakeGraph>,
	broken: () => boolean,
) {
	return (url: string) => {
		const after = new URL(url).searchParams.get("after");
		if (!after)
			return Response.json({
				data: [
					{ id: "120000000000009001", name: "Example creative 1" },
					{ id: "120000000000009002", name: "Example creative 2" },
				],
				paging: {
					next: `${graph}/${adAccount}/adcreatives?after=page-2`,
					cursors: { after: "page-2" },
				},
			});
		if (broken()) return "drop" as const;
		return Response.json({
			data: [...meta().objects]
				.filter(([, { edge }]) => edge === "adcreatives")
				.map(([objectId, { body }]) => ({ id: objectId, name: body.name })),
		});
	};
}

test("a timed-out creative on a later page of Meta's list is found, and an unread page never counts as absent", async () => {
	await withLauncher(async ({ db }, env) => {
		const ad = await insertAd(db, 307, { post: textPost });
		let timeout = true;
		let broken = false;
		const list = unfilteredCreatives(
			() => meta,
			() => broken,
		);
		const meta = fakeGraph(db, {
			answer: ({ method, url, body }) => {
				if (!new URL(url).pathname.endsWith("/adcreatives")) return;
				if (method === "GET") return list(url);
				if (!timeout) return;
				timeout = false;
				meta.make("adcreatives", body as Record<string, unknown>);
				return "drop";
			},
		});
		const relaunch = async () => {
			await db.query(
				"update ad set launch_claimed_until = now() - interval '1 second' where id = $1",
				[ad],
			);
			await runAdLauncher(env, at, meta.fetcher);
		};
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal((await handoffs(db, ad)).creative, undefined);
		broken = true;
		await relaunch();
		assert.equal((await adRow(db, ad))?.status, "launching");
		assert.equal((await handoffs(db, ad)).creative, undefined);
		assert.equal(posts(meta.sent, `${adAccount}/adcreatives`).length, 1);
		broken = false;
		await relaunch();
		assert.equal((await adRow(db, ad))?.status, "live");
		assert.equal(posts(meta.sent, `${adAccount}/adcreatives`).length, 1);
		const [made] = [...meta.objects].filter(
			([, { edge }]) => edge === "adcreatives",
		);
		assert.equal((await handoffs(db, ad)).creative, made?.[0]);
	});
});

const activations = (sent: Sent[]) =>
	sent.filter(({ body }) => JSON.stringify(body) === '{"status":"ACTIVE"}');

test("a same-name creative with another Page, message or link, or a changed audience, fails before ACTIVE", async () => {
	await withLauncher(async ({ db }, env) => {
		const impostor = await insertAd(db, 308, { post: textPost });
		const meta = fakeGraph(db);
		meta.make("adcreatives", {
			name: `dcre-${impostor}-creative`,
			object_story_spec: {
				page_id: "900000000000099",
				link_data: {
					link: "https://example.test/elsewhere",
					message: "Example other message.",
				},
			},
		});
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal(posts(meta.sent, `${adAccount}/adcreatives`).length, 0);
		assert.deepEqual(await adRow(db, impostor), {
			status: "failed",
			reason: "meta_mismatch",
			final: true,
			leased: false,
		});
		assert.deepEqual(activations(meta.sent), []);

		type Targeting = { geo_locations: object; flexible_spec?: object[] };
		for (const [n, change] of [
			[
				309,
				({ geo_locations }: Targeting) => ({
					geo_locations: { ...geo_locations, regions: [{ key: "4000" }] },
				}),
			],
			[
				310,
				({ flexible_spec = [] }: Targeting) => ({
					flexible_spec: [
						...flexible_spec,
						{ interests: [{ id: "6003000000099", name: "Example" }] },
					],
				}),
			],
		] as const) {
			const ad = await insertAd(db, n, { post: textPost });
			const changed = fakeGraph(db, {
				read: (object, value) => {
					if (object.edge !== "adsets") return;
					const targeting = value.targeting as Targeting;
					value.targeting = { ...targeting, ...change(targeting) };
				},
			});
			await runAdLauncher(env, at, changed.fetcher);
			assert.equal((await adRow(db, ad))?.reason, "meta_mismatch");
			assert.deepEqual(activations(changed.sent), []);
		}
	});
});

test("a lookup held past the lease never creates the creative after another run took over", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	await withLauncher(async ({ db }, env) => {
		const ad = await insertAd(db, 313, { post: textPost });
		let reached!: () => void;
		const pageHeld = new Promise<void>((resolve) => {
			reached = resolve;
		});
		let release!: () => void;
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		let hold = true;
		const meta = fakeGraph(db, {
			answer: ({ method, url }) => {
				if (method !== "GET" || !url.includes("/adcreatives?") || !hold) return;
				hold = false;
				reached();
				return released.then(() => Response.json({ data: [] }));
			},
		});
		const first = runAdLauncher(env, at, meta.fetcher);
		await pageHeld;
		t.mock.timers.setTime(Date.now() + 2 * 60_000);
		await db.query(
			"update ad set launch_claimed_until = now() - interval '1 second' where id = $1",
			[ad],
		);
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal((await adRow(db, ad))?.status, "live");
		release();
		await first;
		assert.equal(posts(meta.sent, `${adAccount}/adcreatives`).length, 1);
	});
});

type ReadStory = {
	object_story_spec: {
		link_data: {
			name?: string;
			call_to_action?: { type: string; value: { link: string } };
		};
	};
};

test("a creative whose headline or call to action changed at Meta fails before ACTIVE", async () => {
	await withLauncher(async ({ db }, env) => {
		for (const [n, change] of [
			[
				314,
				(link: ReadStory["object_story_spec"]["link_data"]) => {
					link.name = "Example other headline";
				},
			],
			[
				315,
				(link: ReadStory["object_story_spec"]["link_data"]) => {
					link.call_to_action = {
						type: "LEARN_MORE",
						value: { link: "https://example.test/elsewhere" },
					};
				},
			],
		] as const) {
			const ad = await insertAd(db, n, { post: textPost });
			const meta = fakeGraph(db, {
				read: (object, value) => {
					if (object.edge !== "ads") return;
					const creative = structuredClone(value.creative) as ReadStory;
					change(creative.object_story_spec.link_data);
					value.creative = creative;
				},
			});
			await runAdLauncher(env, at, meta.fetcher);
			assert.equal((await adRow(db, ad))?.reason, "meta_mismatch");
			assert.deepEqual(activations(meta.sent), []);
		}
	});
});

test("a retried activation reads Meta's copy again, so an edit after verification never goes live", async () => {
	await withLauncher(async ({ db }, env) => {
		const relaunch = async (ad: string, meta: ReturnType<typeof fakeGraph>) => {
			await db.query(
				"update ad set launch_claimed_until = now() - interval '1 second' where id = $1",
				[ad],
			);
			await runAdLauncher(env, at, meta.fetcher);
		};
		const dropActive = (nth: number) => {
			let seen = 0;
			return ({ body }: Sent) =>
				JSON.stringify(body) === '{"status":"ACTIVE"}' && ++seen === nth
					? ("drop" as const)
					: undefined;
		};

		const edited = await insertAd(db, 316, { post: textPost });
		const meta = fakeGraph(db, { answer: dropActive(1) });
		await runAdLauncher(env, at, meta.fetcher);
		const done = await handoffs(db, edited);
		assert.ok(done.verified && !done.activated);
		const creative = meta.objects.get(String(done.creative))
			?.body as ReadStory & Record<string, unknown>;
		creative.object_story_spec.link_data.name = "Example edited headline";
		await relaunch(edited, meta);
		assert.equal((await adRow(db, edited))?.reason, "meta_mismatch");
		assert.equal(activations(meta.sent).length, 1, "only the dropped ACTIVE");

		const partial = await insertAd(db, 317, { post: textPost });
		const resumed = fakeGraph(db, { answer: dropActive(2) });
		await runAdLauncher(env, at, resumed.fetcher);
		const ad = String((await handoffs(db, partial)).ad);
		assert.equal(resumed.objects.get(ad)?.status, "ACTIVE");
		await relaunch(partial, resumed);
		assert.equal(
			(await adRow(db, partial))?.status,
			"live",
			"children switched on before the interruption still match",
		);
	});
});

test("late readings of a stopped ad that use up the month's ceiling stop the next ad before ACTIVE", async () => {
	await withLauncher(async ({ db }, env) => {
		await db.query(
			"update ad_spend_ceiling set ceiling_cents = 50000 where month = '2027-01-01'",
		);
		const stopped = await insertAd(db, 311, { post: textPost });
		for (const status of ["launching", "live"])
			await db.query("update ad set status = $2 where id = $1", [
				stopped,
				status,
			]);
		await db.query(
			`update ad set status = 'stopped', reason = 'partner_stop', final_at = '2027-01-08T14:00:00Z' where id = $1;`,
			[stopped],
		);
		await db.query(
			"insert into ad_handoff (ad_id, step, external_id) values ($1, 'activated', '120000000000008001')",
			[stopped],
		);
		const next = await insertAd(db, 312, { post: textPost });
		await db.query(
			`insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ($1, '2027-01-07', '2027-01-08T14:30:00Z', 25000, 10, 1),
				($1, '2027-01-08', '2027-01-08T14:30:00Z', 25000, 10, 1)`,
			[stopped],
		);
		const meta = fakeGraph(db);
		await runAdLauncher(env, at, meta.fetcher);
		assert.deepEqual(await adRow(db, next), {
			status: "failed",
			reason: "monthly_ceiling",
			final: true,
			leased: false,
		});
		assert.deepEqual(activations(meta.sent), []);
		const campaign = (await handoffs(db, next)).campaign;
		assert.equal(campaign && meta.objects.get(campaign)?.status, "ARCHIVED");
	});
});

test("a refusal, a passed flight, a stuck launch, a duplicate name and a stop archive the campaign and end the ad", async () => {
	await withLauncher(async ({ db }, env) => {
		const meta = fakeGraph(db, {
			answer: ({ method, url }) =>
				method === "POST" && url === `${graph}/${adAccount}/adsets`
					? Response.json({ error: { code: 100 } }, { status: 400 })
					: undefined,
		});
		const made = (n: number) =>
			meta.make("campaigns", {
				name: `dcre-${id(n)}-campaign`,
				status: "PAUSED",
			});
		const refused = await insertAd(db, 306, { post: textPost });
		const passed = await insertAd(db, 307, {
			post: textPost,
			status: "launching",
			version: {
				starts_at: "2027-01-08T15:01:00Z",
				ends_at: "2027-01-08T15:05:00Z",
			},
			handoffs: { campaign: made(307) },
		});
		const neverBuilt = await insertAd(db, 308, {
			post: textPost,
			version: {
				starts_at: "2027-01-08T15:01:00Z",
				ends_at: "2027-01-08T15:04:00Z",
			},
		});
		const stuck = await insertAd(db, 309, {
			post: textPost,
			status: "launching",
			claimedAt: "2027-01-08T14:05:00Z",
			handoffs: { campaign: made(309) },
		});
		const twice = await insertAd(db, 310, { post: textPost });
		made(310);
		made(310);
		const stopped = await insertAd(db, 311, {
			post: textPost,
			status: "launching",
			handoffs: { campaign: made(311) },
		});
		await db.query(
			"insert into ad_control (ad_id, action, requested_by_user_id) values ($1, 'stop', $2)",
			[stopped, partner],
		);

		await runAdLauncher(env, at, meta.fetcher);

		for (const [ad, status, reason] of [
			[refused, "failed", "meta_refused_400"],
			[passed, "failed", "flight_passed"],
			[neverBuilt, "failed", "flight_passed"],
			[stuck, "failed", "launch_unconfirmed"],
			[twice, "failed", "launch_unconfirmed"],
			[stopped, "stopped", "partner_stop"],
		] as const) {
			assert.deepEqual(
				await adRow(db, ad),
				{ status, reason, final: true, leased: false },
				ad,
			);
			const { campaign, archived } = await handoffs(db, ad);
			assert.equal(archived, campaign, ad);
			if (campaign)
				assert.equal(meta.objects.get(campaign)?.status, "ARCHIVED", ad);
		}
		assert.equal((await handoffs(db, neverBuilt)).campaign, undefined);
		assert.equal((await handoffs(db, twice)).campaign, undefined);
		assert.deepEqual(
			(
				await db.query(
					"select outcome, settled_at is not null as settled from ad_control where ad_id = $1",
					[stopped],
				)
			).rows,
			[{ outcome: "applied", settled: true }],
		);
		assert.equal(
			meta.sent.some(({ url }) => url.includes(id(308))),
			false,
		);
	});
});

test("an archive Meta does not confirm leaves the ad for the next minute", async () => {
	await withLauncher(async ({ db }, env) => {
		const meta = fakeGraph(db, { answer: () => "drop" });
		const ad = await insertAd(db, 312, {
			post: textPost,
			status: "launching",
			claimedAt: "2027-01-08T14:05:00Z",
			handoffs: { campaign: "120000000000000009" },
		});
		await runAdLauncher(env, at, meta.fetcher);
		assert.equal((await adRow(db, ad))?.status, "launching");
		assert.equal((await handoffs(db, ad)).archived, undefined);
	});
});

test("draft, discarded and unapproved ads, and a missing ads connection, never reach Meta", async () => {
	await withLauncher(async ({ db }, env) => {
		await insertAd(db, 313, { status: "draft" });
		await insertAd(db, 314, { status: "discarded" });
		const waiting = await insertAd(db, 315);
		const meta = fakeGraph(db);
		await runAdLauncher({ ...env, META_ADS_TOKEN: "" }, at, meta.fetcher);
		await runAdLauncher({ ...env, META_AD_ACCOUNT_ID: "" }, at, meta.fetcher);
		await runAdLauncher(
			{ ...env, DATABASE_WRITER: { connectionString: "" } },
			at,
			meta.fetcher,
		);
		assert.equal(meta.sent.length, 0);
		assert.equal((await adRow(db, waiting))?.status, "approved");

		await runAdLauncher(env, at, meta.fetcher);
		assert.ok(meta.sent.length > 0);
		assert.ok(
			meta.sent.every(
				({ body }) => !JSON.stringify(body ?? {}).includes(id(313)),
			),
		);
		assert.ok(
			meta.sent.every(
				({ body }) => !JSON.stringify(body ?? {}).includes(id(314)),
			),
		);
		assert.ok(
			meta.sent.every(
				({ url }) => !url.includes(id(313)) && !url.includes(id(314)),
			),
		);
		assert.equal((await adRow(db, waiting))?.status, "live");
	});
});
