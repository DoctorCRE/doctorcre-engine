import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import type { Partner } from "../../shared/directory.ts";
import type { Named } from "../../shared/relationships-core.ts";
import { quoteNames } from "../activity/introduction-judgment.ts";
import { authoredRanges, mailRevision } from "../activity/mail-task.ts";
import { Refusal } from "../answer.ts";
import { completeJudgment } from "../doc-queue.ts";
import { beforeEmailHistory } from "../leads/email-history.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { SaveRefusal, sortedHash } from "../save.ts";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const filedIntroductionProof = z.strictObject({
	idempotency_key: z.uuid(),
	activity_id: z.guid(),
	revision: digest,
	start: z.int().nonnegative(),
	end: z.int().positive(),
});
export const filedIntroductionConfirmation = z.strictObject({
	idempotency_key: z.uuid(),
	version: digest,
});

const finding = z.strictObject({
	vendor_id: z.guid(),
	introduced_party_id: z.guid(),
	introduced_by_user_id: z.guid().nullable(),
	made_by: z.enum(["vendor", "team", "client"]),
	// Null when Doc judged the email before a partner filed it to a deal.
	deal_id: z.guid().nullable(),
	quote: z.string(),
});
const judgment = z.strictObject({
	introduced_on: z.iso.date(),
	introductions: z.tuple([finding]),
});
type Finding = z.infer<typeof finding>;
type Roles = Omit<Finding, "deal_id" | "quote">;

type Participant = {
	id: string | null;
	name: string;
	mail_name: string | null;
	partner: string | null;
	vendor_id: string | null;
	client_id: string | null;
};
type FiledMail = {
	body: string;
	authored: string | null;
	history: string | null;
	revision: string;
	date: string;
	deal_id: string;
	deal: string;
	sender: Participant;
	recipients: Participant[];
};

export function filedIntroductionRanges({
	body,
	authored,
	history,
}: Pick<FiledMail, "body" | "authored" | "history">) {
	const boundary = beforeEmailHistory(body).length;
	const ranges =
		authored === null && history === null
			? [{ start: 0, end: boundary }]
			: (authoredRanges(body, authored, history) ?? []);
	// A stored split can run past the reply marker into an earlier sender's words.
	return ranges
		.map(({ start, end }) => ({ start, end: Math.min(end, boundary) }))
		.filter(({ start, end }) => start < end);
}

const filing = sql`
	join activity a on a.id = e.activity_id
	join lateral (
		select min(link.deal_id::text)::uuid as id from activity_about link
		where link.activity_id = e.activity_id and link.deal_id is not null having count(*) = 1
	) filed on true
	join deal d on d.id = filed.id
	cross join lateral (select (a.happened_at at time zone 'America/Chicago')::date as date) sent
	left join lateral (
		select dp.party_id as id from deal_party dp where dp.deal_id = d.id and dp.role = 'client'
	) client on true
	cross join lateral (
		select jsonb_agg(to_jsonb(p) order by position) as entries from (
			select addressee.position, person.id, person.name as mail_name,
				case partner.slug when 'joe' then 'Joe' when 'dell' then 'Dell'
					else coalesce(person.name, addressee.address::text) end as name,
				partner.id as partner, vendor.id as vendor_id,
				case when person.id = client.id or client.id = any(companies.ids) then client.id end as client_id
			from (
				select -1 as position, e.sender as address
				union all select position, address from email_recipient where activity_id = e.activity_id
			) addressee
			left join party person on person.id = (
				select min(party_id::text)::uuid from party_email where address = addressee.address having count(*) = 1
			)
			left join app_user partner on partner.id = person.id and partner.is_account_partner
			cross join lateral (select array(select company_id from party_company where person_id = person.id
				and (started_on is null or started_on <= sent.date) and (ended_on is null or ended_on > sent.date)) as ids) companies
			left join lateral (
				select min(party_id::text)::uuid as id from party_role
				where role = 'vendor' and (party_id = person.id or party_id = any(companies.ids)) having count(*) = 1
			) vendor on partner.id is null
		) p
	) people
`;

const filedFields = sql`e.body, e.authored, e.history, sent.date::text as date,
	d.id as deal_id, d.name as deal,
	people.entries->0 as sender, people.entries - 0 as recipients`;

