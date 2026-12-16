import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	guidanceEntry,
	platform,
	scopeKnowledgeForSlot,
} from "../../shared/marketing-guidance.ts";
import type { DB } from "../next-database.d.ts";
import { readBrainEvidence } from "./brain-plan.ts";

export const guidanceQuery = z.union([
	z.strictObject({ post_id: z.uuid() }),
	z.strictObject({
		account: z.uuid(),
		owner: z.string().trim().min(1),
		platform,
		format: z.enum(["text", "photo", "photo_set", "document", "video"]),
	}),
]);

type Target = {
	account: string;
	format: string;
	owner?: string;
	platform?: string;
};

export async function accountGuidance(db: Transaction<DB>, target: Target) {
	const {
		rows: [row],
	} = await sql<{
		account: string;
		owner: string;
		shared: boolean;
		platform: string;
		entries: unknown;
	}>`
		select a.id as account, a.owner_party_id as owner, p.kind = 'company' as shared, a.platform,
			marketing_guidance(a.id) as entries
		from social_account a join party p on p.id = a.owner_party_id
		where a.id = ${target.account}
			${
				target.owner
					? sql`and exists (select from app_user u where u.slug = ${target.owner}
				and u.is_account_partner and (u.id = a.owner_party_id or p.kind = 'company'))`
					: sql``
			}
	`.execute(db);
	if (!row || (target.platform && row.platform !== target.platform))
		return null;
	const entries = scopeKnowledgeForSlot(
		z.array(guidanceEntry).parse(row.entries),
		{
			platform: platform.parse(row.platform),
			job: "organic",
			hasMedia: target.format !== "text",
		},
	);
	const hash = createHash("sha256")
		.update(
			JSON.stringify([
				row.account,
				row.owner,
				row.platform,
				target.format,
				entries,
			]),
		)
		.digest("hex");
	return { shared: row.shared, entries, hash };
}

export function matchesGuidance(
	current: { hash: string; entries: unknown[] },
	supplied?: string,
) {
	return (
		supplied === current.hash ||
		(supplied === undefined && current.entries.length === 0)
	);
}

export function planGuidanceHash(
	accountHash: string,
	evidence: { key: string; version: number }[],
) {
	const revisions = evidence
		.toSorted(({ key: left }, { key: right }) => left.localeCompare(right))
		.map(({ key, version }) => [key, version]);
	return createHash("sha256")
		.update(JSON.stringify(["weekly-content-plan", accountHash, revisions]))
		.digest("hex");
}

export async function postGuidance(db: Transaction<DB>, id: string) {
	const post = await db
		.selectFrom("post")
		.select([
			"social_account_id as account",
			"format",
			"guidance_hash",
			"idea_id",
			sql<string>`date_trunc('week', scheduled_at at time zone 'America/Chicago')::date::text`.as(
				"week",
			),
		])
		.where("id", "=", id)
		.executeTakeFirst();
	if (!post) return null;
	const current = await accountGuidance(db, post);
	if (!current) return null;
	const sources = post.idea_id
		? await db
				.selectFrom("idea_source")
				.select((eb) => eb.ref("item_id").$notNull().as("item_id"))
				.where("idea_id", "=", post.idea_id)
				.where("item_id", "is not", null)
				.execute()
		: [];
	if (post.guidance_hash && post.guidance_hash !== current.hash) {
		if (!sources.length) return null;
		const { evidence } = await readBrainEvidence(
			db,
			post.week,
			sources.map(({ item_id }) => item_id),
		);
		if (evidence.length !== sources.length) return null;
		const hash = planGuidanceHash(current.hash, evidence);
		return hash === post.guidance_hash ? { ...current, hash } : null;
	}
	const approved = new Set(current.entries.map(({ item_id }) => item_id));
	return sources.every(({ item_id }) => approved.has(item_id)) ? current : null;
}
