import { type Context, Hono } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { Refusal, refuse } from "./answer.ts";
import { readDocEnumPreferences } from "./doc-preferences.ts";
import { failureKind } from "./failure.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB, JsonObject, JsonValue } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import { centralDay, centralWeek, shiftDay } from "./opportunities/timing.ts";
import { readOpportunityWeek } from "./opportunities/week.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";

type Tx = Transaction<DB>;
type RecordRef = { kind: string; id: string };
type Section = { value: JsonValue; records: RecordRef[] };
type CountedRow = { id: string; total: number };
type Brief = {
	id: string;
	on_date: string;
	body: JsonObject;
	sources: { section: string; records: RecordRef[] }[];
	built_at: string;
};
const sampleSize = 8;
const sectionBytes = 720;
const briefColumns = sql`id, on_date::text, body, sources, to_jsonb(built_at) #>> '{}' as built_at`;

async function readBrief(tx: Tx, owner: string, on: string) {
	const {
		rows: [brief],
	} = await sql<Brief>`
		select ${briefColumns} from doc_brief
		where owner_user_id = ${owner}::uuid and on_date = ${on}::date
	`.execute(tx);
	return brief ?? null;
}

async function openDeals(tx: Tx, owner: string): Promise<Section> {
	const { rows } = await sql<{ phase: string; count: number; example: string }>`
		select coalesce(s.phase, 'unassigned') as phase, count(*)::int as count, min(d.id::text) as example
		from deal d join deal_state s on s.deal_id = d.id
		where d.owner_user_id = ${owner}::uuid and s.cohort = 'open'
		group by 1 order by count desc, phase
	`.execute(tx);
	return {
		value: rows.map(({ phase, count }) => ({ phase, count })),
		records: rows
			.slice(0, sampleSize)
			.map(({ example }) => ({ kind: "deal", id: example })),
	};
}

async function countedRecords(
	tx: Tx,
	kind: string,
	query: RawBuilder<{ id: string }>,
): Promise<Section> {
	const { rows } = await sql<CountedRow>`
		select id, count(*) over ()::int as total
		from (${query}) eligible order by id limit ${sampleSize}
	`.execute(tx);
	return recordCount(kind, rows);
}

function recordCount(kind: string, rows: CountedRow[]): Section {
	return {
		value: rows[0]?.total ?? 0,
		records: rows.map(({ id }) => ({ kind, id })),
	};
}

async function opportunities(
	tx: Tx,
	owner: string,
	at: string,
): Promise<Section> {
	const week = await readOpportunityWeek(tx, owner, centralWeek(at), at);
	if (week.unavailable.includes("practices"))
		return { value: "unavailable", records: [] };
	return {
		value: week.practices.length,
		records: week.practices
			.slice(0, sampleSize)
			.map(({ id, review }) => ({ kind: review ? "party" : "candidate", id })),
	};
}

async function preferences(tx: Tx): Promise<Section> {
	const rows = await readDocEnumPreferences(tx);
	if (rows.length === 0) return { value: "unavailable", records: [] };
	return {
		value: rows.map(({ key, value }) => ({ key, value })),
		records: rows.map(({ key }) => ({ kind: "doc_preference", id: key })),
	};
}

async function undecidedWork(tx: Tx): Promise<Section> {
	const { rows } = await sql<CountedRow>`
		select id, count(*) over ()::int as total from doc_brief_work()
		where state = 'ready' order by id limit ${sampleSize}
	`.execute(tx);
	return recordCount("doc_work", rows);
}

async function recentRejections(tx: Tx): Promise<Section> {
	const { rows } = await sql<{ id: string; reject_reason: string }>`
		select id, reject_reason from doc_brief_work() where state = 'rejected'
		order by decided_at desc, id limit 5
	`.execute(tx);
	return {
		value: rows.map(({ reject_reason }) => reject_reason),
		records: rows.map(({ id }) => ({ kind: "doc_work", id })),
	};
}

async function readSection(
	tx: Tx,
	section: string,
	load: () => Promise<Section>,
): Promise<Section> {
	await sql`savepoint doc_brief_section`.execute(tx);
	try {
		const result = await load();
		// Leave room for the eight section names and JSON object punctuation in the 6 KB brief.
		const {
			rows: [size],
		} = await sql<{ fits: boolean }>`
			select octet_length((${JSON.stringify(result.value)}::jsonb)::text) <= ${sectionBytes} as fits
		`.execute(tx);
		if (size?.fits) return result;
	} catch (error) {
		await sql`rollback to savepoint doc_brief_section`.execute(tx);
		console.warn("Doc brief source unavailable", {
			section,
			reason: failureKind(error),
		});
	} finally {
		await sql`release savepoint doc_brief_section`.execute(tx);
	}
	return { value: "unavailable", records: [] };
}

