import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	WEEKLY_EXCERPT_UNRESOLVED,
	WEEKLY_INPUT_FINISHED,
	type WeeklyInputProgress,
	type WeeklyPreparedCopy,
} from "../../shared/weekly-call-wire.ts";
import { Refusal } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import type { DatabaseEnv } from "../reader.ts";
import { SaveRefusal } from "../save.ts";
import {
	type Comparison,
	type Evidence,
	readDealEvidence,
	type SourceRef,
} from "./evidence.ts";
import { announceCall, type WeeklyLiveEnv } from "./live.ts";
import {
	type Basis,
	confirmable,
	type Fact,
	project,
	structuredFacts,
	type VerifiedPacket,
	weeklyFact,
} from "./projection.ts";
import { type Reader, readOwner, readReaders } from "./readers.ts";
import { readRoster } from "./roster.ts";
import { readInputProgress } from "./snapshot.ts";

type Call = {
	id: string;
	week_of: string;
	window_start: string;
	cutoff: string;
	revision: number;
	prepared_revision: number | null;
};

const conflict = (extra: Record<string, unknown>) =>
	new SaveRefusal(new Refusal(409, "version_conflict", extra));

async function lockCall(tx: Transaction<DB>, id: string) {
	const { rows } = await sql<Call>`
		select id, week_of::text, to_jsonb(window_start)#>>'{}' as window_start,
			to_jsonb(ended_at)#>>'{}' as cutoff, revision, prepared_revision
		from weekly_call where id = ${id} and ended_at is not null for update
	`.execute(tx);
	return rows[0];
}

async function actingPartner(tx: Transaction<DB>) {
	const { id } = await tx
		.selectNoFrom(sql<string | null>`knowledge_partner()`.as("id"))
		.executeTakeFirstOrThrow();
	if (!id) throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return id;
}

// The call's roster, with each deal's owner while that owner is still an account partner.
async function readOwnedRoster(tx: Transaction<DB>) {
	const roster = await readRoster(tx);
	if (!roster.length) return [];
	const { rows } = await sql<{ deal_id: string; owner: string | null }>`
		select d.id as deal_id, case when u.is_account_partner then u.id end as owner
		from deal d join app_user u on u.id = d.owner_user_id
		where d.id = any(${roster.map(({ deal_id }) => deal_id)}::uuid[])
		order by d.id
	`.execute(tx);
	return rows;
}

const sorted = (refs: readonly SourceRef[]) =>
	refs.toSorted(
		(a, b) =>
			a.kind.localeCompare(b.kind) ||
			a.id.localeCompare(b.id) ||
			a.revision.localeCompare(b.revision),
	);
const sameSet = (a: readonly SourceRef[], b: readonly SourceRef[]) =>
	JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

type Coverage = {
	deal_id: string;
	evidence_revision: number;
	state: "changed" | "quiet" | "check_sources" | "unavailable";
	changes: number;
};

function coverageOf(
	deal_id: string,
	evidence_revision: number,
	shared: Comparison,
): Coverage {
	const changes = shared.evidence.filter(
		({ state }) => state !== "current",
	).length;
	return {
		deal_id,
		evidence_revision,
		state: !shared.complete ? "check_sources" : changes ? "changed" : "quiet",
		changes,
	};
}

// Shared coverage never sees private evidence, so its revision moves only with shared sources.
async function saveShared(
	tx: Transaction<DB>,
	call_id: string,
	deal_id: string,
	pinned: SourceRef[],
) {
	const sources = JSON.stringify(sorted(pinned));
	const current = await tx
		.selectFrom("weekly_call_deal")
		.select(["evidence_revision", "sources"])
		.where("call_id", "=", call_id)
		.where("deal_id", "=", deal_id)
		.$narrowType<{ sources: SourceRef[] }>()
		.forUpdate()
		.executeTakeFirst();
	if (!current) {
		await tx
			.insertInto("weekly_call_deal")
			.values({ call_id, deal_id, sources })
			.execute();
		return { revision: 1, changed: true };
	}
	if (sameSet(current.sources, pinned))
		return { revision: current.evidence_revision, changed: false };
	const revision = current.evidence_revision + 1;
	await tx
		.updateTable("weekly_call_deal")
		.set({ sources, evidence_revision: revision })
		.where("call_id", "=", call_id)
		.where("deal_id", "=", deal_id)
		.execute();
	return { revision, changed: true };
}

