import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../../engine/next-database.d.ts";

export const uuid = z.uuid().transform((id) => id.toLowerCase());
export const day = z.iso.date();
export const sourceKey = z.string().regex(/^\S+$/);
const sourceSchema = z.strictObject({
	kind: sourceKey,
	record: sourceKey,
	revision: sourceKey,
});

type Source = z.infer<typeof sourceSchema>;
type Value = z.infer<ReturnType<typeof z.json>>;
type Row = Record<string, Value>;
type Table = keyof Pick<
	DB,
	| "deal_plan_date"
	| "deal_todo_progress"
	| "next_step"
	| "deal_property"
	| "deal_party"
	| "party_link"
	| "document"
	| "lease"
	| "lease_version"
	| "lease_suite"
	| "lease_option"
	| "critical_date"
	| "commission"
	| "commission_payment"
	| "invoice_email"
	| "space_need"
	| "tour_plan"
	| "tour_stop"
>;
type State =
	| "insert"
	| "already_present"
	| "protected"
	| "unresolved"
	| "out_of_scope";
export type Cohort = "local" | "national";
type Refusal = { state: "protected" | "unresolved"; reason: string };

type Target = { table: Table; key: Row };
type Check = (tx: Transaction<DB>) => Promise<Refusal | undefined>;
export type Candidate = Target & {
	deal: string;
	source: Source;
	after: Row;
	vacancy: string | null;
	atomic?: string;
	aliases?: Source[];
	slots?: Row[];
	dependencies?: Target[];
	check?: Check;
};
type Cursor = { lastAudit: string; cohort: Cohort | null };
export type Decision = Omit<Candidate, "check"> & {
	id: string;
	state: State;
	reason: string;
	before: Row | null;
	lastAudit: string;
	cohort: Cohort | null;
	owner: "operator" | "partner" | null;
};
type History = {
	id: string;
	action: string;
	exact: boolean;
	transaction: string | null;
	partner: boolean;
	job: string | null;
};

export function digest(value: string | Uint8Array) {
	return createHash("sha256").update(value).digest("hex");
}

function canonicalUuid(value: string) {
	const parsed = uuid.safeParse(value);
	return parsed.success ? parsed.data : value;
}

