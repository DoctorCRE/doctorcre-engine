import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import { spendKnown, spendMeasure } from "../../../shared/marketing-ads.ts";
import type { JsonObject } from "../../database.d.ts";
import { nextPartnerRead } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import type { NextSaveEnv } from "../../next-door.ts";
import { ACTING_USER, type NextSave, runNextSave } from "../../next-save.ts";
import { DATABASE_UNAVAILABLE } from "../../reader.ts";
import { SaveRefusal } from "../../save.ts";
import { isUuid } from "../../uuid.ts";
import { diagnosePaidFunnel } from "../diagnostics.ts";
import {
	externalLinkTarget,
	InquiryLinkRefusal,
	offerLinkTarget,
	prepareAdLink,
} from "../links.ts";
import { readMarketingAttribution } from "./attribution.ts";
import { coveredDay, deliveryEnd, monthCommitment } from "./commitment.ts";
import { costPerLead, metaDailyBudget } from "./money.ts";
import {
	type AdVersionInput,
	adVersionInput,
	checkAdUrlNeutrality,
	checkAdVersion,
} from "./rules.ts";
import { moveAd } from "./transitions.ts";

type PaidAdsEnv = NextSaveEnv & {
	Variables: {
		paidAdsAccess: { connectionString: string; stamp: { user: string } };
		scorecardMonth: string;
	};
	Bindings: {
		META_ADS_TOKEN?: string;
		META_AD_ACCOUNT_ID?: string;
		OWN_CLAUDE_RESOURCE?: string;
		MARKETING_INQUIRY_ORIGIN?: string;
	};
};

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const key = { idempotency_key: uuid };
const draftFields = {
	...key,
	post_id: uuid,
	name: z.string().max(80).regex(/\S/),
	version: adVersionInput,
};
const draftBody = z.union([
	z.strictObject({ ...draftFields, ...externalLinkTarget }),
	z.strictObject({ ...draftFields, ...offerLinkTarget }),
]);
const versionBody = z.strictObject({ ...key, version: adVersionInput });
const approvalBody = z.strictObject({
	...key,
	version: z.int().min(1).max(32767),
});
const discardBody = z.strictObject(key);

type WriteRefusal =
	| "not_found"
	| "post_not_promotable"
	| "ad_not_draft"
	| "not_account_partner"
	| "stale_version"
	| "ad_not_discardable"
	| "ad_rules"
	| "over_monthly_ceiling";

const writeStatus = {
	not_found: 404,
	post_not_promotable: 422,
	ad_not_draft: 422,
	not_account_partner: 403,
	stale_version: 409,
	ad_not_discardable: 422,
	ad_rules: 422,
	over_monthly_ceiling: 422,
} as const;

class AdRefusal extends Error {
	constructor(error: WriteRefusal, codes?: string[]) {
		super(error);
		this.error = error;
		this.codes = codes;
	}
	readonly error: WriteRefusal;
	readonly codes: string[] | undefined;
}

const monthInput = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/);

function withPartnerAuth(
	binding: "DATABASE" | "DATABASE_WRITER",
	scorecard = false,
) {
	return createMiddleware<PaidAdsEnv>(async (c, next) => {
		const id = c.req.param("id");
		if (id !== undefined && !isUuid(id))
			return c.json({ error: "not_found" }, 404);
		if (scorecard) {
			const month = monthInput.safeParse(c.req.query("month"));
			if (!month.success) return c.json({ error: "invalid_month" }, 400);
			c.set("scorecardMonth", month.data);
		}
		const database = c.env?.[binding];
		if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
		const user = c.get("stamp")?.user;
		if (!user) return c.json({ error: "unauthenticated" }, 422);
		c.set("paidAdsAccess", {
			connectionString: database.connectionString,
			stamp: { user },
		});
		await next();
	});
}

async function readBody(c: Context<PaidAdsEnv>): Promise<unknown> {
	const json = await c.req.text();
	try {
		return JSON.parse(
			json,
			(name, value: unknown, context?: { source?: string }) => {
				// JSON.parse would otherwise turn a fractional or exponent token into an integer.
				if (
					(name === "daily_cap_cents" || name === "lifetime_cap_cents") &&
					typeof value === "number" &&
					context?.source !== undefined &&
					!/^\d+$/.test(context.source)
				)
					return undefined;
				return value;
			},
		);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return undefined;
	}
}