// Kept even with zero readers, so a later call compares against it.
async function savePrivate(
	tx: Transaction<DB>,
	call_id: string,
	deal_id: string,
	owner_user_id: string,
	pinned: SourceRef[],
) {
	const sources = JSON.stringify(sorted(pinned));
	const current = await tx
		.selectFrom("weekly_call_deal_owner")
		.select(["evidence_revision", "sources"])
		.where("call_id", "=", call_id)
		.where("deal_id", "=", deal_id)
		.where("owner_user_id", "=", owner_user_id)
		.$narrowType<{ sources: SourceRef[] }>()
		.forUpdate()
		.executeTakeFirst();
	if (!current)
		await tx
			.insertInto("weekly_call_deal_owner")
			.values({ call_id, deal_id, owner_user_id, sources })
			.execute();
	else if (!sameSet(current.sources, pinned))
		await tx
			.updateTable("weekly_call_deal_owner")
			.set({ sources, evidence_revision: current.evidence_revision + 1 })
			.where("call_id", "=", call_id)
			.where("deal_id", "=", deal_id)
			.where("owner_user_id", "=", owner_user_id)
			.execute();
}

type Packet = { reader: Reader; packet: ReturnType<typeof project> };
type OwnerDeal = {
	deal_id: string;
	shared: Comparison;
	private: Comparison;
	evidence: Evidence[];
	held: Awaited<ReturnType<typeof readReaders>>["refused"];
	packets: Packet[];
};

// The owner's private preparation for one deal: both evidence sets, each
// eligible reader and an independent packet per reader.
async function prepareOwnerDeal(
	tx: Transaction<DB>,
	call: Call,
	owner: string,
	deal_id: string,
	confirmed: readonly Fact[],
	unsupported: "refuse" | "drop",
): Promise<OwnerDeal> {
	const read = await readDealEvidence(tx, {
		call_id: call.id,
		deal_id,
		viewer: owner,
		window_start: call.window_start,
		cutoff: call.cutoff,
		week_of: call.week_of,
	});
	const evidence = [...read.shared.evidence, ...read.private.evidence];
	const supported = confirmed.filter((fact) => confirmable(fact, evidence));
	const stale = confirmed.find((fact) => !supported.includes(fact));
	if (stale && unsupported === "refuse")
		throw conflict({
			reason: "fact_source_changed",
			deal_id,
			source: stale.source,
		});
	const { readers, refused, memberships } = await readReaders(
		tx,
		owner,
		deal_id,
	);
	const facts = [...structuredFacts(evidence, memberships), ...supported];
	const basis: Basis & { complete: boolean } = {
		call_id: call.id,
		cutoff: call.cutoff,
		deal_id,
		owner,
		evidence,
		complete: read.shared.complete && read.private.complete,
	};
	return {
		deal_id,
		shared: read.shared,
		private: read.private,
		evidence,
		held: refused,
		packets: readers.map((reader) => ({
			reader,
			packet: project(basis, reader, facts),
		})),
	};
}

type CurrentCopy = {
	id: string;
	contact_id: string;
	revision: number;
	turn_id: string | null;
};

const factSources = (facts: readonly Fact[]) => {
	const seen = new Map(
		facts.map(({ source }) => [`${source.kind}:${source.id}`, source]),
	);
	return JSON.stringify(sorted([...seen.values()]));
};

