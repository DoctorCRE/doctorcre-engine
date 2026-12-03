import { readFile } from "node:fs/promises";
import pg from "pg";
import { z } from "zod";
import { isCalendarDate } from "../engine/calendar-date.ts";
import type { JsonObject } from "../engine/database.d.ts";
import { sortedHash } from "../engine/save.ts";
import { isUuid } from "../engine/uuid.ts";

const businessDate = z
	.string()
	.refine(
		(value) => isCalendarDate(value) && !value.startsWith("0000-"),
		"Expected a business date (YYYY-MM-DD)",
	);
const batchManifest = z.strictObject({
	approving_partner: z.string().regex(/^[a-z][a-z0-9_-]*$/),
	effective_on: businessDate,
	last_checked_on: businessDate,
	items: z
		.array(
			z.strictObject({
				item_id: z
					.string()
					.refine(isUuid)
					.transform((id) => id.toLowerCase()),
				version: z.number().int().positive(),
				expected_sha256: z.string().regex(/^[0-9a-f]{64}$/),
				decision: z.enum(["approve", "reference"]).optional(),
			}),
		)
		.min(1),
});
export type BatchApprovalManifest = z.input<typeof batchManifest>;

export async function canonicalRevisionSha256(
	db: Pick<pg.ClientBase, "query">,
	itemId: string,
	version: number,
) {
	const {
		rows: [row],
	} = await db.query<{ content: JsonObject }>(
		`select jsonb_build_object(
			'kind', i.kind, 'private_to_user_id', i.private_to_user_id,
			'title', r.title, 'notes', r.notes, 'measure', r.measure, 'unit', r.unit,
			'amount', r.amount::text, 'upper_amount', r.upper_amount::text,
			'denominator', r.denominator::text, 'denominator_unit', r.denominator_unit,
			'age_band', r.age_band, 'vendor_party_id', r.vendor_party_id, 'loan_program', r.loan_program,
			'expires_on', to_char(r.expires_on, 'YYYY-MM-DD'), 'gate_on', r.gate_on,
			'topics', array(select topic from next.knowledge_revision_topic
				where (item_id, version) = (r.item_id, r.version) order by topic collate "C"),
			'scopes', coalesce((select jsonb_agg(scope.content order by scope.content::text collate "C")
				from (
					select jsonb_build_object(
						'deal_kind', s.deal_kind, 'practice_type', s.practice_type, 'practice_stage', s.practice_stage,
						'market_id', s.market_id, 'market_city', s.market_city, 'client_party_id', s.client_party_id,
						'deal_id', s.deal_id, 'workflow_id', s.workflow_id, 'todo_key', s.todo_key,
						'phase', s.phase, 'concept', s.concept
					) as content from next.knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
				) scope), '[]'),
			'sources', coalesce((select jsonb_agg(source.content order by source.content::text collate "C")
				from (
					select jsonb_build_object(
						'locator', s.locator, 'observed_on', to_char(s.observed_on, 'YYYY-MM-DD'),
						'document_id', s.document_id, 'activity_id', s.activity_id, 'deal_id', s.deal_id
					) as content from next.knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version)
				) source), '[]'),
			'supersedes', array(select supersedes_item_id from next.knowledge_supersession
				where (item_id, version) = (r.item_id, r.version) order by supersedes_item_id)
		) as content from next.knowledge_revision r join next.knowledge_item i on i.id = r.item_id
		where (r.item_id, r.version) = ($1, $2::bigint)`,
		[itemId, version],
	);
	return row ? sortedHash(row.content) : undefined;
}

const verb = "batch-decide-knowledge-revision";

