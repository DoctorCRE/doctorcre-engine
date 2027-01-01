import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type DealContactRole,
	dealContactRoles,
} from "../shared/doc-handled.ts";
import type {
	DocWorkClaimPayload,
	DocWorkDealContact,
} from "../shared/doc-work.ts";
import { bulkMailSender, filingDeals } from "./activity/filing-evidence.ts";
import { lockEmail } from "./activity/next-record.ts";
import { autoReply } from "./commitments.ts";
import { addDealParty } from "./deals/participants.ts";
import {
	type EvidenceMail,
	isSharedInbox,
	type NameParts,
	nameParts,
	type ProvenContact,
	provenContact,
	sameName,
} from "./doc-contact-evidence.ts";
import type { DB } from "./next-database.d.ts";
import {
	addEmail,
	addPhone,
	lock,
	lockAddress,
	lockName,
} from "./parties/contact.ts";

type Tx = Transaction<DB>;
type FiledMail = EvidenceMail & {
	source: boolean;
	filed_deals: number;
	people: { email: string; roles: string[] }[];
};

// The source email and its thread, only as filed to this deal in the partner's own mailbox.
async function filedThread(
	tx: Tx,
	owner: string,
	source: string,
	deal: string,
): Promise<FiledMail[]> {
	const { rows } = await sql<
		Omit<FiledMail, "sole_recipient"> & { sent: boolean }
	>`
		with source as (
			select e.activity_id, e.conversation_id from email e
			join activity_about filed on filed.activity_id = e.activity_id and filed.deal_id = ${deal}
			join email_mailbox m on m.activity_id = e.activity_id and m.user_id = ${owner}
			where e.activity_id = ${source} and not ${autoReply("e")}
		), ours as (
			select pe.address, pe.label from party_email pe join app_user u on u.id = pe.party_id
		)
		select e.activity_id, e.sender::text, e.sender_name, e.subject, coalesce(e.authored, e.body) as written,
			e.activity_id = source.activity_id as source, sent.by_us as sent,
			(select count(*)::int from activity_about other where other.activity_id = e.activity_id and other.deal_id is not null) as filed_deals,
			coalesce((
				select jsonb_agg(jsonb_build_object('email', outside.address, 'roles', array(
					select distinct dp.role from party_email pe join deal_party dp on dp.party_id = pe.party_id
					where pe.address = outside.address and dp.deal_id = ${deal})) order by outside.address)
				from (
					-- A copied person proves nothing, and a list that names no partner is not written to one.
					select e.sender::text as address where not sent.by_us and exists (
						select from email_recipient r join ours on ours.address = r.address where r.activity_id = e.activity_id)
					union
					select r.address::text from email_recipient r
					where sent.by_us and r.activity_id = e.activity_id and r.kind = 'to'
				) outside
				where not exists (
					select from ours where ours.address = outside.address
						or (ours.label = 'work' and split_part(ours.address, '@', 2) = split_part(outside.address, '@', 2)))
			), '[]') as people
		from source
		join email e on e.activity_id = source.activity_id or e.conversation_id = source.conversation_id
		join activity a on a.id = e.activity_id
		join email_mailbox m on m.activity_id = e.activity_id and m.user_id = ${owner}
		join activity_about filed on filed.activity_id = e.activity_id and filed.deal_id = ${deal}
		cross join lateral (select exists (select from ours where ours.address = e.sender) as by_us) sent
		order by e.activity_id = source.activity_id desc, a.happened_at desc, a.id limit 10
	`.execute(tx);
	return rows.map(({ sent, ...mail }) => ({
		...mail,
		sole_recipient:
			sent && mail.people.length === 1 ? (mail.people[0]?.email ?? null) : null,
	}));
}

const candidatesOf = (mails: FiledMail[]) =>
	(mails.find(({ source }) => source)?.people ?? []).filter(
		({ email }) => !bulkMailSender(email) && !isSharedInbox(email),
	);