const copyRef = z.strictObject({
	update_id: z.uuid(),
	contact_id: z.guid(),
	revision: z.int().positive(),
	turn_id: z.uuid().nullable(),
	state: z.enum(["current", "stale"]),
}) satisfies z.ZodType<WeeklyPreparedCopy>;
type CopyRef = z.infer<typeof copyRef>;

// One current copy per reader. A drafted copy is never silently replaced: a
// changed basis marks it stale for the owner to check.
async function saveCopies(
	tx: Transaction<DB>,
	call: Call,
	owner: string,
	{ deal_id, packets }: OwnerDeal,
): Promise<CopyRef[]> {
	const current = await tx
		.selectFrom("weekly_update")
		.select(["id", "contact_id", "basis_digest", "revision", "turn_id"])
		.where("call_id", "=", call.id)
		.where("deal_id", "=", deal_id)
		.where("owner_user_id", "=", owner)
		.where("retired_at", "is", null)
		.forUpdate()
		.execute();
	const byContact = new Map(current.map((copy) => [copy.contact_id, copy]));
	const refs: CopyRef[] = [];
	const retired: string[] = [];
	const fresh: { reader: Reader; basis: string; evidence: string }[] = [];
	for (const { reader, packet } of packets) {
		if (packet.state !== "verified") continue;
		const existing = byContact.get(reader.contact_id);
		byContact.delete(reader.contact_id);
		if (existing?.basis_digest === packet.basis) {
			refs.push({ ...refOf(existing), state: "current" });
			continue;
		}
		if (existing?.turn_id) {
			refs.push({ ...refOf(existing), state: "stale" });
			continue;
		}
		if (existing) retired.push(existing.id);
		fresh.push({
			reader,
			basis: packet.basis,
			evidence: factSources(packet.facts),
		});
	}
	for (const leftover of byContact.values()) {
		if (leftover.turn_id) refs.push({ ...refOf(leftover), state: "stale" });
		else retired.push(leftover.id);
	}
	if (retired.length)
		await tx
			.updateTable("weekly_update")
			.set({ retired_at: sql`now()` })
			.where("id", "in", retired)
			.execute();
	if (!fresh.length) return refs;
	const latest = new Map(
		(
			await tx
				.selectFrom("weekly_update")
				.select(({ fn }) => ["contact_id", fn.max("revision").as("max")])
				.where("call_id", "=", call.id)
				.where("deal_id", "=", deal_id)
				.where(
					"contact_id",
					"in",
					fresh.map(({ reader }) => reader.contact_id),
				)
				.groupBy("contact_id")
				.execute()
		).map(({ contact_id, max }) => [contact_id, max]),
	);
	const added = await tx
		.insertInto("weekly_update")
		.values(
			fresh.map(({ reader, basis, evidence }) => ({
				call_id: call.id,
				deal_id,
				owner_user_id: owner,
				audience: reader.audience,
				party_id: reader.party_id,
				role: reader.role,
				contact_id: reader.contact_id,
				address: reader.address,
				evidence,
				basis_digest: basis,
				revision: (latest.get(reader.contact_id) ?? 0) + 1,
			})),
		)
		.returning(["id", "contact_id", "revision"])
		.execute();
	for (const copy of added)
		refs.push({ ...refOf({ ...copy, turn_id: null }), state: "current" });
	return refs;
}

const refOf = (copy: CurrentCopy) => ({
	update_id: copy.id,
	contact_id: copy.contact_id,
	revision: copy.revision,
	turn_id: copy.turn_id,
});

const prepareRequest = z.strictObject({
	idempotency_key: z.uuid(),
	revision: z.int().positive(),
	facts: z
		.array(
			z.strictObject({
				deal_id: z.uuid(),
				facts: z.array(weeklyFact).min(1).max(64),
			}),
		)
		.max(500)
		.refine(
			(list) =>
				new Set(list.map(({ deal_id }) => deal_id)).size === list.length,
		),
});
type PrepareRequest = z.infer<typeof prepareRequest> & { call_id: string };