export async function approveKnowledgeBatch(
	connectionString: string,
	manifest: BatchApprovalManifest,
) {
	const { approving_partner, effective_on, last_checked_on, items } =
		batchManifest.parse(manifest);
	const db = new pg.Client({ connectionString });
	await db.connect();
	try {
		await db.query(
			"begin isolation level read committed; set local search_path = next, pg_temp",
		);
		const {
			rows: [partner],
		} = await db.query<{ id: string }>(
			"select id from app_user where slug = $1 and is_account_partner",
			[approving_partner],
		);
		if (!partner) throw new Error("Approving user is not an account partner");

		const { rows: locked } = await db.query<{
			item_id: string;
			version: number;
		}>(
			`select r.item_id, r.version from knowledge_revision r join knowledge_item i on i.id = r.item_id
			where (i.private_to_user_id is null or i.private_to_user_id = $1)
				and (r.item_id, r.version) in (
					select item_id, version from jsonb_to_recordset($2) as wanted(item_id uuid, version bigint)
				)
			order by r.item_id, r.version for update of r`,
			[partner.id, JSON.stringify(items)],
		);
		// Draft child writes take the item lock, independently of the revision lock.
		await db.query(
			"select id from knowledge_item where id = any($1::uuid[]) order by id for update",
			[locked.map(({ item_id }) => item_id)],
		);
		const revisions = new Set(
			locked.map(({ item_id, version }) => `${item_id}:${version}`),
		);
		// The owner reads every stored source, including evidence filtered by partner RLS.
		for (const { item_id, version, expected_sha256 } of items) {
			const actual_sha256 = revisions.has(`${item_id}:${version}`)
				? await canonicalRevisionSha256(db, item_id, version)
				: undefined;
			if (actual_sha256 !== expected_sha256) {
				throw new Error(
					`Knowledge SHA-256 mismatch (item_id=${item_id}, version=${version}, expected_sha256=${expected_sha256}, actual_sha256=${actual_sha256 ?? "unavailable"})`,
				);
			}
		}

		await db.query("set local role engine");
		await db.query(
			"select set_config('engine.user_id', $1, true), set_config('engine.job', '', true)",
			[partner.id],
		);
		let decided = 0;
		for (const { item_id, version, expected_sha256, decision } of items) {
			const {
				rows: [revision],
			} = await db.query<{
				kind: string;
				status: string;
				effective_on: string | null;
				last_checked_on: string | null;
			}>(
				`select i.kind, r.status, to_char(r.effective_on, 'YYYY-MM-DD') as effective_on,
					to_char(r.last_checked_on, 'YYYY-MM-DD') as last_checked_on
				from knowledge_revision r join knowledge_item i on i.id = r.item_id
				where (r.item_id, r.version) = ($1, $2)`,
				[item_id, version],
			);
			if (!revision)
				throw new Error(
					`Knowledge revision unavailable (${item_id}, ${version})`,
				);
			const action =
				decision ?? (revision.kind === "lesson" ? "reference" : "approve");
			const target = action === "reference" ? "reference" : "approved";
			if (
				(target === "reference" &&
					revision.kind === "lesson" &&
					revision.status === target) ||
				(target === "approved" &&
					revision.status === target &&
					revision.effective_on === effective_on &&
					revision.last_checked_on === last_checked_on)
			)
				continue;

			if (action === "approve" && revision.status === "draft") {
				await db.query(
					"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
					[item_id, version],
				);
			}
			const effective = action === "approve" ? effective_on : null;
			const checked = action === "approve" ? last_checked_on : null;
			await db.query(
				"select decide_knowledge_revision($1, $2, $3, $4, $5, $6)",
				[
					item_id,
					version,
					action === "approve" ? "proposed" : "draft",
					target,
					effective,
					checked,
				],
			);
			const answer = { item_id, version, status: target };
			const hash = sortedHash({
				verb,
				approver: partner.id,
				...answer,
				expected_sha256,
				effective_on: effective,
				last_checked_on: checked,
			});
			await db.query(
				`insert into save_receipt (idempotency_key, verb, request_hash, answer, knowledge_item_id, knowledge_user_id)
				values ($1, $2, $3, $4, $5, $6)`,
				[hash.slice(0, 32), verb, hash, answer, item_id, partner.id],
			);
			decided++;
		}
		await db.query("commit");
		return {
			decided,
			already_decided: items.length - decided,
			approver: partner.id,
		};
	} catch (error) {
		await db.query("rollback");
		throw error;
	} finally {
		await db.end();
	}
}

if (import.meta.main) {
	const file = process.argv[2];
	const connectionString = process.env.DATABASE_URL;
	if (!file || !connectionString || process.argv.length !== 3) {
		console.error(
			"Usage: DATABASE_URL=... node scripts/approve-knowledge-batch.ts <manifest.json>",
		);
		process.exitCode = 2;
	} else {
		try {
			const input: unknown = JSON.parse(await readFile(file, "utf8"));
			const result = await approveKnowledgeBatch(
				connectionString,
				batchManifest.parse(input),
			);
			console.log(JSON.stringify(result));
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
			process.exitCode = 1;
		}
	}
}
