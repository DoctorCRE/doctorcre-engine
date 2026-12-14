import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	KnowledgeRecheckFocus,
	KnowledgeRefresh,
	KnowledgeRefreshCorrection,
	KnowledgeRefreshFact,
	KnowledgeRefreshGroup,
	KnowledgeRefreshSuperseded,
	KnowledgeRevisionKey,
	KnowledgeSource,
} from "../../shared/knowledge.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../request-shape.ts";
import {
	importManifest,
	knowledgeManifest,
	rehearseManifest,
} from "./manifest.ts";
import {
	type Categorized,
	knowledgeCategoryOf,
	staleRevisions,
} from "./review.ts";

export function recheckFocus(row: Categorized): KnowledgeRecheckFocus {
	if (row.kind === "market_observation") return "market";
	const { category_group } = knowledgeCategoryOf(row);
	if (category_group === "Vendor")
		return row.kind === "lender_term" || row.loan_program ? "lender" : "vendor";
	if (category_group === "Markets") return "market";
	return row.measure ? "term" : "office";
}

type SourceLabel = Pick<KnowledgeRefreshGroup["source"], "kind" | "locator">;

const recordLabels = {
	document: "the linked document",
	email: "the linked email",
	deal: "the linked deal record",
} as const;
const sourceName = ({ kind, locator }: SourceLabel) =>
	kind === "locator" ? `"${locator}"` : recordLabels[kind];

export function recheckQuestion(
	fact: Pick<KnowledgeRefreshFact, "title" | "focus"> & {
		loan_program: string | null | undefined;
	},
	source: SourceLabel & { observed_on: string | null },
) {
	const name = sourceName(source);
	const seen = source.observed_on
		? `last observed ${source.observed_on}`
		: "with no observation date";
	const { title } = fact;
	switch (fact.focus) {
		case "lender":
			return `Does the lender still offer "${title}"${fact.loan_program ? ` for ${fact.loan_program}` : ""}? Compare ${name}, ${seen}, with the lender's current terms.`;
		case "market":
			return `Has the market figure "${title}" changed? Pull a fresh reading and compare it with ${name}, ${seen}.`;
		case "vendor":
			return `Does the vendor still work the way "${title}" says? Confirm it against ${name}, ${seen}.`;
		case "term":
			return `Does the term "${title}" still hold? Check ${name}, ${seen}, against what applies today.`;
		case "office":
			return `Does the office still follow "${title}"? Confirm ${name}, ${seen}, with Joe and Dell.`;
	}
}

function sourceKey(source: KnowledgeSource) {
	if (source.document_id)
		return { kind: "document", id: source.document_id } as const;
	if (source.activity_id)
		return { kind: "email", id: source.activity_id } as const;
	if (source.deal_id) return { kind: "deal", id: source.deal_id } as const;
	return { kind: "locator", id: source.locator ?? source.id } as const;
}

const newest = (dates: (string | null)[]) =>
	dates.reduce<string | null>(
		(latest, day) => (day && (!latest || day > latest) ? day : latest),
		null,
	);

type Due = {
	fact: Omit<KnowledgeRefreshFact, "question">;
	loan_program: string | null | undefined;
	sources: KnowledgeSource[];
};

function groupDueFacts(due: readonly Due[]) {
	const groups = new Map<string, KnowledgeRefreshGroup>();
	for (const { fact, loan_program, sources } of due)
		for (const source of sources) {
			const { kind, id } = sourceKey(source);
			const key = `${kind}:${id}`;
			const group = groups.get(key) ?? {
				source: {
					key,
					kind,
					locator: source.locator,
					observed_on: null,
				},
				facts: [],
			};
			group.source.observed_on = newest([
				group.source.observed_on,
				source.observed_on,
			]);
			group.facts.push({
				...fact,
				question: recheckQuestion(
					{ ...fact, loan_program },
					{ ...group.source, observed_on: source.observed_on },
				),
			});
			groups.set(key, group);
		}
	return [...groups.values()].sort((a, b) =>
		a.source.key.localeCompare(b.source.key),
	);
}

const sameKey = (a: KnowledgeRevisionKey, b: KnowledgeRevisionKey) =>
	a.item_id === b.item_id && a.version === b.version;

