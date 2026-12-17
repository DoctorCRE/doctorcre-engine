import { sql, type Transaction } from "kysely";
import { emailRecord } from "../doc-email-draft.ts";
import type { DB } from "../next-database.d.ts";

const CLIENT_ROLES = ["client", "client_contact"] as const;
const VENDOR_ROLES = [
	"attorney",
	"lender",
	"title",
	"cpa",
	"contractor",
	"architect",
	"equipment_it",
] as const;
type ClientRole = (typeof CLIENT_ROLES)[number];
export type VendorRole = (typeof VENDOR_ROLES)[number];

export type Reader = {
	party_id: string;
	contact_id: string;
	name: string;
	address: string;
	cc: string;
} & (
	| { audience: "client"; role: ClientRole }
	| { audience: "vendor"; role: VendorRole }
);

type Refusal = {
	party_id: string;
	role: string;
	reason:
		| "no_contact"
		| "ambiguous"
		| "mixed_role"
		| "shared_address"
		| "held"
		| "no_cc";
};

export type Membership = { party_id: string; role: string };
export type Readers = {
	readers: Reader[];
	refused: Refusal[];
	memberships: Membership[];
};

const isClientRole = (role: string): role is ClientRole =>
	CLIENT_ROLES.some((name) => name === role);
const isVendorRole = (role: string): role is VendorRole =>
	VENDOR_ROLES.some((name) => name === role);

// The recorded owner prepares only while they are still an account partner.
export async function readOwner(tx: Transaction<DB>, deal_id: string) {
	const owner = await tx
		.selectFrom("deal as d")
		.innerJoin("app_user as u", "u.id", "d.owner_user_id")
		.select(["u.id", "u.is_account_partner"])
		.where("d.id", "=", deal_id)
		.executeTakeFirst();
	return owner?.is_account_partner ? owner.id : null;
}

type Row = Membership & {
	contact_id: string | null;
	name: string | null;
	address: string | null;
	is_primary: boolean | null;
	owners: number;
};

// Each relationship on the deal with the people who could read for it:
// the party itself, or a person currently working at the company.
const memberships = (tx: Transaction<DB>, deal_id: string) =>
	sql<Row>`
		select dp.party_id, dp.role, c.id as contact_id, c.name, e.address::text as address, e.is_primary,
			(select count(distinct other.party_id)::int from party_email other where other.address = e.address) as owners
		from deal_party dp join party p on p.id = dp.party_id
		left join lateral (
			select p.id, p.name where p.kind = 'person'
			union all
			select person.id, person.name from party_company l join party person on person.id = l.person_id
			where p.kind = 'company' and l.company_id = p.id
				and coalesce(l.started_on, current_date) <= current_date
				and coalesce(l.ended_on, 'infinity'::date) > current_date
		) c on true
		left join party_email e on e.party_id = c.id
		where dp.deal_id = ${deal_id}
		order by dp.party_id, dp.role, c.id, e.address
	`.execute(tx);

function chooseAddress(rows: readonly Row[]) {
	const addressed = rows.filter((row) => row.address !== null);
	const primary = addressed.filter((row) => row.is_primary);
	if (addressed.length === 1) return addressed[0];
	return primary.length === 1 ? primary[0] : undefined;
}

type Contact = Pick<Reader, "contact_id" | "name" | "address" | "cc">;

// The one contact a relationship names for the role, or why it names none.
function chooseContact(
	people: readonly Row[],
	role: string,
	roleCount: ReadonlyMap<string, number>,
	record: Awaited<ReturnType<typeof emailRecord>>,
): Contact | Refusal["reason"] {
	const contacts = new Set(people.map((row) => row.contact_id));
	contacts.delete(null);
	if (contacts.size === 0) return "no_contact";
	if (contacts.size > 1) return "ambiguous";
	const chosen = chooseAddress(people);
	if (!chosen?.contact_id || !chosen.address || !chosen.name) {
		return chosen ? "no_contact" : "ambiguous";
	}
	if ((roleCount.get(chosen.contact_id) ?? 0) > 1) return "mixed_role";
	if (chosen.owners > 1) return "shared_address";
	const eligible = record?.contacts.some(
		(contact) =>
			contact.id === chosen.contact_id &&
			contact.address === chosen.address &&
			contact.role === role,
	);
	if (!eligible) return "held";
	if (!record?.cc) return "no_cc";
	return {
		contact_id: chosen.contact_id,
		name: chosen.name,
		address: chosen.address,
		cc: record.cc,
	};
}

// One named external contact per client or vendor relationship. A person in two
// roles, a shared or held address and an unclear contact never become readers.
export async function readReaders(
	tx: Transaction<DB>,
	owner: string,
	deal_id: string,
): Promise<Readers> {
	const { rows } = await memberships(tx, deal_id);
	const record = await emailRecord(tx, owner, { kind: "deal", id: deal_id });
	const groups = Map.groupBy(rows, (row) => `${row.party_id} ${row.role}`);
	const roleCount = new Map<string, number>();
	for (const people of groups.values())
		for (const id of new Set(people.map((row) => row.contact_id)))
			if (id) roleCount.set(id, (roleCount.get(id) ?? 0) + 1);
	const result: Readers = { readers: [], refused: [], memberships: [] };
	for (const people of groups.values()) {
		const [first] = people;
		if (!first) continue;
		const { party_id, role } = first;
		result.memberships.push({ party_id, role });
		if (!isClientRole(role) && !isVendorRole(role)) continue;
		const contact = chooseContact(people, role, roleCount, record);
		if (typeof contact === "string") {
			result.refused.push({ party_id, role, reason: contact });
			continue;
		}
		const reader = { party_id, ...contact };
		result.readers.push(
			isClientRole(role)
				? { ...reader, audience: "client", role }
				: { ...reader, audience: "vendor", role },
		);
	}
	return result;
}