async function saveAd<Request extends JsonObject>(
	c: Context<PaidAdsEnv>,
	{
		id,
		verb,
		body,
		invalid,
		status,
	}: {
		id?: string;
		verb: string;
		body: z.ZodType<Request>;
		invalid: "invalid_ad" | "invalid_approval";
		status: 200 | 201;
	},
	save: (
		connectionString: string,
		save: NextSave,
		request: Request,
	) => Promise<JsonObject>,
) {
	const parsed = body.safeParse(await readBody(c));
	if (!parsed.success) return c.json({ error: invalid }, 400);
	const access = c.get("paidAdsAccess");
	try {
		const { replayed: _replayed, ...saved } = await save(
			access.connectionString,
			{
				stamp: access.stamp,
				verb,
				args: {
					...parsed.data,
					...(id === undefined ? {} : { ad_id: id.toLowerCase() }),
				},
				partnerReceipt: true,
			},
			parsed.data,
		);
		return c.json(saved, status);
	} catch (error) {
		return saveRefusal(c, error);
	}
}

function saveRefusal(c: Context<PaidAdsEnv>, error: unknown) {
	if (error instanceof InquiryLinkRefusal)
		return c.json({ error: error.error }, error.status);
	if (error instanceof AdRefusal) {
		const { error: code, codes } = error;
		return c.json(
			code === "over_monthly_ceiling"
				? { error: code, months: codes }
				: codes
					? { error: code, codes }
					: { error: code },
			writeStatus[code],
		);
	}
	if (error instanceof SaveRefusal) {
		if (error.refusal.error === "actor_not_provisioned")
			return c.json({ error: "unauthenticated" }, 422);
		return c.json({ error: error.refusal.error }, error.refusal.status);
	}
	if (error instanceof pg.DatabaseError) {
		switch (error.constraint) {
			case "ad_version_while_draft":
				return c.json({ error: "ad_not_draft" }, 422);
			case "ad_approval_by_account_partner":
				return c.json({ error: "not_account_partner" }, 403);
			case "ad_approval_latest_version":
				return c.json({ error: "stale_version" }, 409);
			case "ad_approval_starts_ahead":
				return c.json({ error: "ad_rules", codes: ["starts_in_past"] }, 422);
			case "ad_approval_needs_ceiling":
			case "ad_approval_within_ceiling": {
				const months = z
					.array(z.string())
					.parse(JSON.parse(error.detail ?? "[]"));
				return c.json(
					{
						error:
							error.constraint === "ad_approval_needs_ceiling"
								? "no_monthly_ceiling"
								: "over_monthly_ceiling",
						months,
					},
					422,
				);
			}
		}
	}
	throw error;
}

function requireAdRules(version: unknown, format: string) {
	const codes = checkAdVersion({ version, format, now: new Date() });
	if (codes.length) throw new AdRefusal("ad_rules", codes);
}

/** The first instant of each Central calendar month the flight of version `v` touches. */
const flightMonths = sql`generate_series(
	date_trunc('month', v.starts_at at time zone 'America/Chicago'),
	(v.ends_at - interval '1 microsecond') at time zone 'America/Chicago', interval '1 month')`;

// The ceiling trigger releases a stopped ad's whole cap, so the rest of an unread one is
// counted here. A month lock taken first makes a competing approval count this one.
// A month without a ceiling is left to the trigger, which names it first.
async function requireCeilingRoom(
	db: Transaction<DB>,
	ad_id: string,
	version: number,
) {
	await sql`
		select pg_advisory_xact_lock(hashtextextended('ad_spend_ceiling ' || m::date, 0))
		from ad_version v cross join lateral ${flightMonths} m
		where v.ad_id = ${ad_id} and v.version = ${version}
		order by m
	`.execute(db);
	const { rows } = await sql<{ month: string }>`
		with flight as (
			select m::date as month, ceiling.ceiling_cents
			from ad_version v cross join lateral ${flightMonths} m
			left join ad_spend_ceiling ceiling on ceiling.month = m::date
			where v.ad_id = ${ad_id} and v.version = ${version}
		)
		select to_char(f.month, 'YYYY-MM') as month from flight f
		where not exists (select from flight where ceiling_cents is null)
			and ${monthCommitment(sql.ref("f.month"))} > f.ceiling_cents
		order by f.month
	`.execute(db);
	if (rows.length)
		throw new AdRefusal(
			"over_monthly_ceiling",
			rows.map(({ month }) => month),
		);
}

function lockAd(db: Transaction<DB>, id: string) {
	return db
		.selectFrom("ad")
		.select(["id", "status", "post_id"])
		.where("id", "=", id)
		.forNoKeyUpdate()
		.executeTakeFirst();
}

function latestAdVersion(db: Transaction<DB>, adId: string) {
	return db
		.selectFrom("ad_version")
		.select([
			"version",
			"headline",
			"call_to_action",
			"special_ad_category",
			"audience",
			"placements",
			"starts_at",
			"ends_at",
			"daily_cap_cents",
			"lifetime_cap_cents",
		])
		.where("ad_id", "=", adId)
		.orderBy("version", "desc")
		.limit(1)
		.executeTakeFirstOrThrow();
}