export async function readDealContactReview(
	tx: Tx,
	owner: string,
	source: string,
	deal: string,
): Promise<DocWorkClaimPayload["context"]["deal_contact_review"]> {
	const mails = await filedThread(tx, owner, source, deal);
	const candidates = candidatesOf(mails)
		.filter(({ roles }) => !roles.length)
		.slice(0, 10)
		.map(({ email }) => ({
			email,
			name:
				mails.find((mail) => mail.sender === email)?.sender_name?.trim() ||
				null,
		}));
	if (!candidates.length) return;
	const { rows } = await sql<{ slug: DealContactRole }>`
		select slug from role where slug = any(${[...dealContactRoles]}::text[]) order by slug limit ${dealContactRoles.length}
	`.execute(tx);
	return rows.length
		? {
				source_activity_id: source,
				roles: rows.map(({ slug }) => slug),
				candidates,
			}
		: undefined;
}

// Filing and its undo take the same lock, so the email stays on its deal until this save ends.
export async function lockSourceEmail(tx: Tx, source: string) {
	const email = await tx
		.selectFrom("email")
		.select("message_id")
		.where("activity_id", "=", source)
		.executeTakeFirst();
	if (email) await lockEmail(tx, email.message_id ?? source);
}

async function takenOff(
	tx: Tx,
	deal: string,
	email: string,
	party: string | undefined,
) {
	const {
		rows: [prior],
	} = await sql<{ refused: boolean }>`
		select exists (
			select from doc_handled_deal_contact h
			where h.deal_id = ${deal} and h.email = ${email} and h.undone_at is not null
		) or exists (
			select from change c
			where c.table_name = 'deal_party' and c.deal_party_deal_id = ${deal} and c.action = 'delete'
				and c.changed_by_user_id is not null and c.record->>'party_id' = ${party ?? null}
		) as refused
	`.execute(tx);
	return prior?.refused !== false;
}

async function peopleNamed(tx: Tx, { first, last }: NameParts) {
	const { rows } = await sql`
		select from party where kind = 'person'
			and lower(name) ~ ${`(^|[^[:alpha:]])(${first}([^[:alpha:]].*)?[^[:alpha:]]${last}|${last},(.*[^[:alpha:]])?${first})($|[^[:alpha:]])`}
		limit 1
	`.execute(tx);
	return rows.length > 0;
}

const companyKey = (name: string | ReturnType<typeof sql.ref>) =>
	sql`btrim(regexp_replace(regexp_replace(lower(${name}), '[.,]', '', 'g'), '\\s+(llc|inc|corp|co|ltd|pllc|pc|pa|lp|llp)$', ''))`;

// One company by that name is reused, none is added, and several leave the workplace out.
async function employer(tx: Tx, name: string) {
	await lockName(tx, "company", name);
	const { rows } = await sql<{ id: string }>`
		select id from party where kind = 'company' and ${companyKey(sql.ref("name"))} = ${companyKey(name)} limit 2
	`.execute(tx);
	if (rows.length > 1) return;
	if (rows[0]) return { id: rows[0].id, created: false };
	return { id: await addParty(tx, "company", name), created: true };
}

async function addParty(tx: Tx, kind: "person" | "company", name: string) {
	const { id } = await tx
		.insertInto("party")
		.values({ kind, name, changed_at: sql<string>`now()` })
		.returning("id")
		.executeTakeFirstOrThrow();
	return id;
}

async function addContact(
	tx: Tx,
	{ name, email }: { name: string; email: string },
	{ phone, company, title }: ProvenContact,
) {
	const party_id = await addParty(tx, "person", name);
	await addEmail(tx, party_id, email);
	if (phone) {
		await lock(tx, `phone:${phone.number}`);
		const {
			rows: [line],
		} = await sql<{ free: boolean }>`
			select pg_input_is_valid(${phone.number}, 'phone_number')
				and not exists (select from party_phone where number = ${phone.number} limit 1) as free
		`.execute(tx);
		if (line?.free) await addPhone(tx, party_id, phone);
	}
	const work = company ? await employer(tx, company) : undefined;
	if (work)
		await tx
			.insertInto("party_company")
			.values({
				person_id: party_id,
				company_id: work.id,
				title,
				changed_at: sql<string>`now()`,
			})
			.execute();
	return {
		party_id,
		created_contact: true,
		created_company_id: work?.created ? work.id : null,
		company_name: work ? company : null,
	};
}