function encode(segment: string) {
	return encodeURIComponent(canonicalUuid(segment)).replace(
		/[!'()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

export function candidateIdentity(table: Table, source: Source) {
	return `urn:doctorcre:deal-hydration:v1/${[table, source.kind, source.record].map(encode).join("/")}`;
}

export function hydrationUuid(table: Table, source: Source) {
	const namespace = Buffer.from("6ba7b8119dad11d180b400c04fd4308c8", "hex");
	const hash = createHash("sha1")
		.update(namespace)
		.update(candidateIdentity(table, source))
		.digest("hex");
	const variant = ((Number.parseInt(hash[16] ?? "0", 16) & 3) | 8).toString(16);
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function targetIdentity({ table, key }: Target) {
	return JSON.stringify([
		table,
		Object.entries(key).sort(([a], [b]) => a.localeCompare(b)),
	]);
}

export async function resolveOutsideId(
	tx: Transaction<DB>,
	input: {
		source: string;
		value: string;
		kind: "deal_id" | "party_id" | "email_activity_id";
		preserved: string | null;
	},
) {
	const row = await tx
		.selectFrom("outside_id")
		.select(input.kind)
		.where("source", "=", input.source)
		.where("value", "=", input.value)
		.executeTakeFirst();
	const mapped = row?.[input.kind];
	if (row && (!mapped || (input.preserved && mapped !== input.preserved)))
		return null;
	return mapped ?? input.preserved;
}

function columnsMatch(json: ReturnType<typeof sql>, match: Row) {
	return sql<boolean>`${json} @> ${JSON.stringify(match)}::jsonb`;
}

async function inspect(tx: Transaction<DB>, candidate: Candidate) {
	const { table, key, after, slots = [key] } = candidate;
	const target = sql.table(`next.${table}`);
	const exact = columnsMatch(sql`to_jsonb(t)`, key);
	const fields = Object.keys(after);
	const current = await sql<{
		exact: boolean;
		before: Row;
		equal: boolean;
		partner: boolean;
	}>`
		select ${exact} as exact, (select jsonb_object_agg(k, to_jsonb(t) -> k)
			from unnest(${fields}::text[]) as k) as before,
			${sql.join(
				fields.map(
					(field) =>
						sql`to_jsonb(t) -> ${field}::text is not distinct from proposed.row -> ${field}::text`,
				),
				sql` and `,
			)} as equal,
			(t.changed_by_user_id is not null or t.changed_for_user_id is not null) as partner
		from ${target} as t
		cross join lateral (select to_jsonb(jsonb_populate_record(null::${target}, ${JSON.stringify(after)}::jsonb)) as row) proposed
		where ${exact} or (${sql.join(
			slots.map((slot) => columnsMatch(sql`to_jsonb(t)`, slot)),
			sql` or `,
		)})
	`.execute(tx);
	const history = await sql<History>`
		with matching as (
			select distinct record from next.change
			where table_name = ${table} and (record = ${JSON.stringify(key)}::jsonb or
				${sql.join(
					slots.flatMap((slot) => [
						columnsMatch(sql`record || old_value`, slot),
						columnsMatch(sql`record || new_value`, slot),
						columnsMatch(sql`record`, slot),
					]),
					sql` or `,
				)})
		)
		select c.id::text, c.action, c.record = ${JSON.stringify(key)}::jsonb as exact,
			(c.changed_by_user_id is not null or c.changed_for_user_id is not null or c.merge_of is not null) as partner,
			c.changed_by_job as job, c.saved_in::text as transaction
		from next.change c join matching m using (record)
		where c.table_name = ${table}
		order by c.id desc
	`.execute(tx);
	return {
		current: current.rows.find((row) => row.exact),
		other: current.rows.some((row) => !row.exact),
		history: history.rows,
	};
}

export async function compareCandidate(
	tx: Transaction<DB>,
	candidate: Candidate,
	cohort: Cohort | null,
	collision = false,
): Promise<Decision> {
	const { check, ...record } = candidate;
	const id = candidateIdentity(candidate.table, candidate.source);
	const decision = (
		state: State,
		reason: string,
		before: Row | null = null,
		lastAudit = "0",
	): Decision => ({
		...record,
		id,
		cohort,
		before,
		lastAudit,
		state,
		reason,
		owner:
			state === "protected"
				? "partner"
				: state === "unresolved"
					? "operator"
					: null,
	});
	if (!cohort)
		return decision(
			"out_of_scope",
			"deal is outside the reviewed active cohort",
		);
	if (collision)
		return decision(
			"unresolved",
			"competing candidate identity or business slot",
		);

	const { current, other, history } = await inspect(tx, candidate);
	const lastAudit = history[0]?.id ?? "0";
	const priorDecision = history.some(
		(event) => event.partner && event.action !== "insert",
	);
	const priorRemoval = history.some(
		(event) => event.action === "delete" || event.action === "erase",
	);
	const refusal = await check?.(tx);
	if (refusal)
		return decision(
			refusal.state,
			refusal.reason,
			current?.before ?? null,
			lastAudit,
		);
	if (current?.equal && !other)
		return decision(
			"already_present",
			"exact saved values",
			current.before,
			lastAudit,
		);
	if (current) {
		const protectedRow =
			current.partner || history.some((event) => event.exact && event.partner);
		return decision(
			protectedRow ? "protected" : "unresolved",
			"existing target differs",
			current.before,
			lastAudit,
		);
	}
	if (priorDecision || priorRemoval)
		return decision(
			"protected",
			"prior decision in this slot",
			null,
			lastAudit,
		);
	if (other)
		return decision(
			"unresolved",
			"separate row occupies this slot",
			null,
			lastAudit,
		);
	if (!candidate.vacancy)
		return decision(
			"unresolved",
			"vacancy has no independent evidence",
			null,
			lastAudit,
		);
	return decision("insert", "reviewed missing fact", null, lastAudit);
}

export async function targetExists(tx: Transaction<DB>, target: Target) {
	const result = await sql`select from ${sql.table(`next.${target.table}`)} as t
		where ${columnsMatch(sql`to_jsonb(t)`, target.key)}`.execute(tx);
	return result.rows.length > 0;
}

export async function insertCandidate(
	tx: Transaction<DB>,
	candidate: Candidate,
) {
	const target = sql.table(`next.${candidate.table}`);
	const columns = sql.join(
		Object.keys(candidate.after).map((name) => sql.ref(name)),
	);
	await sql`insert into ${target} (${columns})
		select ${columns} from jsonb_populate_record(null::${target}, ${JSON.stringify(candidate.after)}::jsonb)`.execute(
		tx,
	);
}

export async function committedAfter(
	tx: Transaction<DB>,
	candidate: Candidate,
	previous: Cursor,
) {
	const { current, history } = await inspect(tx, candidate);
	const exact = history.filter(
		(event) => event.exact && BigInt(event.id) > BigInt(previous.lastAudit),
	);
	const inserted = exact.find((event) => event.action === "insert");
	return (
		current?.equal === true &&
		inserted?.transaction != null &&
		exact.every(
			(event) =>
				event.job === "old_system" &&
				event.transaction === inserted.transaction,
		)
	);
}

export function survivor<T extends { id: string; merged_into?: string | null }>(
	id: string,
	nodes: Map<string, T>,
) {
	const seen = new Set<string>();
	let next = nodes.get(id);
	while (next?.merged_into) {
		if (seen.has(next.id)) return null;
		seen.add(next.id);
		next = nodes.get(next.merged_into);
	}
	return next ?? null;
}

export function applyConstraint(error: unknown) {
	if (
		!(error instanceof Error) ||
		!("code" in error) ||
		typeof error.code !== "string" ||
		!error.code.startsWith("23")
	)
		return null;
	return "constraint" in error && typeof error.constraint === "string"
		? error.constraint
		: "integrity_constraint";
}

export const reviewedFact = {
	deal: uuid,
	source: sourceSchema,
	vacancy: z.string().trim().min(1).nullable(),
};