function readPost(db: Transaction<DB>, postId: string) {
	return db
		.selectFrom("post as p")
		.innerJoin("social_account as a", "a.id", "p.social_account_id")
		.select(["p.status", "a.platform", "p.format"])
		.select((eb) =>
			eb
				.selectFrom("post_text")
				.select("version")
				.whereRef("post_id", "=", "p.id")
				.orderBy("version", "desc")
				.limit(1)
				.as("text_version"),
		)
		.where("p.id", "=", postId)
		.executeTakeFirst();
}

function saveVersion(
	db: Transaction<DB>,
	{
		adId,
		postId,
		textVersion,
		number,
		version,
	}: {
		adId: string;
		postId: string;
		textVersion: number;
		number: number;
		version: AdVersionInput;
	},
) {
	return db
		.insertInto("ad_version")
		.values({
			...version,
			ad_id: adId,
			version: number,
			post_id: postId,
			text_version: textVersion,
			created_by_user_id: ACTING_USER,
		})
		.execute();
}

const linkUrl = (host: string, code: string) => `https://${host}/go/${code}`;

async function writeDraft(
	db: Transaction<DB>,
	{ post_id, name, version, ...target }: z.infer<typeof draftBody>,
	host: string,
	inquiryOrigin: string | undefined,
) {
	const post = await readPost(db, post_id);
	if (!post) throw new AdRefusal("not_found");
	if (
		post.status !== "published" ||
		post.platform !== "facebook" ||
		post.text_version === null
	)
		throw new AdRefusal("post_not_promotable");
	requireAdRules(version, post.format);
	if ("destination" in target && !checkAdUrlNeutrality(target.destination))
		throw new AdRefusal("ad_rules", ["destination_not_neutral"]);
	const link = await prepareAdLink(db, target, inquiryOrigin);

	const { id } = await db
		.insertInto("ad")
		.values({ post_id, name, created_by_user_id: ACTING_USER })
		.returning("id")
		.executeTakeFirstOrThrow();
	await saveVersion(db, {
		adId: id,
		postId: post_id,
		textVersion: post.text_version,
		number: 1,
		version,
	});
	await db
		.insertInto("tracked_link")
		.values({ ...link, post_id, ad_id: id })
		.execute();
	return {
		ad_id: id,
		version: 1,
		tracked_link: linkUrl(host, link.code),
	};
}

function linkHost(c: Context<PaidAdsEnv>) {
	const own = c.env.OWN_CLAUDE_RESOURCE
		? URL.parse(c.env.OWN_CLAUDE_RESOURCE)
		: null;
	return own ? own.host : new URL(c.req.url).host;
}

function draftAd(c: Context<PaidAdsEnv>) {
	const host = linkHost(c);
	return saveAd(
		c,
		{
			verb: "marketing.ad.draft",
			body: draftBody,
			invalid: "invalid_ad",
			status: 201,
		},
		(connectionString, save, request) =>
			runNextSave(connectionString, save, (db) =>
				writeDraft(db, request, host, c.env.MARKETING_INQUIRY_ORIGIN),
			),
	);
}

function editAd(c: Context<PaidAdsEnv>, id: string) {
	return saveAd(
		c,
		{
			id,
			verb: "marketing.ad.version",
			body: versionBody,
			invalid: "invalid_ad",
			status: 201,
		},
		(connectionString, save, { version }) =>
			runNextSave(connectionString, save, async (db) => {
				const ad = await lockAd(db, id);
				if (!ad) throw new AdRefusal("not_found");
				if (ad.status !== "draft") throw new AdRefusal("ad_not_draft");

				const post = await readPost(db, ad.post_id);
				if (!post || post.text_version === null)
					throw new AdRefusal("not_found");
				requireAdRules(version, post.format);
				const latest = await latestAdVersion(db, ad.id);
				const number = latest.version + 1;
				await saveVersion(db, {
					adId: ad.id,
					postId: ad.post_id,
					textVersion: post.text_version,
					number,
					version,
				});
				return { ad_id: ad.id, version: number };
			}),
	);
}