async function buildBrief(tx: Tx, owner: string, on: string, at: string) {
	const sections = {
		open_deals_by_phase: () => openDeals(tx, owner),
		upcoming_confirmed_dates: () =>
			countedRecords(
				tx,
				"deal",
				sql`
			select distinct d.id from critical_date cd join deal d on d.id = cd.deal_id
			where d.owner_user_id = ${owner}::uuid and cd.status = 'open'
				and cd.due_on between ${on}::date and ${shiftDay(on, 30)}::date
		`,
			),
		open_deals_without_next_step: () =>
			countedRecords(
				tx,
				"deal",
				sql`
			select d.id from deal d join deal_state s on s.deal_id = d.id
			where d.owner_user_id = ${owner}::uuid and s.cohort = 'open'
				and not exists (select from next_step ns where ns.deal_id = d.id and ns.status = 'open')
		`,
			),
		past_due_invoices: () =>
			countedRecords(
				tx,
				"commission_payment",
				sql`
			select p.id from commission_payment p join deal d on d.id = p.deal_id
			where d.owner_user_id = ${owner}::uuid and p.invoiced_on is not null
				and p.received_on is null and p.due_on < ${on}::date
		`,
			),
		weekly_opportunities: () => opportunities(tx, owner, at),
		undecided_work: () => undecidedWork(tx),
		preferences: () => preferences(tx),
		recent_rejections: () => recentRejections(tx),
	};
	const body: JsonObject = {};
	const sources: Brief["sources"] = [];
	for (const [section, load] of Object.entries(sections)) {
		const { value, records } = await readSection(tx, section, load);
		body[section] = value;
		sources.push({ section, records });
	}
	return { body, sources };
}

async function briefFor(
	connection: string,
	slug: string,
	at: string,
	mode: "read" | "refresh" | "daily",
) {
	const on = centralDay(at);
	return nextTransaction(
		connection,
		mode === "read" ? "job" : "save",
		async (tx) => {
			await stampNextSave(tx, { user: slug });
			const {
				rows: [partner],
			} = await sql<{ owner: string | null }>`
			select knowledge_partner() as owner
		`.execute(tx);
			const owner = partner?.owner;
			if (!owner) return new Refusal(403, "AUTHORIZATION_REFUSED");
			if (mode !== "refresh") {
				const existing = await readBrief(tx, owner, on);
				if (existing || mode === "read") return existing;
			}
			const { body, sources } = await buildBrief(tx, owner, on, at);
			await stampNextSave(tx, { job: "doc_work", for_user: slug });
			const {
				rows: [saved],
			} = await sql<Brief>`
			insert into doc_brief (owner_user_id, on_date, body, sources, built_at)
			values (${owner}::uuid, ${on}::date, ${JSON.stringify(body)}::jsonb,
				${JSON.stringify(sources)}::jsonb, now())
			on conflict (owner_user_id, on_date) do ${
				mode === "daily"
					? sql`nothing`
					: sql`update set body = excluded.body, sources = excluded.sources, built_at = excluded.built_at`
			}
			returning ${briefColumns}
		`.execute(tx);
			return saved ?? readBrief(tx, owner, on);
		},
	);
}

export async function buildDailyDocBriefs(connection: string, at: Date) {
	const on = centralDay(at.toISOString());
	const {
		rows: [partners],
	} = await nextTransaction(connection, "job", async (tx) => {
		await stampNextSave(tx, { job: "doc_work" });
		return sql<{ slugs: string[] | null }>`
			select array_agg(u.slug order by u.slug) as slugs from app_user u
			where u.is_account_partner and not exists (
				select from doc_brief b where b.owner_user_id = u.id and b.on_date = ${on}::date
			)
		`.execute(tx);
	});
	const results = await Promise.allSettled(
		(partners?.slugs ?? []).map((slug) =>
			briefFor(connection, slug, at.toISOString(), "daily"),
		),
	);
	for (const result of results) {
		if (result.status === "rejected") {
			console.warn("Doc daily brief failed", failureKind(result.reason));
		} else if (result.value instanceof Refusal) {
			console.warn("Doc daily brief refused", result.value.error);
		}
	}
}

type Env = PartnerSessionEnv & NextSaveEnv;

async function briefResponse(c: Context<Env>, mode: "read" | "refresh") {
	c.header("Cache-Control", "private, no-store");
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const brief = await briefFor(
			connection,
			c.get("partner").slug,
			new Date().toISOString(),
			mode,
		);
		return brief instanceof Refusal ? refuse(c, brief) : c.json({ brief });
	} catch (error) {
		console.warn("Doc brief request failed", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

export const docBriefRoutes = new Hono<Env>()
	.get("/brief", (c) => briefResponse(c, "read"))
	.post("/brief/refresh", (c) => briefResponse(c, "refresh"));