// Held to the end of the save, so neither a rename nor a removed address can slip in behind the check.
async function lockHolder(tx: Tx, email: string) {
	const held = () =>
		tx
			.selectFrom("party_email as pe")
			.innerJoin("party as p", "p.id", "pe.party_id")
			.select(["p.id", "p.kind", "p.name"])
			.where("pe.address", "=", email)
			.orderBy("p.id")
			.limit(2);
	const before = await held().execute();
	// The person before their address, the order a contact edit takes them in.
	if (before.length)
		await tx
			.selectFrom("party")
			.select("id")
			.where(
				"id",
				"in",
				before.map(({ id }) => id),
			)
			.orderBy("id")
			.limit(2)
			.forUpdate()
			.execute();
	const holders = await held().forUpdate("pe").execute();
	const [holder, another] = holders;
	return {
		holder,
		settled: !another && holder?.id === before[0]?.id,
	};
}

const proposal = z.looseObject({
	email: z.string().trim().toLowerCase(),
	role: z.string(),
});
/** One person proposed in two roles is a conflict, whichever came first. */
export const proposedRoles = (contacts: unknown[], email: string) =>
	new Set(
		contacts.flatMap((contact) => {
			const { data } = proposal.safeParse(contact);
			return data?.email === email ? [data.role] : [];
		}),
	).size;

/** Returns false when the proof is not enough, so the caller drops the whole participant. */
export async function linkDealContact(
	tx: Tx,
	work: { id: string; owner: string; source: string; deal: string },
	contact: DocWorkDealContact,
	unattended: <T>(save: () => Promise<T>) => Promise<T>,
) {
	const { owner, source, deal } = work;
	const { email, role } = contact;
	const name = contact.name.replace(/\s+/g, " ").trim();
	const parts = nameParts(name);
	if (!parts) return false;
	// One at a time, since the name checks below match more spellings than one name lock covers.
	await lock(tx, "doc deal contact");
	await lockName(tx, "person", name);
	await lockAddress(tx, email);
	const mails = await filedThread(tx, owner, source, deal);
	const candidate = candidatesOf(mails).find((found) => found.email === email);
	if (!candidate) return false;
	const proven = provenContact(contact, parts, mails, {
		deal_id: deal,
		shared_source: mails.some((mail) => mail.filed_deals > 1),
		open_deals: await filingDeals(tx),
	});
	if (!proven) return false;
	if (candidate.roles.length)
		return candidate.roles.length === 1 && candidate.roles[0] === role;
	const { holder, settled } = await lockHolder(tx, email);
	if (!settled || (await takenOff(tx, deal, email, holder?.id))) return false;
	if (holder && !(holder.kind === "person" && sameName(holder.name, parts)))
		return false;
	if (!holder && (await peopleNamed(tx, parts))) return false;
	const saved = await unattended(async () => {
		const linked = holder
			? {
					party_id: holder.id,
					created_contact: false,
					created_company_id: null,
					company_name: null,
				}
			: await addContact(tx, { name, email }, proven);
		await addDealParty(tx, { deal_id: deal, party_id: linked.party_id, role });
		return linked;
	});
	await tx
		.insertInto("doc_handled_deal_contact")
		.values({
			...saved,
			doc_work_id: work.id,
			owner_user_id: owner,
			deal_id: deal,
			party_name: holder?.name ?? name,
			email,
			role,
			identity_quote: contact.identity.quote,
			identity_activity_id: contact.identity.activity_id,
			role_quote: contact.role_evidence.quote,
			role_activity_id: contact.role_evidence.activity_id,
			source_activity_id: source,
		})
		.execute();
	return true;
}