function approveAd(c: Context<PaidAdsEnv>, id: string) {
	return saveAd(
		c,
		{
			id,
			verb: "marketing.ad.approval",
			body: approvalBody,
			invalid: "invalid_approval",
			status: 200,
		},
		(connectionString, save, { version }) =>
			runNextSave(connectionString, save, async (db) => {
				const ad = await lockAd(db, id);
				if (!ad) throw new AdRefusal("not_found");
				const partner = await db
					.selectFrom("app_user")
					.select("is_account_partner")
					.where("id", "=", ACTING_USER)
					.executeTakeFirstOrThrow();
				if (!partner.is_account_partner)
					throw new AdRefusal("not_account_partner");
				if (ad.status !== "draft") throw new AdRefusal("ad_not_draft");
				const { version: latestNumber, ...latest } = await latestAdVersion(
					db,
					ad.id,
				);
				if (latestNumber !== version) throw new AdRefusal("stale_version");
				const post = await db
					.selectFrom("post")
					.select("format")
					.where("id", "=", ad.post_id)
					.executeTakeFirstOrThrow();
				requireAdRules(
					{
						...latest,
						starts_at: new Date(latest.starts_at).toISOString(),
						ends_at: new Date(latest.ends_at).toISOString(),
						daily_cap_cents: Number(latest.daily_cap_cents),
						lifetime_cap_cents: Number(latest.lifetime_cap_cents),
					},
					post.format,
				);
				await db
					.insertInto("ad_approval")
					.values({ ad_id: ad.id, version, approved_by_user_id: ACTING_USER })
					.execute();
				await moveAd(db, { status: "approved" })
					.where("id", "=", ad.id)
					.execute();
				await requireCeilingRoom(db, ad.id, version);
				return { ad_id: ad.id, status: "approved", version };
			}),
	);
}

function discardAd(c: Context<PaidAdsEnv>, id: string) {
	return saveAd(
		c,
		{
			id,
			verb: "marketing.ad.discard",
			body: discardBody,
			invalid: "invalid_ad",
			status: 200,
		},
		(connectionString, save) =>
			runNextSave(connectionString, save, async (db) => {
				const ad = await lockAd(db, id);
				if (!ad) throw new AdRefusal("not_found");
				if (ad.status !== "draft" && ad.status !== "approved")
					throw new AdRefusal("ad_not_discardable");
				const campaign = await db
					.selectFrom("ad_handoff")
					.select("step")
					.where("ad_id", "=", ad.id)
					.where("step", "=", "campaign")
					.executeTakeFirst();
				if (campaign) throw new AdRefusal("ad_not_discardable");
				await moveAd(db, { status: "discarded", final_at: sql<string>`now()` })
					.where("id", "=", ad.id)
					.execute();
				return { ad_id: ad.id, status: "discarded" };
			}),
	);
}

type ListedAd = {
	id: string;
	name: string;
	status: string;
	reason: string | null;
	post: { id: string; social_account_id: string; handle: string };
	code: string;
	latest_version: number;
	approved: {
		version: number;
		by: { slug: string; name: string };
		at: string;
	} | null;
	version: AdVersionInput;
	spend: {
		today_cents: number;
		total_cents: number;
		read_at: string | null;
		day_read_at: string | null;
		activated_at: string | null;
		final_at: string | null;
		ended_at: string | null;
	};
	pending_control: {
		action: string;
		requested_at: string;
		by: "partner" | "guard";
	} | null;
};

