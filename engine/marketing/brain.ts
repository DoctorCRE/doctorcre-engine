import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { sqlState } from "../failure.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { DATABASE_UNAVAILABLE } from "../reader.ts";
import { isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { type Reading, rollingChannelRankings } from "./diagnostics.ts";
import { checkPerformanceWeek } from "./lessons.ts";
import { readPerformanceWeek } from "./readings.ts";

const ruleTopic = z.enum([
	"marketing_claims",
	"marketing_playbook",
	"marketing_visuals",
	"marketing_voice",
]);
const ruleKinds = {
	marketing_claims: "company_rule",
	marketing_playbook: "playbook",
	marketing_visuals: "rubric",
	marketing_voice: "playbook",
} satisfies Record<z.infer<typeof ruleTopic>, string>;
const ruleTopics = ruleTopic.options;
const marketingTopics = [...ruleTopics, "marketing_learning"];
const versionNumber = z.int32().positive();
const request = z.strictObject({
	idempotency_key: z
		.string()
		.refine(isUuid)
		.transform((key) => key.toLowerCase()),
});
function isMarketingWeek(week: unknown): week is string {
	return (
		typeof week === "string" &&
		isCalendarDate(week) &&
		!week.startsWith("0000-") &&
		new Date(`${week}T00:00:00Z`).getUTCDay() === 1
	);
}
const checkWeek = request.extend({ week: z.string().refine(isMarketingWeek) });
const content = request.extend({
	title: z.string().refine(isStoredText),
	notes: z.string().refine(isStoredText),
});
const addRule = content.extend({ topic: ruleTopic });
const editRule = content.extend({ base_version: versionNumber });
const decideRule = request.extend({
	decision: z.enum(["approve", "decline", "retire"]),
});
type RevisionKey = { item_id: string; version: number };
type Status =
	| "draft"
	| "proposed"
	| "approved"
	| "declined"
	| "retired"
	| "reference";
type Revision = RevisionKey & { status: Status; kind: string };
type Copy = { title: string; notes: string };

type Average = {
	posts: number;
	engagement_per_view: number;
	platform_post_counts: Record<string, number>;
};

type Brain = {
	week_start: string;
	averages: {
		ideas: (Average & {
			idea_id: string;
			angle: string;
			hook: string;
			pillar: string;
		})[];
		templates: (Average & {
			design_template_id: string;
			name: string;
			format: string;
		})[];
	};
	knowledge: {
		item_id: string;
		version: number;
		title: string;
		notes: string | null;
		topic: string;
		effective_on: string;
		is_private: boolean;
		kind: string;
	}[];
	pending: (Omit<Brain["knowledge"][number], "effective_on"> & {
		status: "draft" | "proposed";
	})[];
};

async function readBrain(db: Transaction<DB>, week: string, now: Date) {
	const { rows } = await sql<Brain>`
		with viewer as (
			select knowledge_partner() as id
		), brief as materialized (
			select marketing_week(id, ${week}::date) -> 'day_7' as day_7
			from viewer where id is not null
		), topics(topic, priority) as (
			select topic, priority from unnest(${marketingTopics}::text[]) with ordinality as t(topic, priority)
		), knowledge as (
			select distinct on (r.item_id) r.item_id, r.version, r.title, r.notes, t.topic, r.effective_on,
				i.private_to_user_id is not null as is_private, i.kind, t.priority
			from knowledge_item i
			join knowledge_revision r on r.item_id = i.id
			join knowledge_revision_topic rt on (rt.item_id, rt.version) = (r.item_id, r.version)
			join topics t using (topic)
			where r.status = 'approved' and t.topic = any(${ruleTopics}::text[]) and r.effective_on <= knowledge_business_day()
				and (r.expires_on is null or r.expires_on > knowledge_business_day())
				and not exists (
					select from knowledge_revision retired where retired.item_id = r.item_id
						and retired.version > r.version and retired.status = 'retired'
						and retired.effective_on <= knowledge_business_day()
				)
			order by r.item_id, r.version desc, t.priority
		), pending as (
			select distinct on (r.item_id) r.item_id, r.version, r.title,
				case when r.import_key like 'marketing:generated:performance:%' and r.expires_on is not null
					then r.notes || E'\n\nExpires ' || r.expires_on::text else r.notes end as notes,
				t.topic, r.status,
				i.private_to_user_id is not null as is_private, i.kind, t.priority
			from knowledge_item i
			join knowledge_revision r on r.item_id = i.id
			join knowledge_revision_topic rt on (rt.item_id, rt.version) = (r.item_id, r.version)
			join topics t using (topic)
			where r.status in ('draft', 'proposed') and r.version = (
				select max(v.version) from knowledge_revision v where v.item_id = r.item_id
			)
			order by r.item_id, t.priority
		)
		select ${week}::text as week_start, jsonb_build_object(
			'ideas', coalesce((
				select jsonb_agg(named order by engagement_per_view desc, idea_id)
				from (
					select a.idea_id, i.angle, i.hook, i.pillar, a.posts, a.engagement_per_view, a.platform_post_counts
					from jsonb_to_recordset(b.day_7 -> 'ideas') as a(
						idea_id uuid, posts bigint, engagement_per_view numeric, platform_post_counts jsonb
					)
					join idea i on i.id = a.idea_id
				) named
			), '[]'),
			'templates', coalesce((
				select jsonb_agg(named order by engagement_per_view desc, design_template_id)
				from (
					select a.design_template_id, t.name, t.format, a.posts, a.engagement_per_view, a.platform_post_counts
					from jsonb_to_recordset(b.day_7 -> 'templates') as a(
						design_template_id uuid, posts bigint, engagement_per_view numeric, platform_post_counts jsonb
					)
					join design_template t on t.id = a.design_template_id
				) named
			), '[]')
		) as averages, coalesce((
			select jsonb_agg(to_jsonb(k) - 'priority' order by priority, title, item_id)
			from knowledge k
		), '[]') as knowledge, coalesce((
			select jsonb_agg(to_jsonb(p) - 'priority' order by status, priority, title, item_id)
			from pending p
		), '[]') as pending
		from brief b
	`.execute(db);
	const brain = rows[0];
	if (!brain) return undefined;
	const {
		rows: [day7],
	} = await sql<{ readings: Reading[] | null }>`
		select jsonb_agg(post order by post_id) as readings from (
			select r.*, a.handle as account_handle, (
				select btrim(left(btrim(regexp_replace(t.body, '[[:space:]]+', ' ', 'g')), 90))
				from post_text t where t.post_id = r.post_id order by t.version desc limit 1
			) as text_preview
			from (
				select id as post_id, social_account_id, platform, published_at, idea_id, design_template_id,
					jsonb_object_agg(metric, value) as metrics
				from post_day_7(${now.toISOString()}::timestamptz)
				where published_at >= ${now.toISOString()}::timestamptz - interval '30 days'
				group by id, social_account_id, platform, published_at, idea_id, design_template_id
			) r
			join social_account a on a.id = r.social_account_id
		) post
	`.execute(db);
	return {
		...brain,
		channel_rankings: rollingChannelRankings(day7?.readings ?? [], now),
	};
}

function parse<T>(schema: z.ZodType<T>, body: object) {
	const result = schema.safeParse(body);
	return result.success
		? result.data
		: new Refusal(400, "invalid_field_value", {
				fields: [
					...new Set(
						result.error.issues.map(({ path }) => String(path[0] ?? "body")),
					),
				],
			});
}

async function requirePartner(tx: Transaction<DB>) {
	const partner = await sql<{
		id: string | null;
	}>`select knowledge_partner() as id`.execute(tx);
	if (!partner.rows[0]?.id)
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return partner.rows[0].id;
}

function versionConflict(): never {
	throw new SaveRefusal(new Refusal(409, "version_conflict"));
}

async function latestRevision(tx: Transaction<DB>, key: RevisionKey) {
	await requirePartner(tx);
	// Lock the base before taking a fresh snapshot of the latest revision.
	await sql`select from knowledge_revision where (item_id, version) = (${key.item_id}::uuid, ${key.version})
		for no key update`.execute(tx);
	const {
		rows: [latest],
	} = await sql<Revision>`
		select r.item_id, r.version, r.status, i.kind
		from knowledge_revision r join knowledge_item i on i.id = r.item_id
		where r.item_id = ${key.item_id}::uuid and r.version = (
			select max(v.version) from knowledge_revision v where v.item_id = r.item_id
		) and exists (
			select from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version)
				and t.topic = any(${marketingTopics}::text[])
		)
	`.execute(tx);
	if (!latest) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (latest.version !== key.version) versionConflict();
	return latest;
}

async function transition(
	tx: Transaction<DB>,
	{ item_id, version }: RevisionKey,
	from: "draft" | "proposed",
	to: "proposed" | "approved" | "declined" | "retired",
) {
	const day =
		to === "approved" || to === "retired"
			? sql`knowledge_business_day()`
			: sql`null`;
	const {
		rows: [saved],
	} = await sql<{ effective_on: string | null }>`
		select effective_on::text from decide_knowledge_revision(
			${item_id}::uuid, ${version}, ${from}, ${to}, ${day}, ${day}
		)
	`
		.execute(tx)
		.catch((error: unknown) => {
			if (sqlState(error) === "P0002") versionConflict();
			throw error;
		});
	return saved?.effective_on ?? null;
}

async function addSource(
	tx: Transaction<DB>,
	{ item_id, version }: RevisionKey,
) {
	await sql`insert into knowledge_source (item_id, version, locator, observed_on)
		values (${item_id}::uuid, ${version}, 'marketing-brain', knowledge_business_day())`.execute(
		tx,
	);
}

async function createRule(
	tx: Transaction<DB>,
	{ topic, title, notes }: z.infer<typeof addRule>,
) {
	const partner = await requirePartner(tx);
	const is_private = topic === "marketing_voice";
	const {
		rows: [item],
	} = await sql<{ id: string }>`
		insert into knowledge_item (kind, private_to_user_id)
		values (${ruleKinds[topic]}, ${is_private ? partner : null}::uuid) returning id
	`.execute(tx);
	if (!item) throw new Error("Marketing rule was not saved");
	const key = { item_id: item.id, version: 1 };
	const claims = topic === "marketing_claims";
	await sql`insert into knowledge_revision (item_id, version, title, notes, gate_on)
		values (${key.item_id}::uuid, 1, ${title}, ${notes}, ${claims ? ["marketing_post"] : []}::text[])
	`.execute(tx);
	await sql`insert into knowledge_revision_topic (item_id, version, topic)
		values (${key.item_id}::uuid, 1, ${topic})`.execute(tx);
	// Company rules require a scope. Marketing claims apply across all deal kinds.
	if (claims)
		await sql`insert into knowledge_scope (item_id, version, deal_kind)
		select ${key.item_id}::uuid, 1, slug from deal_kind`.execute(tx);
	await addSource(tx, key);
	await transition(tx, key, "draft", "proposed");
	const effective_on = await transition(tx, key, "proposed", "approved");
	return { ...key, title, notes, topic, effective_on, is_private };
}

async function copyRevision(
	tx: Transaction<DB>,
	prior: Revision,
	content?: Copy,
) {
	const { item_id, version: base } = prior;
	const version = base + 1;
	await sql`select lock_shared_knowledge_draft(${item_id}::uuid, ${base})`
		.execute(tx)
		.catch((error: unknown) => {
			if (sqlState(error) === "P0002") versionConflict();
			if (sqlState(error) === "42501")
				throw new SaveRefusal(new Refusal(409, "hidden_rows"));
			throw error;
		});
	const {
		rows: [saved],
	} = await sql<Copy>`
		insert into knowledge_revision (item_id, version, title, notes, measure, unit, amount, upper_amount,
			denominator, denominator_unit, age_band, vendor_party_id, loan_program, expires_on, gate_on, playbook_gates)
		select item_id, ${version}, coalesce(${content?.title ?? null}, title),
			coalesce(${content?.notes ?? null}, notes, 'Retired in Marketing.'), measure, unit, amount, upper_amount,
			denominator, denominator_unit, age_band, vendor_party_id, loan_program, expires_on, gate_on, playbook_gates
		from knowledge_revision where (item_id, version) = (${item_id}::uuid, ${base})
		returning title, notes
	`
		.execute(tx)
		.catch((error: unknown) => {
			if (
				error instanceof Error &&
				error.message === "Knowledge revisions start as the next draft"
			)
				versionConflict();
			throw error;
		});
	if (!saved) versionConflict();
	await sql`insert into knowledge_revision_topic (item_id, version, topic)
		select item_id, ${version}, topic from knowledge_revision_topic
		where (item_id, version) = (${item_id}::uuid, ${base})`.execute(tx);
	await sql`insert into knowledge_scope (item_id, version, deal_kind, practice_type, practice_stage,
			market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept)
		select item_id, ${version}, deal_kind, practice_type, practice_stage,
			market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept
		from knowledge_scope where (item_id, version) = (${item_id}::uuid, ${base})`.execute(
		tx,
	);
	const sources =
		await sql`insert into knowledge_source (item_id, version, locator, observed_on, document_id, activity_id, deal_id)
		select item_id, ${version}, locator, observed_on, document_id, activity_id, deal_id
		from knowledge_source where (item_id, version) = (${item_id}::uuid, ${base})`.execute(
			tx,
		);
	const key = { item_id, version };
	if (!sources.numAffectedRows) await addSource(tx, key);
	return { ...key, ...saved };
}

function requireRuleRevision({ kind }: Revision) {
	// Only the database's lesson generator can write the import key required to approve a lesson.
	if (kind === "lesson")
		throw new SaveRefusal(new Refusal(422, "revision_read_only"));
}

const brainPath = "/marketing/brain";
export const marketingBrain = new Hono<NextSaveEnv>()
	.get(brainPath, async (c) => {
		const week = c.req.query("week");
		if (!isMarketingWeek(week)) return c.json({ error: "invalid_week" }, 400);
		const database = c.env.DATABASE;
		if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
		const brain = await nextPartnerRead(
			database.connectionString,
			c.get("partner").slug,
			(db) => readBrain(db, week, new Date()),
		);
		return brain ? c.json(brain) : c.json({ error: "unknown_owner" }, 400);
	})
	.post(`${brainPath}/performance-lessons`, async (c): Promise<Response> => {
		if (!c.get("stamp")?.user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		return answerNextSave(
			c,
			"check-marketing-performance",
			(body) => parse(checkWeek, body),
			async (tx, { week }) => {
				await requirePartner(tx);
				const database = c.env.DATABASE;
				if (!database)
					throw new SaveRefusal(new Refusal(503, "database_unavailable"));
				const now = new Date();
				const cohort = await nextPartnerRead(
					database.connectionString,
					c.get("partner").slug,
					(db) => readPerformanceWeek(db, week, now),
				);
				return checkPerformanceWeek(tx, cohort, now);
			},
			200,
			undefined,
			{ partnerReceipt: true },
		);
	})
	.post(`${brainPath}/rules`, async (c): Promise<Response> => {
		if (!c.get("stamp")?.user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		return answerNextSave(
			c,
			"create-marketing-rule",
			(body) => parse(addRule, body),
			createRule,
			201,
			undefined,
			{ partnerReceipt: true },
		);
	})
	.post(`${brainPath}/:item/edit`, async (c): Promise<Response> => {
		if (!c.get("stamp")?.user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const item_id = c.req.param("item").toLowerCase();
		if (!isUuid(item_id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"edit-marketing-rule",
			(body) => parse(editRule, body),
			async (tx, { base_version, title, notes }) => {
				const prior = await latestRevision(tx, {
					item_id,
					version: base_version,
				});
				const { status } = prior;
				if (
					status !== "draft" &&
					status !== "proposed" &&
					status !== "approved"
				)
					versionConflict();
				if (status !== "draft") requireRuleRevision(prior);
				// A proposal must be closed before the store will accept its replacement.
				if (status === "proposed")
					await transition(tx, prior, "proposed", "declined");
				const saved = await copyRevision(tx, prior, { title, notes });
				if (status !== "draft")
					await transition(tx, saved, "draft", "proposed");
				const effective_on =
					status === "approved"
						? await transition(tx, saved, "proposed", "approved")
						: null;
				return { ...saved, status, effective_on };
			},
			200,
			(body) => ({ ...body, item_id }),
			{ knowledgeItemId: item_id },
		);
	})
	.post(
		`${brainPath}/:item/:version/decision`,
		async (c): Promise<Response> => {
			if (!c.get("stamp")?.user)
				return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
			const item_id = c.req.param("item").toLowerCase();
			const rawVersion = c.req.param("version");
			const version = Number(rawVersion);
			if (
				!isUuid(item_id) ||
				!/^[1-9]\d*$/.test(rawVersion) ||
				!versionNumber.safeParse(version).success
			)
				return refuse(c, new Refusal(404, "not_found"));
			return answerNextSave(
				c,
				"decide-marketing-rule",
				(body) => parse(decideRule, body),
				async (tx, { decision }) => {
					const prior = await latestRevision(tx, { item_id, version });
					if (decision === "retire") {
						if (prior.status !== "approved") versionConflict();
						requireRuleRevision(prior);
						const saved = await copyRevision(tx, prior);
						await transition(tx, saved, "draft", "proposed");
						await transition(tx, saved, "proposed", "retired");
						return { item_id, version: saved.version, status: "retired" };
					}
					if (prior.status !== "draft" && prior.status !== "proposed")
						versionConflict();
					if (prior.status === "draft")
						await transition(tx, prior, "draft", "proposed");
					const status = decision === "approve" ? "approved" : "declined";
					await transition(tx, prior, "proposed", status);
					return { item_id, version, status };
				},
				200,
				(body) => ({ ...body, item_id, version }),
				{ knowledgeItemId: item_id },
			);
		},
	);
