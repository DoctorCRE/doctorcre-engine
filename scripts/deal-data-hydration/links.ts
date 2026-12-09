import type { Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../../engine/next-database.d.ts";
import {
	type Candidate,
	day,
	resolveOutsideId,
	reviewedFact,
	sourceKey,
	survivor,
	uuid,
} from "./reconcile.ts";

const building = z.strictObject({ id: uuid, merged_into: uuid.nullable() });
const fact = z.discriminatedUnion("kind", [
	z.strictObject({
		...reviewedFact,
		kind: z.literal("property_link"),
		legacyDeal: uuid,
		premises: uuid,
		space: uuid,
		buildings: z.array(building).nonempty(),
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("participant"),
		oldParty: uuid,
		role: sourceKey,
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("relationship"),
		id: uuid,
		relationship: z.enum(["knows", "can_introduce"]),
		oldParty: uuid,
		oldOtherParty: uuid,
		participantRole: sourceKey,
		approved: z.string().trim().min(1).nullable(),
		startedOn: day.nullable(),
		endedOn: day.nullable(),
		note: z.string().trim().min(1).nullable(),
	}),
]);

async function party(tx: Transaction<DB>, oldParty: string) {
	const mapped = await resolveOutsideId(tx, {
		source: "old_system",
		value: oldParty,
		kind: "party_id",
		preserved: null,
	});
	if (!mapped) return null;
	const previous = await tx
		.selectFrom("merged_party")
		.select("survivor_id")
		.where("id", "=", mapped)
		.executeTakeFirst();
	return previous?.survivor_id ?? mapped;
}

export async function linkCandidate(
	tx: Transaction<DB>,
	value: unknown,
): Promise<Candidate> {
	const row = fact.parse(value);
	const { deal, source, vacancy } = row;
	if (row.kind === "property_link") {
		const map = new Map(row.buildings.map((entry) => [entry.id, entry]));
		const first = row.buildings[0];
		const property =
			first && map.size === row.buildings.length
				? survivor(first.id, map)?.id
				: undefined;
		const key = { deal_id: deal, property_id: property ?? row.space };
		return {
			table: "deal_property",
			deal,
			source,
			key,
			after: key,
			vacancy,
			check: async (locked) => {
				const mapped = await resolveOutsideId(locked, {
					source: "old_system",
					value: row.legacyDeal,
					kind: "deal_id",
					preserved: row.legacyDeal,
				});
				if (
					mapped !== deal ||
					!property ||
					!(await locked
						.selectFrom("property")
						.select("id")
						.where("id", "=", property)
						.executeTakeFirst())
				) {
					return {
						state: "unresolved",
						issue: "missing_identity",
						reason:
							"premises has no exact existing property survivor for this deal",
					};
				}
			},
		};
	}
	const mapped = await party(tx, row.oldParty);
	if (row.kind === "participant") {
		const key = {
			deal_id: deal,
			party_id: mapped ?? row.oldParty,
			role: row.role,
		};
		return {
			table: "deal_party",
			deal,
			source,
			key,
			after: key,
			vacancy,
			check: async (locked) => {
				if (
					!mapped ||
					!(await locked
						.selectFrom("role")
						.select("slug")
						.where("slug", "=", row.role)
						.executeTakeFirst())
				) {
					return {
						state: "unresolved",
						issue: "missing_identity",
						reason: "participant or role is unresolved",
					};
				}
				if (row.role === "client") {
					const client = await locked
						.selectFrom("deal_party")
						.select("party_id")
						.where("deal_id", "=", deal)
						.where("role", "=", "client")
						.executeTakeFirst();
					if (client?.party_id !== mapped)
						return {
							state: "protected",
							reason: "the active deal already has a client",
						};
				}
				const ended = await locked
					.selectFrom("imported_deal_party")
					.select("id")
					.where("deal_id", "=", deal)
					.where("party_id", "=", mapped)
					.where("role", "=", row.role)
					.executeTakeFirst();
				if (
					ended &&
					!(await locked
						.selectFrom("deal_party")
						.select("party_id")
						.where("deal_id", "=", deal)
						.where("party_id", "=", mapped)
						.where("role", "=", row.role)
						.executeTakeFirst())
				) {
					return {
						state: "protected",
						reason: "the participant already left this role",
					};
				}
			},
		};
	}
	const other = await party(tx, row.oldOtherParty);
	const key = { id: row.id };
	const slot = {
		kind: row.relationship,
		party_id: mapped ?? row.oldParty,
		other_party_id: other ?? row.oldOtherParty,
	};
	return {
		table: "party_link",
		deal,
		source,
		key,
		vacancy,
		slots:
			row.relationship === "knows"
				? [
						slot,
						{
							...slot,
							party_id: slot.other_party_id,
							other_party_id: slot.party_id,
						},
					]
				: [slot],
		after: {
			...key,
			...slot,
			started_on: row.startedOn,
			ended_on: row.endedOn,
			note: row.note,
		},
		dependencies: [
			{
				table: "deal_party",
				key: {
					deal_id: deal,
					party_id: slot.party_id,
					role: row.participantRole,
				},
			},
		],
		check: async (locked) => {
			if (!row.approved || !mapped || !other || mapped === other)
				return {
					state: "unresolved",
					issue: "missing_identity",
					reason: "relationship lacks exact reviewed endpoints",
				};
			if (row.endedOn)
				return { state: "protected", reason: "the source relationship ended" };
			let query = locked
				.selectFrom("party_link")
				.select(["id", "ended_on"])
				.where("kind", "=", row.relationship)
				.where("id", "!=", row.id);
			query = query.where((eb) => {
				const forward = eb.and([
					eb("party_id", "=", mapped),
					eb("other_party_id", "=", other),
				]);
				return row.relationship === "knows"
					? eb.or([
							forward,
							eb.and([
								eb("party_id", "=", other),
								eb("other_party_id", "=", mapped),
							]),
						])
					: forward;
			});
			const current = await query.execute();
			if (current.some((link) => link.ended_on !== null))
				return {
					state: "protected",
					reason: "the shared relationship already ended",
				};
		},
	};
}