async function readAds(db: Transaction<DB>, viewer: string) {
	const {
		rows: [list],
	} = await sql<{
		month: {
			month: string;
			ceiling_cents: number | null;
			committed_cents: number;
			spent_cents: number;
		};
		can_approve: boolean;
		ads: ListedAd[];
		inquiry_offers: { slug: string; label: string }[];
		promotable_posts: {
			id: string;
			handle: string;
			format: string;
			published_at: string;
			text: string;
		}[];
	}>`
		with today as (
			select (now() at time zone 'America/Chicago')::date as day
		), calendar as (
			select day, date_trunc('month', day::timestamp)::date as first_day,
				(date_trunc('month', day::timestamp) + interval '1 month')::date as next_month from today
		), latest_month_readings as (
			select distinct on (r.ad_id, r.day) r.spend_cents
			from ad_spend_reading r cross join calendar c
			where r.day >= c.first_day and r.day < c.next_month
			order by r.ad_id, r.day, r.read_at desc
		), shown_ads as (
			select id, name, status, reason, post_id, created_at, final_at from ad
			where status <> 'discarded' order by created_at desc, id limit 100
		), ad_cards as (
			select a.created_at, a.id, jsonb_build_object(
				'id', a.id, 'name', a.name, 'status', a.status, 'reason', a.reason,
				'post', jsonb_build_object('id', p.id, 'social_account_id', s.id, 'handle', s.handle),
				'code', l.code, 'latest_version', latest.version,
				'approved', case when ap.ad_id is not null then jsonb_build_object(
					'version', ap.version, 'by', jsonb_build_object('slug', u.slug, 'name', person.name),
					'at', ap.approved_at) end,
				'version', jsonb_build_object(
					'headline', v.headline, 'call_to_action', v.call_to_action, 'special_ad_category', v.special_ad_category,
					'audience', v.audience, 'placements', v.placements, 'starts_at', v.starts_at, 'ends_at', v.ends_at,
					'daily_cap_cents', v.daily_cap_cents, 'lifetime_cap_cents', v.lifetime_cap_cents),
				'spend', jsonb_build_object('today_cents', spend.today_cents, 'total_cents', spend.total_cents,
					'read_at', spend.read_at, 'day_read_at', spend.day_read_at,
					'activated_at', activated.recorded_at, 'final_at', a.final_at, 'ended_at', ended.at),
				'pending_control', case when ctrl.id is not null then jsonb_build_object(
					'action', ctrl.action, 'requested_at', ctrl.requested_at,
					'by', case when ctrl.requested_by_user_id is null then 'guard' else 'partner' end) end
			) as card
			from shown_ads a join post p on p.id = a.post_id
			join social_account s on s.id = p.social_account_id
			join tracked_link l on l.ad_id = a.id
			left join ad_approval ap on ap.ad_id = a.id
			left join app_user u on u.id = ap.approved_by_user_id
			left join party person on person.id = u.id
			join lateral (select version from ad_version where ad_id = a.id order by version desc limit 1) latest on true
			join ad_version v on (v.ad_id, v.version) = (a.id, coalesce(ap.version, latest.version))
			left join ad_control ctrl on ctrl.ad_id = a.id and ctrl.outcome = 'pending'
			left join ad_handoff activated on activated.ad_id = a.id and activated.step = 'activated'
			cross join calendar c
			cross join lateral (select ${deliveryEnd("a", "v")} as at) ended
			cross join lateral (
				select coalesce(sum(r.spend_cents) filter (where r.day = c.day), 0) as today_cents,
					coalesce(sum(r.spend_cents), 0) as total_cents, max(r.read_at) as read_at,
					max(r.read_at) filter (where r.day = ${coveredDay(sql.ref("ended.at"), sql.ref("c.day"))}) as day_read_at
				from (select distinct on (day) day, spend_cents, read_at from ad_spend_reading
					where ad_id = a.id order by day, read_at desc) r
			) spend
		), promotable as (
			select p.id, s.handle, p.format, p.published_at, t.body as text
			from post p join social_account s on s.id = p.social_account_id
			join lateral (select body from post_text where post_id = p.id order by version desc limit 1) t on true
			where s.platform = 'facebook' and p.status = 'published'
				and p.published_at between now() - interval '60 days' and now()
			order by p.published_at desc, p.id limit 50
		)
		select jsonb_build_object(
			'month', to_char(c.first_day, 'YYYY-MM'),
			'ceiling_cents', ceiling.ceiling_cents,
			'committed_cents', ${monthCommitment(sql.ref("c.first_day"))},
			'spent_cents', (select coalesce(sum(spend_cents), 0) from latest_month_readings)
		) as month,
		(select is_account_partner from app_user where id = ${viewer}) as can_approve,
		(select coalesce(jsonb_agg(card order by created_at desc, id), '[]') from ad_cards) as ads,
		(select coalesce(jsonb_agg(jsonb_build_object('slug', slug, 'label', label) order by label), '[]')
			from inquiry_offer where active) as inquiry_offers,
		(select coalesce(jsonb_agg(promotable order by published_at desc, id), '[]') from promotable) as promotable_posts
		from calendar c left join ad_spend_ceiling ceiling on ceiling.month = c.first_day
	`.execute(db);
	if (!list) throw new Error("Paid ads list is missing");
	return list;
}

type ConversationResults = {
	page_views: number;
	qualified_conversations: number;
};
type Results = ConversationResults & {
	spend_cents: number;
	impressions: number;
	link_clicks: number;
	human_clicks: number;
	leads: number;
};

function conversationCost(spend_cents: number, qualified: number) {
	return costPerLead({ spend_cents, leads: qualified });
}

function withCosts<T extends Results>(row: T) {
	return {
		...row,
		cost_per_lead_cents: costPerLead(row),
		cost_per_qualified_conversation_cents: conversationCost(
			row.spend_cents,
			row.qualified_conversations,
		),
	};
}

type InquiryCounts = {
	new_lead: number;
	known_contact: number;
	needs_review: number;
};

const scorecardInquiries = sql`
	select paid, jsonb_build_object(
		'new_lead', new_lead, 'known_contact', known_contact, 'needs_review', needs_review
	) as totals
	from (
		select count(*) filter (where i.outcome = 'new_lead') as new_lead,
			count(*) filter (where i.outcome = 'known_contact') as known_contact,
			count(*) filter (where i.outcome = 'needs_review') as needs_review, c.paid
		from (values (true), (false)) c(paid)
		left join (select ad_id is not null as paid, outcome from month_inquiries) i using (paid)
		group by c.paid
	) counts`;

