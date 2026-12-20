import { type Insertable, sql, type Transaction } from "kysely";
import { z } from "zod";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { credentialMap } from "./credential-map.ts";

export type MetaSyncBindings = {
	DATABASE_WRITER?: { connectionString: string };
	META_INSIGHTS_TOKEN?: string;
	META_INSIGHTS_TOKENS?: string;
};

const source = "meta_insights";
const chicagoTime = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	hourCycle: "h23",
});

const facebookMetrics = new Map([
	["post_media_view", "views"],
	["post_reactions_by_type_total", "reactions"],
	["post_clicks", "clicks"],
]);
const instagramMetrics = new Map([
	["views", "views"],
	["likes", "reactions"],
	["comments", "comments"],
	["shares", "shares"],
	["saved", "saves"],
	["follows", "follows"],
]);
const count = z.int().nonnegative();
const reactions = z.record(z.string(), count);
const insights = z.object({
	data: z.array(
		z.object({
			name: z.string(),
			values: z.array(z.object({ value: z.unknown().optional() })).optional(),
			total_value: z.object({ value: z.unknown().optional() }).optional(),
		}),
	),
});
const facebookPost = z.object({
	id: z.string(),
	insights: insights.nullish(),
	comments: z
		.object({ summary: z.object({ total_count: count }).optional() })
		.nullish(),
	shares: z.object({ count }).nullish(),
});
const graphError = z.object({
	error: z.object({ code: z.int(), error_subcode: z.int().optional() }),
});

type MetaPost = {
	id: string;
	platform: "facebook" | "instagram";
	platform_post_id: string;
	platform_account_id: string | null;
	owner_slug: string | null;
	metrics: string[];
};

async function postsToRead(
	db: Transaction<DB>,
	startedAt: string,
	runOn: string,
) {
	const existing = await db
		.selectFrom("metric_sync")
		.select("source")
		.where("source", "=", source)
		.where("run_on", "=", runOn)
		.where("owner_party_id", "is", null)
		.executeTakeFirst();
	if (existing) return undefined;
	const { rows } = await sql<MetaPost>`
		select p.id, p.platform, p.platform_post_id, a.platform_account_id, u.slug as owner_slug,
			array_agg(m.metric order by m.metric) as metrics
		from post p
		join social_account a on a.id = p.social_account_id
		left join app_user u on u.id = a.owner_party_id
		join platform_metric m on m.platform = p.platform and m.reported_since <= p.published_at
		where p.platform in ('facebook', 'instagram') and p.status = 'published'
			and p.published_at between ${startedAt}::timestamptz - interval '672 hours'
				and ${startedAt}::timestamptz
		group by p.id, a.platform_account_id, u.slug
		order by p.published_at, p.id
	`.execute(db);
	return rows;
}

function insightCount(metric: string, value: unknown) {
	if (metric !== "reactions" || typeof value !== "object" || value === null)
		return count.safeParse(value).data;
	const byType = reactions.safeParse(value);
	if (!byType.success || !Object.keys(byType.data).length) return undefined;
	return count.safeParse(
		Object.values(byType.data).reduce((total, part) => total + part, 0),
	).data;
}

async function readGraph(post: MetaPost, token: string, request: typeof fetch) {
	const facebook = post.platform === "facebook";
	const mapping = facebook ? facebookMetrics : instagramMetrics;
	const requested = [...mapping]
		.filter(([, metric]) => post.metrics.includes(metric))
		.map(([name]) => name);
	const url = new URL(
		`https://graph.facebook.com/v25.0/${encodeURIComponent(post.platform_post_id)}`,
	);
	if (facebook) {
		const fields = ["comments.limit(0).summary(true)", "shares"];
		if (requested.length)
			fields.push(`insights.metric(${requested.join(",")}).period(lifetime)`);
		url.searchParams.set("fields", fields.join(","));
	} else {
		if (!requested.length) return new Map<string, number>();
		url.pathname += "/insights";
		url.searchParams.set("metric", requested.join(","));
	}
	const response = await request(url, {
		headers: { Authorization: `Bearer ${token}` },
		redirect: "manual",
		signal: AbortSignal.timeout(10_000),
	}).catch(() => {
		throw new Error("graph_unreachable");
	});
	const body: unknown = await response.json().catch(() => undefined);
	const error = graphError.safeParse(body);
	if (error.success) {
		const { code, error_subcode } = error.data.error;
		throw new Error(
			`graph_error_${code}${error_subcode === undefined ? "" : `_${error_subcode}`}`,
		);
	}
	if (!response.ok) throw new Error(`graph_http_${response.status}`);
	const values = new Map<string, number>();
	let data: z.infer<typeof insights>["data"];
	if (facebook) {
		const parsed = facebookPost.safeParse(body);
		if (!parsed.success) throw new Error("invalid_graph_response");
		const { comments, shares } = parsed.data;
		if (comments?.summary) values.set("comments", comments.summary.total_count);
		if (shares) values.set("shares", shares.count);
		data = parsed.data.insights?.data ?? [];
	} else {
		const parsed = insights.safeParse(body);
		if (!parsed.success) throw new Error("invalid_graph_response");
		data = parsed.data.data;
	}
	for (const series of data) {
		const metric = mapping.get(series.name);
		if (!metric) continue;
		const value = insightCount(
			metric,
			series.total_value?.value ?? series.values?.at(-1)?.value,
		);
		if (value !== undefined) values.set(metric, value);
	}
	return values;
}

