import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { Destinations, NewRecord } from "../shared/doc-writing.ts";
import { contactHolds, heldEmails } from "./contact-holds.ts";
import { openDealExists } from "./deals/next-read.ts";
import { readDocRecord, readDocRecordPick } from "./doc-reads.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { readOtherPartnerEmail } from "./partner-email.ts";
import { isStoredText } from "./request-shape.ts";
import { isUuid } from "./uuid.ts";
import {
	readVendorOutreach,
	vendorOutreachReadiness,
	vendorOutreachSource,
} from "./vendors/read.ts";

export const uuid = z
	.string()
	.refine(isUuid)
	.transform((value) => value.toLowerCase());
export const targetRef = z.object({
	kind: z.enum(["deal", "lead", "vendor"]),
	id: uuid,
});
const address = z
	.string()
	.regex(
		/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z]$/,
	);
const text = z
	.string()
	.refine((value) => isStoredText(value) && value.isWellFormed());
export const docEmailValues = z.strictObject({
	recipients: z
		.array(address)
		.min(1)
		.max(50)
		.refine((list) => new Set(list).size === list.length),
	subject: text.refine((value) => [...value].length <= 998),
	body: text,
});

export async function lockDraftAdvisory(tx: Transaction<DB>, id: string) {
	await sql`select pg_advisory_xact_lock(hashtextextended(${`Doc email draft ${id}`}, 0))`.execute(
		tx,
	);
}

export async function draftRow(tx: Transaction<DB>, id: string) {
	return tx
		.selectFrom("doc_email_draft")
		.selectAll()
		.select([
			sql<string[]>`recipients::text[]`.as("recipients"),
			sql<string[]>`document_ids::text[]`.as("document_ids"),
		])
		.where("id", "=", id)
		.where("owner_user_id", "=", ACTING_USER)
		.executeTakeFirst();
}
export type DocEmailDraft = NonNullable<Awaited<ReturnType<typeof draftRow>>>;

export async function createDocEmailDraft(
	tx: Transaction<DB>,
	turn: { id: string; conversation_id: string },
	target: z.infer<typeof targetRef>,
	fields: z.infer<typeof docEmailValues> & {
		document_ids?: string[] | undefined;
	},
	planLineKey?: string,
) {
	await tx
		.insertInto("doc_email_draft")
		.values({
			id: turn.id,
			owner_user_id: ACTING_USER,
			conversation_id: turn.conversation_id,
			target_kind: target.kind,
			target_id: target.id,
			...fields,
			...(planLineKey && { plan_line_key: planLineKey }),
		})
		.execute();
}

type Tx = Transaction<DB>;
async function recordForEmail(tx: Tx, owner: string, { kind, id }: NewRecord) {
	if (kind === "vendor") {
		const vendor = await readVendorOutreach(tx, id);
		if (!vendor) return;
		return {
			source: vendorOutreachSource(vendor),
			eligible: vendorOutreachReadiness(vendor).eligible_contacts,
		};
	}
	const source = await readDocRecordPick(tx, { kind, id });
	if (!source) return;
	const record = await readDocRecord(
		tx,
		source,
		owner,
		kind === "lead" ? "lead_outreach" : undefined,
	);
	if (!record) return;
	if ("critical_dates" in record) return { source, deal: record };
	if ("contact" in record && record.contact) {
		return {
			source,
			revision: record.contact.source_revision,
			eligible: record.contact.contact_eligible
				? [{ contact_id: id, email: record.email }]
				: [],
		};
	}
}

type Contact = {
	id: string;
	name: string;
	address: string;
	role: string;
	versions: string[];
};
export async function emailRecord(tx: Tx, owner: string, target: NewRecord) {
	const current = await recordForEmail(tx, owner, target);
	if (!current) return;
	const { kind, id } = target;
	const { rows } = await sql<Contact>`
		with parties as (
			select dp.party_id, dp.role, d.changed_at, dp.changed_at as membership
			from deal_party dp join deal d on d.id = dp.deal_id
			where ${kind} = 'deal' and d.id = ${id}
				and ${openDealExists(tx, sql.ref("d.id"))}
			union all
			select r.party_id, r.role, p.changed_at, r.changed_at
			from party_role r join party p on p.id = r.party_id
			where r.role = ${kind} and p.id = ${id}
				and (r.role, r.stage) is distinct from ('lead', 'archived')
		), contacts as (
			select parties.*, party_id as contact_id, null::timestamptz as linked from parties
			union all
			select p.*, l.person_id, l.changed_at
			from parties p join party_company l on p.party_id = l.company_id
			where coalesce(l.started_on, current_date) <= current_date
				and coalesce(l.ended_on, 'infinity'::date) > current_date
		), holds as (${contactHolds})
		select p.id, p.name, e.address, c.role,
			array[c.changed_at, c.membership, c.linked, p.changed_at, e.changed_at]::text[] as versions
		from contacts c join party p on p.id = c.contact_id join party_email e on e.party_id = p.id
		where btrim(p.name) <> ''
			and not exists (select from holds h where h.address = e.address)
			and not exists (select from holds h where h.party_id in (c.party_id, p.id))
		order by lower(p.name), p.id, e.address, c.party_id, c.role
	`.execute(tx);
	const partner = await readOtherPartnerEmail(tx, owner);
	const cc =
		partner && !(await heldEmails([partner]).execute(tx)).rows.length
			? partner
			: null;
	const eligible = rows.filter(
		(row) =>
			row.address !== partner &&
			(!current.eligible ||
				current.eligible.some(
					(contact) =>
						contact.contact_id === row.id && contact.email === row.address,
				)),
	);
	// Compose identifies a single named reader by address.
	const readers = new Map<string, string | null>();
	for (const { id, address } of eligible) {
		if (!readers.has(address)) readers.set(address, id);
		else if (readers.get(address) !== id) readers.set(address, null);
	}
	const contacts = eligible.filter(
		(row) => readers.get(row.address) === row.id,
	);
	return { ...current, contacts, cc };
}

export function destinations(
	record: NonNullable<Awaited<ReturnType<typeof emailRecord>>>,
): Destinations {
	const recipients = new Map<string, string>();
	for (const { name, address } of record.contacts)
		recipients.set(address, name);
	return {
		cc: record.cc,
		recipients: Array.from(recipients, ([address, name]) => ({
			name,
			address,
		})),
	};
}