// Free-text answers group ignoring case and outer whitespace, under their most-used spelling.
const scorecardHeardAbout = sql`
	with answers as (
		select nullif(regexp_replace(i.heard_about, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '') as answer
		from marketing_inquiry i cross join bounds b
		where i.received_at >= b.starts_at and i.received_at < b.ends_at
	), spellings as (
		select lower(answer) as grouped, answer, count(*) as uses
		from answers where answer is not null group by answer
	), groups as (
		select row_number() over (order by sum(uses) desc, grouped collate "C") as place,
			(array_agg(answer order by uses desc, answer collate "C"))[1] as answer, sum(uses) as inquiries
		from spellings group by grouped
	)
	select jsonb_build_object(
		'answers', coalesce((
			select jsonb_agg(jsonb_build_object('answer', answer, 'inquiries', inquiries) order by place)
			from groups where place <= 8
		), '[]'),
		'other', (select coalesce(sum(inquiries), 0) from groups where place > 8),
		'unanswered', (select count(*) from answers where answer is null)
	)`;

type Coverage = { ad_id: string; month_ended_at: string | null } & Omit<
	Parameters<typeof spendMeasure>[0],
	"now"
>;

const scorecardRows = (firstDay: string) => sql<{
	ceiling_cents: string | null;
	coverage: Coverage[];
	hub_views: string;
	paid: Results & { inquiries: InquiryCounts };
	organic: ConversationResults & {
		human_clicks: number;
		leads: number;
		inquiries: InquiryCounts;
	};
	heard_about: {
		answers: { answer: string; inquiries: number }[];
		other: number;
		unanswered: number;
	};
	ads: (Results & {
		ad_id: string;
		name: string;
		status: string;
		format: string;
		hours_running: number | null;
		submits: number;
	})[];
}>`
		with days as (
			select ${firstDay}::date as first_day, (${firstDay}::date + interval '1 month')::date as next_month
		), bounds as (
			select first_day, next_month,
				first_day::timestamp at time zone 'America/Chicago' as starts_at,
				next_month::timestamp at time zone 'America/Chicago' as ends_at
			from days
		), month_inquiries as (
			select l.ad_id, i.party_id, i.outcome
			from marketing_inquiry i join tracked_link l on l.code = i.link_code cross join bounds b
			where i.received_at >= b.starts_at and i.received_at < b.ends_at
		), inquiries as (${scorecardInquiries}), readings as (
			select distinct on (r.ad_id, r.day) r.ad_id, r.spend_cents, r.impressions, r.link_clicks
			from ad_spend_reading r cross join bounds b
			where r.day >= b.first_day and r.day < b.next_month
			order by r.ad_id, r.day, r.read_at desc
		), spend as (
			select ad_id, sum(spend_cents) as spend_cents, sum(impressions) as impressions, sum(link_clicks) as link_clicks
			from readings group by ad_id
		), clicks as (
			select l.ad_id, count(*) filter (where not c.is_bot) as human_clicks
			from link_click c join tracked_link l using (code) cross join bounds b
			where c.clicked_at >= b.starts_at and c.clicked_at < b.ends_at
			group by l.ad_id
		), views as (
			select l.ad_id, count(*) as page_views
			from inquiry_page_view v join tracked_link l on l.code = v.link_code cross join bounds b
			where not v.is_bot and v.viewed_at >= b.starts_at and v.viewed_at < b.ends_at
			group by l.ad_id
		), attributed_leads as (
			select l.ad_id, m.party_id
			from marketing_attribution m join party p on p.id = m.party_id
			left join tracked_link l on l.code = m.link_code cross join bounds b
			where p.created_at >= b.starts_at and p.created_at < b.ends_at
		), leads as (
			select ad_id, count(*) as leads from attributed_leads group by ad_id
		), qualified_sources as (
			select source.ad_id, source.party_id
			from (
				select ad_id, party_id from attributed_leads
				union all select ad_id, party_id from month_inquiries
			) source
			where exists (
				select from party_role pr where pr.party_id = source.party_id
				and (pr.role = 'client' or (pr.role = 'lead' and pr.stage not in ('new', 'archived')))
			)
		), qualified as (
			select ad_id, ad_id is not null as paid, grouping(ad_id) as by_channel,
				count(distinct party_id) as qualified_conversations
			from qualified_sources
			group by grouping sets ((ad_id), ((ad_id is not null)))
		), submits as (
			select ad_id, count(*) as submits from month_inquiries where ad_id is not null group by ad_id
		), coverage as (
			select a.id as ad_id, h.recorded_at as activated_at, a.final_at, ended.at as ended_at,
				in_month.ended_at as month_ended_at, spend.read_at, spend.day_read_at
			from ad a join ad_handoff h on h.ad_id = a.id and h.step = 'activated'
			join ad_approval ap on ap.ad_id = a.id
			join ad_version v on (v.ad_id, v.version) = (ap.ad_id, ap.version)
			cross join bounds b
			cross join lateral (select ${deliveryEnd("a", "v")} as at) ended
			-- Delivery in the month is over once Meta confirmed its end in the month, or once the month has passed.
			cross join lateral (
				select case when ended.at <= b.ends_at then ended.at when b.ends_at <= now() then b.ends_at end as ended_at
			) in_month
			cross join lateral (
				select max(r.read_at) as read_at,
					max(r.read_at) filter (where r.day = ${coveredDay(sql.ref("in_month.ended_at"), sql`(now() at time zone 'America/Chicago')::date`)}) as day_read_at
				from ad_spend_reading r where r.ad_id = a.id
			) spend
			where greatest(h.recorded_at, v.starts_at) < b.ends_at and (ended.at is null or ended.at > b.starts_at)
		), shown_ads as (
			select a.id as ad_id, a.name, a.status,
				coalesce(s.spend_cents, 0) as spend_cents, coalesce(s.impressions, 0) as impressions,
				coalesce(s.link_clicks, 0) as link_clicks, coalesce(c.human_clicks, 0) as human_clicks,
				coalesce(v.page_views, 0) as page_views, coalesce(l.leads, 0) as leads,
				coalesce(q.qualified_conversations, 0) as qualified_conversations,
				coalesce(i.submits, 0) as submits,
				p.format,
				case when link.offer is not null and h.recorded_at is not null then
					greatest(0, extract(epoch from (least(now(), b.ends_at, a.final_at, av.ends_at)
						- greatest(h.recorded_at, av.starts_at))) / 3600)
				end as hours_running
			from (
				select ad_id from spend union select ad_id from clicks union select ad_id from views
				union select ad_id from leads union select ad_id from submits
			) shown
			join ad a on a.id = shown.ad_id
			join post p on p.id = a.post_id
			cross join bounds b
			left join tracked_link link on link.ad_id = a.id
			left join ad_handoff h on h.ad_id = a.id and h.step = 'activated'
			left join ad_approval ap on ap.ad_id = a.id
			left join ad_version av on (av.ad_id, av.version) = (ap.ad_id, ap.version)
			left join spend s on s.ad_id = a.id
			left join clicks c on c.ad_id = a.id
			left join views v on v.ad_id = a.id
			left join leads l on l.ad_id = a.id
			left join submits i on i.ad_id = a.id
			left join qualified q on q.ad_id = a.id and q.by_channel = 0
			order by spend_cents desc, a.name, a.id limit 200
		)
		select ceiling.ceiling_cents,
			(select coalesce(jsonb_agg(coverage), '[]') from coverage) as coverage,
			(select count(*) from inquiry_page_view v
				where v.link_code is null and not v.is_bot and v.viewed_at >= b.starts_at and v.viewed_at < b.ends_at
			) as hub_views,
			jsonb_build_object(
				'spend_cents', (select coalesce(sum(spend_cents), 0) from spend),
				'impressions', (select coalesce(sum(impressions), 0) from spend),
				'link_clicks', (select coalesce(sum(link_clicks), 0) from spend),
				'human_clicks', (select coalesce(sum(human_clicks), 0) from clicks where ad_id is not null),
				'page_views', coalesce((select sum(page_views) from views where ad_id is not null), 0),
				'leads', (select coalesce(sum(leads), 0) from leads where ad_id is not null),
				'qualified_conversations', coalesce((select qualified_conversations from qualified where by_channel = 1 and paid), 0),
				'inquiries', (select totals from inquiries where paid)
			) as paid,
			jsonb_build_object(
				'human_clicks', (select coalesce(sum(human_clicks), 0) from clicks where ad_id is null),
				'page_views', coalesce((select page_views from views where ad_id is null), 0),
				'leads', (select coalesce(sum(leads), 0) from leads where ad_id is null),
				'qualified_conversations', coalesce((select qualified_conversations from qualified where by_channel = 1 and not paid), 0),
				'inquiries', (select totals from inquiries where not paid)
			) as organic,
			(${scorecardHeardAbout}) as heard_about,
			(select coalesce(jsonb_agg(shown_ads order by spend_cents desc, name, ad_id), '[]') from shown_ads) as ads
		from bounds b left join ad_spend_ceiling ceiling on ceiling.month = b.first_day
	`;

