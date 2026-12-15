import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	DeliverableName,
	OpportunitySource,
} from "../../shared/opportunities.ts";
import { Refusal } from "../answer.ts";
import { fileLeadVersion } from "../attachments.ts";
import { practiceContactHeld } from "../contact-holds.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import {
	prospectBlock,
	recentPartnerContact,
} from "../prospect-eligibility.ts";
import { SaveRefusal } from "../save.ts";
import { deliverableName } from "./schemas.ts";
import { centralDay, practiceRadar } from "./timing.ts";
import { reachablePracticeEmail } from "./week.ts";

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
			"Current annual rent",
			"Additional annual rent",
			"Additional usable area",
			"Additional build-out",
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
	const currentRent = amount("Current annual rent");
	const additionalRent = amount("Additional annual rent");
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
				: name === "Second-location comparison" &&
						currentRent !== null &&
						additionalRent !== null
					? {
							label: "Additional location annual rent difference",
							value:
								(Math.round(Number(additionalRent) * 100) -
									Math.round(Number(currentRent) * 100)) /
								100,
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

export const fileDeliverableInput = comparisonInput.extend({
	idempotency_key: z.uuid(),
	sha256: z.string().regex(/^[a-f0-9]{64}$/),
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

export async function readComparisonLead(
	tx: Transaction<DB>,
	viewer: string,
	id: string,
	at: string,
) {
	const {
		rows: [lead],
	} = await sql<{
		name: string;
		city: string | null;
		location_on: string;
		lease_on: string | null;
		estimate_on: string;
		revision: number | null;
		subject: string | null;
		body: string | null;
		blocked: string | null;
	}>`
		select p.name, p.city, (p.changed_at at time zone 'America/Chicago')::date::text as location_on,
			r.estimated_lease_on::text as lease_on, (r.changed_at at time zone 'America/Chicago')::date::text as estimate_on,
			case when d.owner_user_id = ${viewer}::uuid then d.revision end as revision,
			case when d.owner_user_id = ${viewer}::uuid then d.subject end as subject,
			case when d.owner_user_id = ${viewer}::uuid then d.body end as body,
			coalesce(case when ${practiceContactHeld(sql.ref("p.id"))} then 'do_not_contact'
				when r.owner_user_id is null then 'contact_restricted' end,
			${prospectBlock(
				{
					party: sql.ref("p.id"),
					email: sql.ref("primary_email.address"),
					phone: sql`null`,
					npi: sql`null`,
				},
				"shared",
			)}, case
				when not ${reachablePracticeEmail(sql.ref("p.id"), at)} then 'research_only'
				when r.stage <> 'qualified'
					or (d.id is not null and (d.owner_user_id is distinct from ${viewer}::uuid or d.approved))
					or exists (select from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
						where coalesce(c.promoted_party_id, e.party_id) = p.id and e.status in ('draft_batch', 'active', 'paused'))
					then 'contact_restricted' end) as blocked
		from party p join party_role r on p.id = r.party_id and r.role = 'lead'
		left join lead_contact_draft d on d.party_id = p.id
		left join party_email primary_email on primary_email.party_id = p.id and primary_email.is_primary
		where p.id = ${id}::uuid and (r.owner_user_id is null or r.owner_user_id = ${viewer}::uuid)
			and not exists (select from merged_party old where old.id = p.id)
	`.execute(tx);
	return lead;
}

async function additionalLocation(
	tx: Transaction<DB>,
	id: string,
	at: string,
): Promise<Fact | undefined> {
	const {
		rows: [location],
	} = await sql<{
		location_text: string;
		href: string;
		at: string;
		label: string;
	}>`
		select location_text, source_url as href, observed_at as at, source_name as label
		from (${practiceRadar(sql.val(id))}) item
		where location_text is not null and detected_at <= ${at}::timestamptz and observed_at <= ${at}::timestamptz
		order by observed_at desc, id limit 1
	`.execute(tx);
	return location
		? {
				value: location.location_text,
				source: {
					href: location.href,
					label: location.label,
					on: centralDay(location.at),
				},
			}
		: undefined;
}

async function recordedLeaseFacts(
	tx: Transaction<DB>,
	id: string,
	at: string,
): Promise<Record<string, Fact>> {
	const {
		rows: [lease],
	} = await sql<{
		deal_id: string | null;
		executed_on: string;
		expiration_on: string;
		area: number | null;
		rent: number | null;
		charges: number | null;
		escalation: number | null;
		options: string | null;
		notices: string | null;
	}>`
		select l.deal_id, l.executed_on::text, l.expiration_on::text, terms.area::float8,
			round(l.rent_per_sf_yr * terms.area, 2)::float8 as rent,
			round(l.nnn_per_sf_yr * terms.area, 2)::float8 as charges, l.escalation_pct::float8 as escalation,
			options.kinds as options, options.notices
		from current_lease l
		cross join lateral (
			select case when bool_and(s.area_basis = 'rentable' and s.area_sf is not null)
				and count(*) = count(s.area_sf) then sum(s.area_sf) end as area
			from lease_suite ls join suite s on s.id = ls.suite_id where ls.lease_version_id = l.id
		) terms
		cross join lateral (
			select string_agg(option.kind, '; ' order by option.number) as kinds,
				string_agg(option.kind || ' by ' || option.notice_on || ': ' || option.terms, '; ' order by option.number) as notices
			from (
				select number, initcap(replace(kind, '_', ' ')) as kind, notice_on, terms
				from lease_option where lease_version_id = l.id and created_at <= ${at}::timestamptz
			) option
		) options
		where l.party_id = ${id}::uuid and l.executed_on <= ${centralDay(at)}::date
			and l.created_at <= ${at}::timestamptz
		order by l.expiration_on desc, l.id limit 1
	`.execute(tx);
	if (!lease) return {};
	const source = {
		href: lease.deal_id
			? `/deals?deal=${lease.deal_id}&tab=documents`
			: `/leads/${id}`,
		label: "Executed lease",
		on: lease.executed_on,
	};
	const values = {
		"Lease expiration": lease.expiration_on,
		Options: lease.options,
		"Notice terms": lease.notices,
		"Square footage": lease.area,
		"Annual rent": lease.rent,
		"Annual charges": lease.charges,
		"Escalation percent": lease.escalation,
		"Current annual rent": lease.rent,
	};
	return Object.fromEntries(
		Object.entries(values)
			.filter(
				(entry): entry is [string, string | number] =>
					typeof entry[1] === "string" ||
					(typeof entry[1] === "number" && Number.isFinite(entry[1])),
			)
			.map(([label, value]) => [label, { value, source }]),
	);
}

export async function reviewedDeliverable(
	tx: Transaction<DB>,
	id: string,
	at: string,
	name: DeliverableName,
	lead: NonNullable<Awaited<ReturnType<typeof readComparisonLead>>>,
) {
	const href = `/leads/${id}`;
	const facts: Record<string, Fact> = {};
	if (lead.city)
		facts["Current location"] = {
			value: lead.city,
			source: { href, label: "Lead record", on: lead.location_on },
		};
	if (lead.lease_on)
		facts["Lease expiration"] = {
			value: lead.lease_on,
			source: { href, label: "Lead lease estimate", on: lead.estimate_on },
		};
	if (name === "Second-location comparison") {
		const location = await additionalLocation(tx, id, at);
		if (location) facts["Additional location"] = location;
	}
	if (
		name === "Lease timeline audit" ||
		name === "Lease math review" ||
		name === "Own-versus-lease model" ||
		name === "Second-location comparison"
	)
		Object.assign(facts, await recordedLeaseFacts(tx, id, at));

	const preview = prepareDeliverable(name, facts);
	const lines = [
		name,
		lead.name,
		"",
		...preview.rows.map(
			({ label, value, source }) =>
				`${label}: ${value}${source ? ` (${source.label}, ${source.on}, ${source.href})` : ""}`,
		),
	];
	if (preview.calculation)
		lines.push(`${preview.calculation.label}: ${preview.calculation.value}`);
	const bytes = new TextEncoder().encode(`${lines.join("\n")}\n`);
	const sha256 = new Uint8Array(
		await crypto.subtle.digest("SHA-256", bytes),
	).toHex();
	return { preview, bytes, sha256 };
}

const deliverableContentType = "text/plain; charset=utf-8";

export async function uploadDeliverable(
	connection: string | undefined,
	actor: string,
	id: string,
	at: string,
	input: z.infer<typeof fileDeliverableInput>,
	bucket: Pick<R2Bucket, "put"> | undefined,
) {
	if (!connection || !bucket)
		throw new SaveRefusal(new Refusal(503, "database_unavailable"));
	const { bytes, sha256 } = await nextPartnerRead(
		connection,
		actor,
		async (tx, viewer) => {
			if (!viewer) throw new SaveRefusal(new Refusal(404, "not_found"));
			const lead = await comparisonAccess(tx, viewer, id, at);
			return reviewedDeliverable(tx, id, at, input.deliverable, lead);
		},
	);
	if (sha256 !== input.sha256)
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	await bucket.put(`sha256/${sha256}`, bytes, {
		sha256,
		onlyIf: { etagDoesNotMatch: "*" },
		httpMetadata: { contentType: deliverableContentType },
	});
	return {
		metadata: { content_type: deliverableContentType, bytes: bytes.length },
	};
}

export async function fileDeliverable(
	tx: Transaction<DB>,
	viewer: string,
	id: string,
	at: string,
	input: z.infer<typeof fileDeliverableInput>,
	upload: Awaited<ReturnType<typeof uploadDeliverable>>,
) {
	const lead = await comparisonAccess(tx, viewer, id, at, true);
	const { sha256 } = await reviewedDeliverable(
		tx,
		id,
		at,
		input.deliverable,
		lead,
	);
	if (sha256 !== input.sha256)
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	const name = `${input.deliverable}.txt`;
	const {
		rows: [prior],
	} = await sql<{ predecessor: string | null }>`
		select case when doc.sha256 = ${sha256} then filed.supersedes_id else filed.document_id end as predecessor
		from lead_document filed join document doc on doc.id = filed.document_id
		where filed.lead_id = ${id}::uuid and doc.name = ${name} and filed.kind = 'other'
			and (doc.sha256 = ${sha256} or not exists (select from lead_document newer where newer.supersedes_id = filed.document_id))
		order by (doc.sha256 = ${sha256}) desc, filed.version desc, filed.document_id limit 1
	`.execute(tx);
	const { document } = await fileLeadVersion(tx, upload, id, {
		name,
		sha256,
		kind: "other",
		...(prior?.predecessor && { supersedes_id: prior.predecessor }),
	});
	return { href: `/api/engine/documents/${document.document_id}` };
}

export async function comparisonAccess(
	tx: Transaction<DB>,
	viewer: string,
	id: string,
	at: string,
	lock = false,
) {
	const unavailable = () => new SaveRefusal(new Refusal(404, "not_found"));
	if (lock) {
		const { rows } = await sql`
			select p.id from party p join party_role r on p.id = r.party_id and r.role = 'lead'
			where p.id = ${id}::uuid and (r.owner_user_id is null or r.owner_user_id = ${viewer}::uuid)
			for update of p, r
		`.execute(tx);
		if (!rows.length) throw unavailable();
	}
	const lead = await readComparisonLead(tx, viewer, id, at);
	if (!lead) throw unavailable();
	if (lead.blocked)
		throw new SaveRefusal(
			new Refusal(422, "lead_not_linkable", {
				rule: lead.blocked,
				...(lead.blocked === "do_not_contact" && {
					hint: "A do-not-contact restriction is on file. Keep this to internal research.",
				}),
			}),
		);
	const {
		rows: [contact],
	} = await sql<{ recent: boolean }>`
		select ${recentPartnerContact(sql.val(id))} as recent
	`.execute(tx);
	if (contact?.recent)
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
	at: string,
) {
	const lead = await comparisonAccess(tx, viewer, id, at, true);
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
