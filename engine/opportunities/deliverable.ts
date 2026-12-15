import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type DeliverableName,
	deliverableName,
	type OpportunitySource,
} from "../../shared/opportunities.ts";
import { Refusal } from "../answer.ts";
import { contactHolds, heldParties } from "../contact-holds.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

const outlines: Record<DeliverableName, { fields: string[]; offer: string }> = {
	"Startup budget": {
		fields: ["Build-out", "Equipment", "Deposits", "Cash reserve"],
		offer: "own_vs_lease_model",
	},
	"Own-versus-lease model": {
		fields: [
			"Purchase price",
			"Financing terms",
			"Annual rent",
			"Holding period",
		],
		offer: "lease_math_review",
	},
	"Lease timeline audit": {
		fields: ["Lease expiration", "Amendments", "Notice terms", "Options"],
		offer: "lease_math_review",
	},
	"Second-location comparison": {
		fields: [
			"Current location",
			"Additional location",
			"Usable area",
			"Annual rent",
			"Build-out",
		],
		offer: "lease_timeline_audit",
	},
	"Handoff checklist": {
		fields: ["Parties", "Handoff date", "Lease or consent requirements"],
		offer: "lease_math_review",
	},
	"Relocation market brief": {
		fields: [
			"Search area",
			"Space requirement",
			"Target date",
			"Recorded availability",
		],
		offer: "lease_timeline_audit",
	},
	"Opening timeline and budget": {
		fields: ["Opening date", "Build-out", "Milestone costs"],
		offer: "own_vs_lease_model",
	},
	"Lease math review": {
		fields: [
			"Annual rent",
			"Square footage",
			"Escalation percent",
			"Annual charges",
		],
		offer: "lease_math_review",
	},
};

type Fact = { value: string | number; source: OpportunitySource };
export function prepareDeliverable(
	name: DeliverableName,
	facts: Readonly<Record<string, Fact>>,
) {
	const { fields, offer } = outlines[name];
	const input = fields.map((label) => ({
		label,
		fact: Object.hasOwn(facts, label) ? facts[label] : undefined,
	}));
	const amount = (key: string) =>
		typeof facts[key]?.value === "number" ? facts[key].value : null;
	const all = (keys: string[]) => keys.every((key) => amount(key) !== null);
	const total = (keys: string[]) =>
		keys.reduce((value, key) => value + (amount(key) ?? 0), 0);
	const annual = amount("Annual rent");
	const charges = amount("Annual charges");
	const space = amount("Square footage");
	const escalation = amount("Escalation percent");
	const calculation =
		name === "Startup budget" && all(fields)
			? { label: "Cash needed through opening", value: total(fields) }
			: name === "Lease math review" &&
					annual !== null &&
					charges !== null &&
					space &&
					escalation !== null
				? {
						label: "Next year's total per square foot at recorded charges",
						value: (annual * (1 + escalation / 100) + charges) / space,
					}
				: null;
	return {
		name,
		offer,
		rows: input.map(({ label, fact }) => ({
			label,
			value: fact?.value ?? "Needed from the practice",
			source: fact?.source ?? null,
		})),
		calculation,
	};
}

export const comparisonInput = z.strictObject({
	deliverable: deliverableName,
});

export const comparisonSaveInput = comparisonInput.extend({
	idempotency_key: z.uuid(),
	seen_revision: z.int().positive().nullable(),
	subject: z
		.string()
		.trim()
		.min(1)
		.max(300)
		.regex(/^[^\r\n]+$/),
	body: z.string().trim().min(1).max(20_000),
});

export async function comparisonAccess(
	tx: Transaction<DB>,
	viewer: string,
	id: string,
	lock = false,
) {
	const unavailable = () => new SaveRefusal(new Refusal(404, "not_found"));
	if (lock) {
		const { rows } = await sql`
			select p.id from party p join party_role r on p.id = r.party_id and r.role = 'lead'
			where p.id = ${id}::uuid and r.owner_user_id = ${viewer}::uuid
			for update of p, r
		`.execute(tx);
		if (!rows.length) throw unavailable();
	}
	const {
		rows: [lead],
	} = await sql<{
		name: string;
		city: string | null;
		lease_on: string | null;
		revision: number | null;
		subject: string | null;
		body: string | null;
		blocked: boolean;
	}>`
		select p.name, p.city, r.estimated_lease_on::text as lease_on,
			case when d.owner_user_id = ${viewer}::uuid then d.revision end as revision,
			case when d.owner_user_id = ${viewer}::uuid then d.subject end as subject,
			case when d.owner_user_id = ${viewer}::uuid then d.body end as body,
			(r.stage <> 'qualified'
				or (d.id is not null and (d.owner_user_id is distinct from ${viewer}::uuid or d.approved))
				or p.id in (select party_id from (${heldParties}) holds)
				or (select count(*) from party_email e where e.party_id = p.id and e.is_primary
					and not exists (select from party_email other where other.party_id <> p.id and other.address = e.address)
					and e.address not in (select address from (${contactHolds}) h where address is not null)) <> 1
				or exists (select from client where party_id = p.id)
				or exists (select from deal_party link where link.party_id = p.id and link.role in ('client', 'client_contact'))
				or exists (select from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
					where coalesce(c.promoted_party_id, e.party_id) = p.id and e.status in ('draft_batch', 'active', 'paused'))
			) as blocked
		from party p join party_role r on p.id = r.party_id and r.role = 'lead'
		left join lead_contact_draft d on d.party_id = p.id
		where p.id = ${id}::uuid and r.owner_user_id = ${viewer}::uuid
			and not exists (select from merged_party old where old.id = p.id)
	`.execute(tx);
	if (!lead) throw unavailable();
	if (lead.blocked)
		throw new SaveRefusal(
			new Refusal(422, "lead_not_linkable", { rule: "contact_restricted" }),
		);
	return lead;
}

export async function saveComparison(
	tx: Transaction<DB>,
	viewer: string,
	id: string,
	input: z.infer<typeof comparisonSaveInput>,
) {
	const lead = await comparisonAccess(tx, viewer, id, true);
	if (lead.revision !== input.seen_revision)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version: lead.revision }),
		);
	const {
		rows: [saved],
	} = await sql<{ id: string; revision: number }>`
		insert into lead_contact_draft (party_id, owner_user_id, subject, body, scheduled_for, time_zone)
		values (${id}, ${viewer}, ${input.subject}, ${input.body}, statement_timestamp(), 'America/Chicago')
		on conflict (party_id) do update set subject = excluded.subject, body = excluded.body
		where lead_contact_draft.owner_user_id = excluded.owner_user_id and not lead_contact_draft.approved
			and lead_contact_draft.revision = ${input.seen_revision}
		returning id, revision
	`.execute(tx);
	if (!saved) throw new SaveRefusal(new Refusal(409, "version_conflict"));
	return { ...saved, requires_human_send: true };
}