/**
 * Ads whose spend in the month is not fully read, so their spend and costs are lower bounds.
 * Once delivery in the month is over, its last day must be read after that end; before then
 * the ad's spend must be measured now.
 */
function unreadInMonth(coverage: Coverage[]) {
	const now = new Date();
	return new Set(
		coverage
			.filter(({ month_ended_at, ...times }) =>
				month_ended_at === null
					? !spendKnown(spendMeasure({ ...times, now }))
					: times.day_read_at === null ||
						Date.parse(times.day_read_at) < Date.parse(month_ended_at),
			)
			.map(({ ad_id }) => ad_id),
	);
}

async function readScorecard(db: Transaction<DB>, month: string) {
	const firstDay = month.startsWith("0000")
		? `0001-${month.slice(5)}-01 BC`
		: `${month}-01`;
	const {
		rows: [scorecard],
	} = await scorecardRows(firstDay).execute(db);
	if (!scorecard) throw new Error("Paid ads scorecard is missing");
	const attribution = await readMarketingAttribution(db, firstDay);
	const qualifiedByAd = new Map<string, number>();
	for (const { ad_id, qualified_conversations } of attribution.sources) {
		if (ad_id)
			qualifiedByAd.set(
				ad_id,
				(qualifiedByAd.get(ad_id) ?? 0) + qualified_conversations,
			);
	}
	const unread = unreadInMonth(scorecard.coverage);
	return {
		month,
		ceiling_cents:
			scorecard.ceiling_cents === null ? null : Number(scorecard.ceiling_cents),
		hub_views: Number(scorecard.hub_views),
		paid: { ...withCosts(scorecard.paid), spend_complete: !unread.size },
		organic: {
			...scorecard.organic,
			cost_per_qualified_conversation_cents: null,
		},
		heard_about: scorecard.heard_about,
		attribution,
		ads: scorecard.ads.map(({ format, hours_running, submits, ...ad }) => ({
			...withCosts(ad),
			spend_complete: !unread.has(ad.ad_id),
			diagnosis:
				hours_running === null
					? null
					: diagnosePaidFunnel({
							format,
							hours_running,
							impressions: ad.impressions,
							cold_freq_7d: null,
							cold_freq_30d: null,
							warm_freq_7d: null,
							warm_freq_30d: null,
							plays_3s: null,
							thruplays_15s: null,
							outbound_clicks: ad.human_clicks,
							landing_page_views: ad.page_views,
							submits,
							qualified_calls: qualifiedByAd.get(ad.ad_id) ?? 0,
						}),
		})),
	};
}