const prefix = String.raw`(?:I(?:['’]m| am)[ \t]+)?(?:looping in|connecting you with|introducing you to)[ \t]+(?:(?:my|our|your|the)[ \t]+(?:lender|attorney|broker|contractor|architect|advisor)[ \t]+)?`;

function quotesFor(mail: FiledMail, name: string) {
	const pattern = new RegExp(
		String.raw`^[ \t]*(${prefix}${RegExp.escape(name.trim())}(?:[.!](?=\s|$)|(?=[ \t\r]*$)))`,
		"gimu",
	);
	return filedIntroductionRanges(mail).flatMap(({ start, end }) =>
		Array.from(mail.body.slice(start, end).matchAll(pattern), (match) => {
			const quote = match[1] ?? "";
			const at = start + match.index + match[0].length - quote.length;
			return { quote, start: at, end: at + quote.length };
		}),
	);
}

function findIntroduction(
	mail: FiledMail,
	accepts: (proof: ReturnType<typeof quotesFor>[number]) => boolean,
) {
	const named = mail.recipients.filter(
		(person) =>
			person.mail_name &&
			person.id !== mail.sender.id &&
			quotesFor(mail, person.mail_name).some(accepts),
	);
	const people = new Set(named.map(({ id }) => id));
	const [person] = named;
	if (people.size !== 1 || !person?.mail_name) return;
	const quote = quotesFor(mail, person.mail_name).find(accepts)?.quote;
	const roles = introductionOf(mail, person);
	return quote && roles
		? { ...roles, quote, deal_id: mail.deal_id }
		: undefined;
}

/** Who introduced whom when the email names `person`, from the roles on its current filing. */
function introductionOf(
	mail: FiledMail,
	person: Participant,
): Roles | undefined {
	if (!person.id || !mail.sender.id || person.id === mail.sender.id) return;
	const recipients = mail.recipients.filter(({ id }) => id !== mail.sender.id);
	const team = recipients.some(({ partner }) => partner);
	const clients = new Set(
		recipients.flatMap(({ client_id }) => (client_id ? [client_id] : [])),
	);
	const [client] = clients;
	if (
		mail.sender.partner &&
		person.vendor_id &&
		clients.size === 1 &&
		client &&
		client !== person.vendor_id
	)
		return {
			made_by: "team",
			vendor_id: person.vendor_id,
			introduced_party_id: client,
			introduced_by_user_id: mail.sender.partner,
		};
	if (
		team &&
		mail.sender.client_id &&
		person.vendor_id &&
		mail.sender.client_id !== person.vendor_id
	)
		return {
			made_by: "client",
			introduced_by_user_id: null,
			vendor_id: person.vendor_id,
			introduced_party_id: mail.sender.client_id,
		};
	if (
		team &&
		mail.sender.vendor_id &&
		person.client_id &&
		mail.sender.vendor_id !== person.id
	)
		return {
			made_by: "vendor",
			introduced_by_user_id: null,
			vendor_id: mail.sender.vendor_id,
			introduced_party_id: person.id,
		};
}

const notFound = () => new SaveRefusal(new Refusal(404, "not_found"));

export async function recordFiledIntroduction(
	tx: Transaction<DB>,
	proof: z.infer<typeof filedIntroductionProof>,
) {
	const {
		rows: [mail],
	} =
		await sql<FiledMail>`select ${filedFields}, ${mailRevision(sql.ref("e.activity_id"), ACTING_USER)} as revision
		from email e
		join email_mailbox m on m.activity_id = e.activity_id and m.user_id = ${ACTING_USER}
		${filing} where e.activity_id = ${proof.activity_id} for share of e`.execute(
			tx,
		);
	if (!mail) {
		const owned = await tx
			.selectFrom("email_mailbox")
			.select("activity_id")
			.where("activity_id", "=", proof.activity_id)
			.where("user_id", "=", ACTING_USER)
			.executeTakeFirst();
		if (!owned) throw notFound();
		return { found: false };
	}
	const result =
		mail.revision === proof.revision &&
		findIntroduction(
			mail,
			({ start, end }) => start === proof.start && end === proof.end,
		);
	if (!result) return { found: false };
	await sql`select queue_introduction(${proof.activity_id})`.execute(tx);
	// The judgment result belongs to the mailbox owner. The mail job can queue it but has no judgment read policy.
	await sql`select set_config('engine.job', '', true)`.execute(tx);
	const updated = await completeJudgment(tx, "answered", {
		introduced_on: mail.date,
		introductions: [result],
	})
		.where("kind", "=", "introduction")
		.where("activity_id", "=", proof.activity_id)
		.where("owner_user_id", "=", ACTING_USER)
		.executeTakeFirst();
	await sql`select set_config('engine.job', 'mail_capture', true)`.execute(tx);
	return { found: updated.numUpdatedRows === 1n };
}