const finished = (progress: WeeklyInputProgress) =>
	WEEKLY_INPUT_FINISHED.some((state) => state === progress);

// Each input must finish or be excluded, and each excerpt filed or excluded, before the week seals.
async function refuseUnresolvedInputs(tx: Transaction<DB>, call_id: string) {
	const inputs = await readInputProgress(tx, call_id, new Date().toISOString());
	if (inputs.some(({ progress }) => !finished(progress)))
		throw conflict({ reason: "inputs_pending" });
	const unresolved = await tx
		.selectFrom("weekly_call_excerpt")
		.select("id")
		.where("call_id", "=", call_id)
		.where("status", "in", WEEKLY_EXCERPT_UNRESOLVED)
		.executeTakeFirst();
	if (unresolved) throw conflict({ reason: "excerpts_unresolved" });
}

const confirmedFor = (request: PrepareRequest, deal_id: string) =>
	request.facts.find((entry) => entry.deal_id === deal_id)?.facts ?? [];

// Seals the week's evidence, writes shared coverage for every active deal and
// the acting owner's own preparation. Returns only opaque references.
async function prepareWeek(tx: Transaction<DB>, request: PrepareRequest) {
	const owner = await actingPartner(tx);
	const call = await lockCall(tx, request.call_id);
	if (!call) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (call.revision !== request.revision)
		throw conflict({ current_revision: call.revision });
	await refuseUnresolvedInputs(tx, call.id);
	const roster = await readOwnedRoster(tx);
	const owners = new Map(roster.map(({ deal_id, owner }) => [deal_id, owner]));
	const foreign = request.facts.find(
		({ deal_id }) => owners.get(deal_id) !== owner,
	);
	if (foreign)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: ["facts"] }),
		);

	const coverage: (Coverage & { needs_owner: boolean })[] = [];
	const preparation: JsonObject[] = [];
	let sharedChanged = false;
	for (const { deal_id, owner: dealOwner } of roster) {
		const prepared =
			dealOwner === owner
				? await prepareOwnerDeal(
						tx,
						call,
						owner,
						deal_id,
						confirmedFor(request, deal_id),
						"refuse",
					)
				: undefined;
		const shared =
			prepared?.shared ??
			(
				await readDealEvidence(tx, {
					call_id: call.id,
					deal_id,
					viewer: owner,
					window_start: call.window_start,
					cutoff: call.cutoff,
					week_of: call.week_of,
				})
			).shared;
		const saved = await saveShared(tx, call.id, deal_id, shared.pinned);
		sharedChanged ||= saved.changed;
		coverage.push({
			...coverageOf(deal_id, saved.revision, shared),
			needs_owner: dealOwner === null,
		});
		if (!prepared) continue;
		await savePrivate(tx, call.id, deal_id, owner, prepared.private.pinned);
		const copies = await saveCopies(tx, call, owner, prepared);
		preparation.push({
			deal_id,
			complete: prepared.shared.complete && prepared.private.complete,
			evidence: prepared.evidence.map(({ source, state }) => ({
				...source,
				state,
			})),
			held: prepared.held,
			blocked: prepared.packets.flatMap(({ reader, packet }) =>
				packet.state === "blocked"
					? [{ contact_id: reader.contact_id, reason: packet.reason }]
					: [],
			),
			copies,
		});
	}
	const covered = new Set(owners.keys());
	const removed = await tx
		.selectFrom("weekly_call_deal")
		.select(["deal_id", "evidence_revision"])
		.where("call_id", "=", call.id)
		.orderBy("deal_id")
		.execute();
	for (const { deal_id, evidence_revision } of removed)
		if (!covered.has(deal_id))
			coverage.push({
				deal_id,
				evidence_revision,
				state: "unavailable",
				changes: 0,
				needs_owner: false,
			});

	let revision = call.revision;
	if (sharedChanged || call.prepared_revision !== call.revision) {
		revision += 1;
		await tx
			.updateTable("weekly_call")
			.set({ revision, prepared_revision: revision })
			.where("id", "=", call.id)
			.execute();
	}
	return { call_id: call.id, revision, coverage, preparation };
}