async function readForPartner<T extends object>(
	c: Context<PaidAdsEnv>,
	read: (db: Transaction<DB>, viewer: string) => Promise<T>,
) {
	const { connectionString, stamp } = c.get("paidAdsAccess");
	const result = await nextPartnerRead(
		connectionString,
		stamp.user,
		(db, viewer) => (viewer ? read(db, viewer) : Promise.resolve(null)),
	);
	return result === null
		? c.json({ error: "unauthenticated" }, 422)
		: c.json(result);
}

export const paidAds = new Hono<PaidAdsEnv>()
	.get("/marketing/ads", withPartnerAuth("DATABASE"), (c) =>
		readForPartner(c, async (db, viewer) => {
			const list = await readAds(db, viewer);
			const host = linkHost(c);
			const now = new Date();
			return {
				...list,
				ads_connection:
					c.env.META_ADS_TOKEN && c.env.META_AD_ACCOUNT_ID
						? "ready"
						: "missing",
				ads: list.ads.map(({ code, version, spend, ...ad }) => ({
					...ad,
					spend: {
						today_cents: spend.today_cents,
						total_cents: spend.total_cents,
						measure: spendMeasure({ ...spend, now }),
					},
					tracked_link: linkUrl(host, code),
					version: {
						...version,
						meta_daily_budget_cents: metaDailyBudget(version),
					},
				})),
			};
		}),
	)
	.get("/marketing/ads/scorecard", withPartnerAuth("DATABASE", true), (c) =>
		readForPartner(c, (db) => readScorecard(db, c.get("scorecardMonth"))),
	)
	.post("/marketing/ads", withPartnerAuth("DATABASE_WRITER"), draftAd)
	.post(
		"/marketing/ads/:id/versions",
		withPartnerAuth("DATABASE_WRITER"),
		(c) => editAd(c, c.req.param("id")),
	)
	.post(
		"/marketing/ads/:id/approval",
		withPartnerAuth("DATABASE_WRITER"),
		(c) => approveAd(c, c.req.param("id")),
	)
	.post("/marketing/ads/:id/discard", withPartnerAuth("DATABASE_WRITER"), (c) =>
		discardAd(c, c.req.param("id")),
	);