function pendingCorrections(db: Transaction<DB>, itemIds: string[]) {
	const pending = sql`
		select r.item_id, r.version, r.status, r.title,
			(select max(source.observed_on)::text from knowledge_source source
				where (source.item_id, source.version) = (r.item_id, r.version)) as source_observed_on
		from knowledge_revision r join knowledge_item i on i.id = r.item_id
		where r.status in ('draft', 'proposed') and i.kind <> 'lesson'
			and r.version = (select max(latest.version) from knowledge_revision latest where latest.item_id = r.item_id)`;
	return sql<
		KnowledgeRefreshCorrection & { target_item_id: string }
	>`select target.*, target.target_item_id from (
		select pending.*, pending.item_id as target_item_id from (${pending}) pending
		where pending.item_id = any(${itemIds}::uuid[])
		union all
		select pending.*, s.supersedes_item_id as target_item_id from (${pending}) pending
		join knowledge_supersession s on (s.item_id, s.version) = (pending.item_id, pending.version)
		where s.supersedes_item_id = any(${itemIds}::uuid[])
	) target order by target.item_id, target.version`
		.execute(db)
		.then(({ rows }) => rows);
}

async function readKnowledgeRefresh(
	db: Transaction<DB>,
): Promise<KnowledgeRefresh> {
	const rows = await staleRevisions(db)
		.selectAll("review")
		.select(
			sql<
				(KnowledgeRevisionKey & { title: string }) | null
			>`(select jsonb_build_object('item_id', newer.item_id, 'version', newer.version, 'title', newer.title)
				from knowledge_supersession s
				cross join lateral current_knowledge_revision(s.item_id) newer
				where s.supersedes_item_id = review.item_id and newer.version = s.version
				limit 1)`.as("superseded_by"),
		)
		.where("review.private", "=", false)
		.orderBy("due_on")
		.orderBy("item_id")
		.execute();
	if (!rows.length) return { groups: [], superseded: [] };
	const itemIds = [...new Set(rows.map((row) => row.item_id))];
	const [corrections, scoped] = await Promise.all([
		pendingCorrections(db, itemIds),
		sql<KnowledgeRevisionKey & { workflow_id: string; title: string }>`
			select s.item_id, s.version, s.workflow_id,
				(select r.title from knowledge_revision r where r.item_id = s.workflow_id
					order by r.version desc limit 1) as title
			from knowledge_scope s
			where s.item_id = any(${itemIds}::uuid[]) and s.workflow_id is not null`
			.execute(db)
			.then(({ rows }) => rows),
	]);
	const open = rows.filter((row) => !row.superseded_by);
	return {
		groups: groupDueFacts(
			open.map((row) => ({
				loan_program: row.loan_program,
				sources: row.sources,
				fact: {
					item_id: row.item_id,
					version: row.version,
					title: row.title,
					kind: row.kind,
					focus: recheckFocus(row),
					due_on: row.due_on,
					stale_reasons: row.stale_reasons,
					corrections: corrections
						.filter((fix) => fix.target_item_id === row.item_id)
						.map(({ target_item_id: _target, ...fix }) => fix),
					workflows: scoped
						.filter((scope) => sameKey(scope, row))
						.map(({ workflow_id, title }) => ({ workflow_id, title })),
				},
			})),
		),
		superseded: rows.flatMap(
			({ superseded_by, sources, item_id, version, title }) =>
				superseded_by
					? [
							{
								item_id,
								version,
								title,
								superseded_by,
								sources,
							} satisfies KnowledgeRefreshSuperseded,
						]
					: [],
		),
	};
}

const invalidManifest = new Refusal(400, "invalid_field_value", {
	fields: ["manifest"],
});

export const knowledgeRefresh = new Hono<DatabaseEnv & NextSaveEnv>()
	.get("/knowledge/refresh", async (c) => {
		const invalid = checkFields(new URL(c.req.url).searchParams, []);
		if (invalid) return refuse(c, invalid);
		return answerNextRead(c, "read-knowledge", readKnowledgeRefresh);
	})
	.post("/knowledge/manifest/rehearsal", async (c) => {
		const manifest = knowledgeManifest.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!manifest.success) return refuse(c, invalidManifest);
		return answerNextRead(c, "read-knowledge", (db) =>
			rehearseManifest(db, manifest.data),
		);
	})
	.post("/knowledge/manifest/drafts", (c) =>
		answerNextSave(
			c,
			"import-knowledge-manifest",
			({ idempotency_key, manifest }) => {
				const parsed = knowledgeManifest.safeParse(manifest);
				return typeof idempotency_key === "string" &&
					isUuid(idempotency_key) &&
					parsed.success
					? { idempotency_key, manifest: parsed.data }
					: invalidManifest;
			},
			(tx, { manifest }) => importManifest(tx, manifest),
			201,
			undefined,
			{ partnerReceipt: true },
		),
	);