export async function runMetaSync(
	env: MetaSyncBindings,
	scheduledAt: Date,
	request = fetch,
) {
	const clock = new Map(
		chicagoTime
			.formatToParts(scheduledAt)
			.map(({ type, value }) => [type, value]),
	);
	// Any tick from 06:00 Central runs the day's sync until it is recorded.
	if (Number(clock.get("hour")) < 6 || !env.DATABASE_WRITER) return;
	const runOn = `${clock.get("year")}-${clock.get("month")}-${clock.get("day")}`;
	const connection = env.DATABASE_WRITER.connectionString;
	const startedAt = scheduledAt.toISOString();
	// Release the read connection while waiting for Graph. The unique key gates the final save.
	const posts = await nextTransaction(connection, "job", (db) =>
		postsToRead(db, startedAt, runOn),
	);
	if (!posts) return;
	const configured = env.META_INSIGHTS_TOKENS;
	const tokens =
		configured === undefined ? undefined : credentialMap(configured);
	const measurements: Insertable<DB["measurement"]>[] = [];
	let completed = 0;
	let postsRead = 0;
	let error: string | null = null;
	if (configured !== undefined && tokens === undefined) {
		error = "meta_insights_tokens_invalid";
	} else if (tokens === undefined && !env.META_INSIGHTS_TOKEN) {
		error = "meta_insights_token_missing";
	} else {
		for (const post of posts) {
			const token =
				(post.platform_account_id === null
					? undefined
					: tokens?.get(post.platform_account_id)) ??
				(post.owner_slug === null ? undefined : tokens?.get(post.owner_slug)) ??
				tokens?.get("default") ??
				env.META_INSIGHTS_TOKEN;
			try {
				if (!token) throw new Error("meta_insights_token_missing");
				const values = await readGraph(post, token, request);
				completed++;
				if (post.metrics.some((metric) => values.has(metric))) postsRead++;
				for (const metric of post.metrics) {
					const value = values.get(metric);
					measurements.push({
						post_id: post.id,
						platform: post.platform,
						metric,
						source,
						taken_at: startedAt,
						changed_at: startedAt,
						value: value ?? null,
						not_measured_reason: value === undefined ? "not_shown" : null,
					});
				}
			} catch (cause) {
				error ??= cause instanceof Error ? cause.message : "graph_unreachable";
				if (!tokens) break;
			}
		}
	}
	const outcome =
		error === null ? "ok" : tokens && completed ? "partial" : "failed";
	await nextTransaction(connection, "save", async (db) => {
		const saved = await db
			.insertInto("metric_sync")
			.values({
				source,
				run_on: runOn,
				started_at: startedAt,
				finished_at: new Date().toISOString(),
				outcome,
				posts_read: outcome === "failed" ? 0 : postsRead,
				error,
			})
			.onConflict((conflict) =>
				conflict.columns(["source", "run_on", "owner_party_id"]).doNothing(),
			)
			.returning("source")
			.executeTakeFirst();
		if (saved && outcome !== "failed" && measurements.length) {
			await sql`set local engine.job = 'readings'`.execute(db);
			await db.insertInto("measurement").values(measurements).execute();
		}
	});
}