const claimSource = sql`
	from doc_judgment_job j
	join email e on e.activity_id = j.activity_id and j.kind = 'introduction' and j.state = 'answered'
	${filing}
	join app_user mailbox on mailbox.id = j.owner_user_id
	cross join lateral (select j.result->'introductions'->0 as entry) finding
	left join party vendor on vendor.id = (entry->>'vendor_id')::uuid
	left join party introduced on introduced.id = (entry->>'introduced_party_id')::uuid
	cross join lateral (select case when e.conversation_id is not null then
		md5('filed-introduction:' || jsonb_build_array(e.conversation_id, entry->>'vendor_id',
			entry->>'made_by', entry->>'introduced_party_id')::text)::uuid end as attribution_id) thread
	left join lateral (
		select i.id from introduction i where i.confirmed
			and (i.id = thread.attribution_id or (i.vendor_id::text = entry->>'vendor_id' and i.made_by = entry->>'made_by'
			and i.introduced_party_id::text = entry->>'introduced_party_id'
			and (i.introduced_on is null or i.introduced_on = sent.date)))
		order by i.id limit 1
	) recorded on true
	left join introduction_dismissal dismissal on dismissal.activity_id = e.activity_id
		and dismissal.vendor_id::text = entry->>'vendor_id' and dismissal.made_by = entry->>'made_by'
		and dismissal.introduced_party_id::text = entry->>'introduced_party_id'`;

const claimFields = sql`${filedFields}, j.id, j.activity_id, j.result, mailbox.slug as mailbox_partner,
	jsonb_build_object('id', vendor.id, 'name', vendor.name) as vendor,
	jsonb_build_object('id', introduced.id, 'name', introduced.name) as introduced_party,
	thread.attribution_id, recorded.id as recorded_id, dismissal.activity_id is not null as dismissed`;

/** Neither recorded as an introduction nor dismissed. */
export const undecided = sql`(recorded.id is null and dismissal.activity_id is null)`;

type Candidate = FiledMail & {
	id: string;
	activity_id: string;
	result: unknown;
	mailbox_partner: Partner;
	vendor: Named;
	introduced_party: Named;
	attribution_id: string | null;
	recorded_id: string | null;
	dismissed: boolean;
};

/** The saved introduction as its email supports it now. Doc's quotes need not use the phrases `quotesFor` finds. */
function review(mail: Candidate) {
	const saved = judgment.safeParse(mail.result).data;
	if (!saved || saved.introduced_on !== mail.date) return;
	const [{ quote, deal_id: _savedDeal, ...expected }] = saved.introductions;
	const written = filedIntroductionRanges(mail).some(({ start, end }) =>
		mail.body.slice(start, end).includes(quote),
	);
	if (!written) return;
	const inbound = expected.made_by === "vendor";
	const person = mail.recipients.find((recipient) => {
		const roles = introductionOf(mail, recipient);
		if (!roles || sortedHash(roles) !== sortedHash(expected)) return false;
		// Doc may name the vendor's firm rather than its contact.
		return [recipient.mail_name, inbound ? null : mail.vendor.name].some(
			(name) => name && quoteNames(quote, name),
		);
	});
	if (!person) return;
	const fields = { ...expected, quote, deal_id: mail.deal_id };
	return {
		mail,
		fields,
		suggestion: {
			id: mail.id,
			version: sortedHash({ on: mail.date, ...fields }),
			maker: mail.sender.name,
			direction: fields.made_by,
			date: mail.date,
			deal: mail.deal,
			quote,
			from: inbound ? mail.sender.name : mail.introduced_party.name,
			to: person.name,
			recipients: mail.recipients.map(({ name }) => name),
		},
	};
}