export type PreparedCopy =
	| {
			state: "current";
			reader: Reader;
			packet: VerifiedPacket;
	  }
	| { state: "stale" };

// A fresh projection under lock for one stored copy. Composition, edits,
// approval and release use it; any change since preparation makes it stale.
export async function checkPreparedCopy(
	tx: Transaction<DB>,
	update_id: string,
	facts: readonly Fact[],
): Promise<PreparedCopy> {
	const owner = await actingPartner(tx);
	const copy = await tx
		.selectFrom("weekly_update")
		.select([
			"call_id",
			"deal_id",
			"party_id",
			"role",
			"contact_id",
			"address",
			"basis_digest",
		])
		.where("id", "=", update_id)
		.where("owner_user_id", "=", owner)
		.where("retired_at", "is", null)
		.forUpdate()
		.executeTakeFirst();
	const call = copy && (await lockCall(tx, copy.call_id));
	if (
		!copy ||
		!call ||
		(await readOwner(tx, copy.deal_id)) !== owner ||
		// A deal parked, closed or lost after the wrap takes no new mail.
		(await readRoster(tx, copy.deal_id)).length === 0
	)
		return { state: "stale" };
	const prepared = await prepareOwnerDeal(
		tx,
		call,
		owner,
		copy.deal_id,
		facts,
		"drop",
	);
	const match = prepared.packets.find(
		({ reader }) =>
			reader.contact_id === copy.contact_id &&
			reader.party_id === copy.party_id &&
			reader.role === copy.role &&
			reader.address === copy.address,
	);
	if (
		match?.packet.state !== "verified" ||
		match.packet.basis !== copy.basis_digest
	)
		return { state: "stale" };
	return { state: "current", reader: match.reader, packet: match.packet };
}

// The owner's packets for the copies a preparation returned, recomputed so
// receipts keep only references.
async function withPackets(
	tx: Transaction<DB>,
	request: PrepareRequest,
	result: JsonObject,
) {
	const deals: JsonObject[] = [];
	for (const deal of z
		.array(z.record(z.string(), z.json()))
		.parse(result.preparation)) {
		const deal_id = z.uuid().parse(deal.deal_id);
		const copies: JsonObject[] = [];
		for (const copy of z.array(copyRef).parse(deal.copies)) {
			const checked =
				copy.state === "current"
					? await checkPreparedCopy(
							tx,
							copy.update_id,
							confirmedFor(request, deal_id),
						)
					: undefined;
			copies.push(
				checked?.state === "current"
					? { ...copy, packet: checked.packet }
					: copy,
			);
		}
		deals.push({ ...deal, copies });
	}
	return { ...result, preparation: deals };
}

export const weeklyPrepare = new Hono<
	DatabaseEnv & NextSaveEnv & WeeklyLiveEnv
>().post("/weekly-calls/:id/prepare", async (c) =>
	announceCall(
		c.env,
		await answerNextSave(
			c,
			"prepare-weekly-call",
			(body) => {
				const call_id = z.uuid().safeParse(c.req.param("id"));
				const parsed = prepareRequest.safeParse(body);
				if (!call_id.success || !parsed.success)
					return new Refusal(400, "invalid_field_value", {
						fields: call_id.success ? ["body"] : ["id"],
					});
				return { ...parsed.data, call_id: call_id.data };
			},
			prepareWeek,
			200,
			(request) => request,
			{ partnerReceipt: true },
			withPackets,
		),
		c.req.param("id").toLowerCase(),
	),
);