export function isIntroductionRecord(
	record: string | undefined,
): record is string {
	const [kind, id, extra] = (record ?? "").split(":");
	return (
		(kind === "party" || kind === "deal") &&
		extra === undefined &&
		z.guid().safeParse(id).success
	);
}

/** The introductions still supported by their emails, newest first, from both partners' mailboxes. */
export async function readMailClaims(
	tx: Transaction<DB>,
	matches: RawBuilder<unknown>,
) {
	const { rows } = await sql<Candidate>`select ${claimFields} ${claimSource}
		where jsonb_array_length(j.result->'introductions') = 1 and ${matches}
		order by a.happened_at desc, j.id`.execute(tx);
	return rows.flatMap((mail) => review(mail) ?? []);
}

/** Only the partner's own mailbox holds back their vendor suggestions. */
export async function pendingIntroductionPairs(
	tx: Transaction<DB>,
	pairs: readonly { key: string; first: string[]; second: string[] }[],
) {
	const { rows } = await sql<Candidate & { pair_key: string }>`
		with pairs as (
			select * from jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb)
				as pair(key text, first text[], second text[])
		)
		select ${claimFields}, pair.key as pair_key ${claimSource}
		join pairs pair on (
			(entry->>'vendor_id' = any(pair.first) and entry->>'introduced_party_id' = any(pair.second))
			or (entry->>'vendor_id' = any(pair.second) and entry->>'introduced_party_id' = any(pair.first))
		)
		where j.owner_user_id = ${ACTING_USER} and ${undecided}`.execute(tx);
	return new Set(rows.filter(review).map((mail) => mail.pair_key));
}

export async function readFiledIntroductions(
	tx: Transaction<DB>,
	record: string,
) {
	const [kind, id] = record.split(":");
	const matches =
		kind === "deal"
			? sql`d.id = ${id}`
			: sql`(${id}::text in (entry->>'vendor_id', entry->>'introduced_party_id', entry->>'introduced_by_user_id'))`;
	const claims = await readMailClaims(tx, sql`${matches} and ${undecided}`);
	return { suggestions: claims.slice(0, 25).map((claim) => claim.suggestion) };
}

/** Reads a claim again under its vendor's lock. Row security lets the other partner read a judgment but never lock it. */
export async function lockMailClaim(tx: Transaction<DB>, id: string) {
	const read = async () => {
		const {
			rows: [mail],
		} =
			await sql<Candidate>`select ${claimFields} ${claimSource} where j.id = ${id}`.execute(
				tx,
			);
		if (!mail) throw notFound();
		return review(mail);
	};
	const found = await read();
	if (!found) return;
	const { vendor_id, introduced_party_id } = found.fields;
	// Take the same party locks and vendor lock as the existing introduction trigger.
	await sql`select from party where id in (${vendor_id}, ${introduced_party_id}) order by id limit 2 for key share`.execute(
		tx,
	);
	await sql`select pg_advisory_xact_lock(hashtextextended('introduction:' || ${vendor_id}::uuid::text, 0))`.execute(
		tx,
	);
	return read();
}

type MailClaim = NonNullable<ReturnType<typeof review>>;

/** Call under the vendor's lock. */
export async function recordMailClaim(
	tx: Transaction<DB>,
	{ mail, fields: { quote: _quote, ...fields } }: MailClaim,
) {
	if (mail.recorded_id) return mail.recorded_id;
	const { id } = await tx
		.insertInto("introduction")
		.values({
			...fields,
			...(mail.attribution_id && { id: mail.attribution_id }),
			maker_client_role: fields.made_by === "client" ? "client" : null,
			introduced_on: mail.date,
			source_job_id: mail.id,
			confirmed: true,
			changed_at: sql<string>`now()`,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	return id;
}

export async function confirmFiledIntroduction(
	tx: Transaction<DB>,
	request: { id: string; version: string },
) {
	const claim = await lockMailClaim(tx, request.id);
	if (
		!claim ||
		claim.mail.dismissed ||
		claim.suggestion.version !== request.version
	)
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	return { introduction_id: await recordMailClaim(tx, claim) };
}
