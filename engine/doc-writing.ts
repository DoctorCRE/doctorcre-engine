import { sql, type Transaction } from "kysely";
import type { DraftText } from "../shared/doc.ts";
import type {
	ComposeClaim,
	ComposeTarget,
	EmailRewrite,
	Facts,
	NewRecord,
	Reader,
	Writing,
	WritingGuidance,
} from "../shared/doc-writing.ts";
import { storedSelfNote } from "./activity/filing-evidence.ts";
import { isoMillis, Refusal } from "./answer.ts";
import { heldEmails } from "./contact-holds.ts";
import { partnerAddress } from "./deals/attention.ts";
import { checkDocEmailDestination, draftRow } from "./doc-email.ts";
import { emailRecord, targetRef } from "./doc-email-draft.ts";
import {
	checkMandatoryActionRules,
	checkMandatoryProposalTemplate,
	emailDeals,
} from "./doc-knowledge-gates.ts";
import { readDocMail } from "./doc-mail.ts";
import { readDocClaimPreferences } from "./doc-preferences.ts";
import { readDocRecord } from "./doc-reads.ts";
import { outboundEdits } from "./doc-rewrite-prompt.ts";
import { claimGuidance } from "./doc-task-guidance.ts";
import { groupThreadRows } from "./home-email-thread.ts";
import { beforeEmailHistory } from "./leads/email-history.ts";
import type { DB } from "./next-database.d.ts";
import { otherPartnerEmail } from "./partner-email.ts";
import { sortedHash } from "./save.ts";

type Tx = Transaction<DB>;
type Mail = {
	activity_id: string;
	message_id: string | null;
	conversation_id: string | null;
	exact_happened_at: string;
	at: string;
	sender: string;
	own: boolean;
	subject: string;
	body: string;
	authored: string | null;
	recipients: string[];
	covered: boolean;
};
const missing = new Refusal(404, "not_found");
const changed = new Refusal(409, "draft_changed");
const GUIDANCE_TITLE_MAX = 240;
const GUIDANCE_NOTES_MAX = 1000;
const WRITER_GUIDANCE_LIMIT = 5;

function boundText(value: string, max: number) {
	const trimmed = value.trim();
	if (trimmed.length <= max) return trimmed;
	const cut = trimmed.slice(0, max);
	return cut.isWellFormed() ? cut : cut.slice(0, -1);
}

function writerGuidance(
	task: Awaited<ReturnType<typeof claimGuidance>>["packet"]["task_guidance"],
): WritingGuidance[] {
	return (task?.guidance ?? [])
		.slice(0, WRITER_GUIDANCE_LIMIT)
		.map((item) => {
			const body =
				item.notes ??
				(item.measure && item.amount
					? `${item.measure}: ${item.amount}${item.unit ? ` ${item.unit}` : ""}`
					: "");
			return {
				title: boundText(item.title, GUIDANCE_TITLE_MAX),
				notes: boundText(body, GUIDANCE_NOTES_MAX),
			};
		})
		.filter(({ title, notes }) => title.length > 0 || notes.length > 0);
}

async function destination(tx: Tx, owner: string, id: string) {
	const {
		rows: [row],
	} = await sql<{
		activity_id: string;
		conversation_id: string | null;
		to_address: string;
		cc: string | null;
		name: string | null;
		subject: string;
		body: string;
		frozen: boolean;
	}>`
		select e.activity_id,e.conversation_id,d.subject,d.body,
			exists(select from reply_draft_release r where r.draft_id=d.id and r.cancelled_at is not null) as frozen,
			coalesce((select er.address from email_recipient er
				where er.activity_id=e.activity_id and er.kind='to'
					and exists(select from party_email pe where pe.party_id=m.user_id and pe.address=e.sender)
					and not ${partnerAddress("er.address")}
				order by er.position limit 1),e.sender) as to_address,
			${otherPartnerEmail(sql.ref("m.user_id"))} as cc,
			case when not exists(select from party_email pe where pe.party_id=m.user_id and pe.address=e.sender)
				then e.sender_name end as name
		from reply_draft d join email e on e.activity_id=d.email_activity_id
		join email_mailbox m on m.activity_id=e.activity_id and m.user_id=knowledge_partner()
		where d.id=${id} and d.owner_user_id=m.user_id and m.user_id=${owner}
	`.execute(tx);
	return row;
}

export async function writingThread(
	tx: Tx,
	owner: string,
	id: string,
	addresses: string[],
) {
	const { rows } = await sql<Mail>`
		with source as (
			select e.activity_id,e.conversation_id
			from email e join email_mailbox sm on sm.activity_id=e.activity_id and sm.user_id=knowledge_partner()
			where e.activity_id=${id} and sm.user_id=${owner}
		)
		select e.activity_id,e.message_id,e.conversation_id,e.sender,e.subject,
			a.happened_at::text as exact_happened_at,${isoMillis(sql.ref("a.happened_at"))} as at,
			exists(select from party_email pe where pe.party_id=m.user_id and pe.address=e.sender) as own,
			audience.recipients,coverage.covered,
			case when coverage.covered then e.authored end as authored,
			encode(sha256(convert_to(regexp_replace(btrim(e.body), '[[:space:]]+', ' ', 'g'),'UTF8')),'hex') as body
		from source
		join lateral (
			select * from email where conversation_id=source.conversation_id
			union all
			select * from email where source.conversation_id is null and activity_id=source.activity_id
		) e on true
		join email_mailbox m on m.activity_id=e.activity_id and m.user_id=knowledge_partner()
		join activity a on a.id=e.activity_id
		cross join lateral (select array(select r.address::text from email_recipient r
			where r.activity_id=e.activity_id and r.kind in ('to','cc') order by r.position) as recipients) audience
		cross join lateral (select ${addresses}::text[] <@ array_prepend(e.sender::text,audience.recipients) as covered) coverage
		where m.user_id=${owner}
		order by a.happened_at,a.id
	`.execute(tx);
	return rows;
}

type AuthoredMail = Mail & { authored: string };
function eligible(m: Mail): m is AuthoredMail {
	return (
		!!m.authored?.trim() &&
		m.covered &&
		beforeEmailHistory(m.authored) === m.authored &&
		!/^(?:fw|fwd):/i.test(m.subject)
	);
}

function assemble(visible: AuthoredMail[], id: string, addresses: string[]) {
	const source = visible.find((m) => m.activity_id === id);
	const thread: Facts["thread"] = [];
	if (!source) return thread;
	const { groups } = groupThreadRows(visible, (m) => m === source, id);
	let room = 24000;
	for (const { display: m } of groups.reverse()) {
		room -= [...m.authored].length;
		if (room < 0 || thread.length === 11) break;
		thread.unshift({
			from: m.own
				? "sender"
				: addresses.includes(m.sender)
					? "reader"
					: "other",
			at: m.at,
			text: m.authored,
		});
	}
	return thread;
}

async function readersFor(tx: Tx, addresses: string[], name: string | null) {
	const { rows } = await sql<Reader>`
		select coalesce(case when count(distinct p.id)=1 then min(p.name) end,
			case when n=1 and position('@' in ${name}::text)=0 then nullif(btrim(${name}::text),'') end,'Reader') as name,
			case when bool_or(u.is_account_partner) then 'internal'
				when count(distinct p.id)=1 and count(distinct r.role)=1 then min(r.role) else 'other' end as role
		from unnest(${addresses}::text[]) with ordinality a(address,n)
		left join party_email pe on pe.address=a.address left join party p on p.id=pe.party_id
		left join app_user u on u.id=p.id left join party_role r on r.party_id=p.id and r.role in ('client','vendor','lead')
		group by n order by n limit ${addresses.length}
	`.execute(tx);
	return rows;
}

type Match = {
	audience: Reader["role"];
	purpose: string;
	address: string;
	source: string;
	conversation: string | null;
	depth: number;
};

export async function styleFor(
	tx: Tx,
	owner: string,
	match: Match | null,
	claim: boolean,
) {
	const {
		rows: [profile],
	} = await sql<{ id: string; sample: string | null }>`
		select id,${claim ? sql`sample` : sql`null`} as sample from doc_voice_house where kind='profile'
	`.execute(tx);
	const style: Writing["style"] = {
		profile: profile?.sample ?? null,
		examples: [],
	};
	const ids: string[] = profile ? [profile.id] : [];
	if (!match) return { ids, style };
	const { audience, purpose, address, source, conversation, depth } = match;
	const { rows } = await sql<{
		id: string;
		sample: string | null;
	}>`
		with candidates as (
			select id,sample,true as house,purpose=${purpose} as exact,false as same_reader,0 as distance
			from doc_voice_house where kind='example' and audience=${audience}
				and not exists(select from doc_voice_curator)
			union all
			select v.id,v.sample,false,v.purpose=${purpose},
				exists(select from email_recipient r where r.activity_id=e.activity_id and r.address=${address}),
				abs(${depth}-(select count(*) from email prior
					join email_mailbox pm on pm.activity_id=prior.activity_id and pm.user_id=knowledge_partner()
					join activity pa on pa.id=prior.activity_id
					where prior.conversation_id=e.conversation_id and (pa.happened_at,pa.id)<(a.happened_at,a.id)))
			from doc_voice_private v join email e on e.activity_id=v.activity_id
			join email_mailbox m on m.activity_id=e.activity_id and m.user_id=knowledge_partner()
			join party_email pe on pe.party_id=m.user_id and pe.address=e.sender
			join activity a on a.id=e.activity_id
			where v.owner_user_id=m.user_id and m.user_id=${owner} and v.audience=${audience}
				and e.activity_id<>${source} and (${conversation}::text is null or e.conversation_id is distinct from ${conversation})
		), normalized as (
			select *,lower(btrim(regexp_replace(normalize(sample,NFKC),'[[:space:]]+',' ','g'))) as words
			from candidates
		), ranked as (
			select distinct on (house,words) * from normalized
			order by house,words,exact desc,same_reader desc,distance,id
		), shared as (
			select * from ranked where house order by exact desc,id limit 3
		), personal as (
			select * from ranked where not house and words not in (select words from shared)
			order by exact desc,same_reader desc,distance,id
			limit case when exists(select from doc_voice_curator) then 5 else 2 end
		)
		select id,${claim ? sql`sample` : sql`null`} as sample
		from (select * from shared union all select * from personal) selected
		order by house desc,exact desc,same_reader desc,distance,id
	`.execute(tx);
	for (const row of rows) {
		ids.push(row.id);
		if (row.sample) style.examples.push(row.sample);
	}
	return { ids, style };
}

export async function readHouseProseGuidance(tx: Tx) {
	const { rows } = await sql<{
		item_id: string;
		version: number;
		kind: string;
		title: string;
		notes: string;
	}>`
		select r.item_id, r.version, i.kind, r.title, r.notes
		from knowledge_item i
		cross join lateral live_knowledge_revision(i.id) r
		join knowledge_revision_topic t using (item_id, version)
		where i.id in ('d0c00001-0000-4000-8000-000000000017', 'd0c00001-0000-4000-8000-000000000018')
			and i.kind = 'procedure' and i.private_to_user_id is null
			and t.topic = 'doc_behavior'
			and r.last_checked_on + 365 > knowledge_business_day()
			and nullif(btrim(r.notes), '') is not null
			and not exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version))
			and not exists (
				select from knowledge_source s cross join app_user u
				where (s.item_id, s.version) = (r.item_id, r.version) and u.is_account_partner
					and not knowledge_source_accessible_to(u.id, s.activity_id, s.document_id, s.deal_id)
			)
		order by i.id
		limit 2
	`.execute(tx);
	return rows;
}

async function emailStyle(
	tx: Tx,
	owner: string,
	match: Match | null,
	claim: boolean,
) {
	const { ids, style } = await styleFor(tx, owner, match, claim);
	const house = await readHouseProseGuidance(tx);
	ids.push(...house.map(({ item_id, version }) => `${item_id}:${version}`));
	if (claim && house.length) {
		const prose = house
			.map(({ notes }) => boundText(notes, GUIDANCE_NOTES_MAX))
			.join("\n");
		// Installed links already accept the profile even when all five task guidance slots are used.
		style.profile = [`Approved house prose\n${prose}`, style.profile]
			.filter(Boolean)
			.join("\n\n");
	}
	return { ids, style };
}

const salutation =
	/^(?:thanks(?: again)?|thank you|best|(?:(?:best|warm|kind) )?regards|sincerely|cheers|appreciate it|warmly)[,!.\s-]*$/i;
const signatureSuffix = /\b(?:inc|llc|ltd|corp|co|jr|sr|esq|[a-z])\.$/i;

function closing(body: string, sender: string) {
	const lines = [...body.matchAll(/[^\n]+/g)].filter(([line]) => line.trim());
	for (const line of lines.slice(1).slice(-5).reverse()) {
		const text = line[0].trim();
		if (salutation.test(text)) return body.slice(line.index);
		if (
			/[!?]$/.test(text) ||
			(text.endsWith(".") &&
				!signatureSuffix.test(text) &&
				/\s(?!(?:of|the|and|for|at|in) )\p{Ll}/u.test(text))
		)
			break;
	}
	const last = lines.at(-1);
	const name = last?.[0].trim();
	return last && (name === sender || name === sender.split(" ")[0])
		? body.slice(last.index)
		: null;
}

const proposal = (id: string, copy: DraftText) => ({
	kind: "reply_draft",
	target: { ref: { kind: "email", id } },
	subject: copy.subject,
	body: copy.body,
});
export function mandatoryTemplate(
	tx: Tx,
	id: string,
	copy: DraftText,
	instruction: string,
) {
	return checkMandatoryProposalTemplate(
		tx,
		proposal(id, copy),
		null,
		undefined,
		instruction,
	);
}

async function linkedFacts(tx: Tx, owner: string, id: string, ask: string) {
	const ids = await emailDeals(tx, id);
	const [deal] = ids;
	if (!deal || ids.length > 1)
		return { ids, allowed: [], ambiguous: ids.length > 1 };
	const record = await readDocRecord(
		tx,
		{ ref: { kind: "deal", id: deal }, label: "", href: "" },
		owner,
	);
	if (!record || !("critical_dates" in record)) return missing;
	return { ids, ...dealFacts(record, ask) };
}
function dealFacts(
	record: Extract<
		NonNullable<Awaited<ReturnType<typeof readDocRecord>>>,
		{ critical_dates: unknown }
	>,
	ask: string,
) {
	const phase = record.phase;
	const allowed: string[] = [];
	if (phase && /\b(?:stage|phase)\b/i.test(ask)) allowed.push(phase);
	const dates = record.critical_dates
		.filter(
			(d) =>
				d.status === "open" &&
				!d.review_reason &&
				d.kind !== "other" &&
				ask.toLowerCase().includes(d.kind.replaceAll("_", " ")),
		)
		.map(({ id, kind, due_on, updated_at }) => ({
			id,
			kind,
			due_on,
			updated_at,
		}));
	for (const date of dates)
		allowed.push(`${date.kind.replaceAll("_", " ")} ${date.due_on}`);
	return {
		phase,
		dates,
		allowed,
		ambiguous: new Set(dates.map((d) => d.kind)).size !== dates.length,
	};
}

async function replyFacts(
	tx: Tx,
	owner: string,
	target: Extract<EmailRewrite["target"], { kind: "reply" }>,
	input: DraftText & { instruction: string },
	facts: Facts,
	ask: string,
) {
	const source = await destination(tx, owner, target.draft_id);
	if (!source) return missing;
	if (source.frozen) return changed;
	const addresses = [source.to_address, ...(source.cc ? [source.cc] : [])];
	const id = source.activity_id;
	const mailbox = await writingThread(tx, owner, id, addresses);
	const index = mailbox.findIndex((m) => m.activity_id === id);
	const exact = mailbox[index];
	if (!exact) return missing;
	if (
		exact.conversation_id !== source.conversation_id ||
		mailbox.slice(index + 1).some(eligible)
	)
		return changed;
	if ((await heldEmails(addresses).execute(tx)).rows.length) return changed;
	const prior = mailbox.slice(0, index).filter(eligible);
	const rows = eligible(exact) ? [...prior, exact] : prior;
	facts.thread = assemble(rows, id, addresses);
	facts.incomplete = facts.thread.length < index + 1;
	facts.readers = await readersFor(tx, addresses, source.name);
	const attachments = await tx
		.selectFrom("reply_draft_document as r")
		.innerJoin("document as d", "d.id", "r.document_id")
		.select(["d.id", "d.name", "d.version", "d.sha256"])
		.where("r.reply_draft_id", "=", target.draft_id)
		.orderBy("d.id")
		.execute();
	facts.attachments = attachments.map((d) => d.name);
	const guidance = await claimGuidance(tx, {
		kind: "reply_draft",
		id: target.draft_id,
	});
	const rules = await checkMandatoryActionRules(
		tx,
		proposal(id, input),
		null,
		{},
	);
	const template = await mandatoryTemplate(tx, id, input, input.instruction);
	const deals = await linkedFacts(tx, owner, id, ask);
	if (deals instanceof Refusal) return deals;
	facts.allowed = deals.allowed;
	const clarify =
		!source.cc ||
		!facts.thread.length ||
		deals.ambiguous ||
		!!template ||
		!!rules.length ||
		guidance.packet.task_guidance?.status === "review";
	return {
		clarify,
		guidance: writerGuidance(guidance.packet.task_guidance),
		sourceId: id,
		match: {
			audience: facts.readers[0]?.role ?? "other",
			purpose: exact.own ? "follow_up" : "reply",
			address: source.to_address,
			source: id,
			conversation: source.conversation_id,
			depth: prior.length,
		},
		evidence: {
			addresses,
			attachments,
			source,
			thread: {
				latest: id,
				rows,
				incomplete: facts.incomplete,
			},
			deals,
			guidance: {
				digest: guidance.digest,
				rules,
				template: template?.template_key ?? null,
			},
		},
	};
}

export async function writingBasis(
	tx: Tx,
	owner: string,
	target: Exclude<EmailRewrite["target"], { kind: "proposal" }>,
	input: DraftText & { instruction: string },
	claim = false,
) {
	if (target.kind === "doc_email")
		return polishEmail(tx, owner, target, input, claim);
	const actor = await tx
		.selectFrom("party")
		.select("name")
		.where("id", "=", sql<string>`knowledge_partner()`)
		.where("id", "=", owner)
		.executeTakeFirst();
	if (!actor) return missing;
	const { instruction, ...current } = input;
	const { ask, required } = outboundEdits(instruction);
	const facts: Facts = {
		sender: actor.name,
		readers: [],
		thread: [],
		incomplete: false,
		allowed: [],
		required,
		attachments: [],
		signoff: closing(input.body, actor.name),
	};
	const reply =
		target.kind === "reply"
			? await replyFacts(tx, owner, target, input, facts, ask)
			: null;
	if (reply instanceof Refusal) return reply;
	const { ids, style } = await emailStyle(
		tx,
		owner,
		reply?.match ?? null,
		claim,
	);
	const length = await draftLength(tx);
	const notes = reply?.guidance ?? [];
	const writing: Writing = {
		mode: "rewrite",
		current,
		instruction,
		draft_length: length,
		facts,
		style,
		...(notes.length > 0 && { guidance: notes }),
	};
	const basis = sortedHash({
		owner,
		target,
		...reply?.evidence,
		facts,
		length,
		styleIds: ids,
	});
	return {
		writing,
		ref: undefined,
		sourceId: reply?.sourceId,
		clarify: reply?.clarify ?? false,
		stamp: { basis, scope: reply ? "saved" : "local" },
	};
}

export async function replySource(tx: Tx, owner: string, id: string) {
	const destination = await tx
		.selectFrom("email as e")
		.innerJoin("email_mailbox as m", "m.activity_id", "e.activity_id")
		.where("e.activity_id", "=", id)
		.where("m.user_id", "=", owner)
		.where("m.user_id", "=", sql<string>`knowledge_partner()`)
		.where(sql<boolean>`not ${storedSelfNote(sql.val(id))}`)
		.select(["e.sender", otherPartnerEmail(sql.ref("m.user_id")).as("cc")])
		.executeTakeFirst();
	if (!destination) return missing;
	const { sender, cc } = destination;
	if (!cc || cc === sender) return changed;
	const addresses = [sender, cc];
	if ((await heldEmails(addresses).execute(tx)).rows.length) return changed;
	const rows = await writingThread(tx, owner, id, addresses);
	const exact = rows.find((row) => row.activity_id === id);
	if (!exact || exact.own) return missing;
	const visible = rows.filter(eligible);
	const { source, groups } = groupThreadRows(visible, () => false, id);
	if (source && source !== exact) return changed;
	const mail = await readDocMail(tx, owner, id, {
		showThread: false,
		searched: false,
	});
	if (!mail) return missing;
	return {
		mail,
		addresses,
		exact,
		rows,
		visible,
		latest: groups.at(-1)?.display === exact,
		sender,
		cc,
	};
}

export async function workbenchMail(tx: Tx, owner: string, id: string) {
	const result = await replySource(tx, owner, id);
	if (!(result instanceof Refusal) && eligible(result.exact))
		return result.mail.record;
}

export async function firstReply(
	tx: Tx,
	owner: string,
	target: Extract<ComposeTarget, { kind: "email" }>,
	instruction: string,
	claim = false,
) {
	const { id } = target;
	const source = await replySource(tx, owner, id);
	if (source instanceof Refusal) return source;
	const { mail, exact, addresses, rows, visible, latest } = source;
	if (!latest && eligible(exact)) return changed;
	const actor = await tx
		.selectFrom("party")
		.select("name")
		.where("id", "=", owner)
		.executeTakeFirstOrThrow();
	const { ask, required } = outboundEdits(instruction);
	const thread = assemble(visible, id, addresses);
	const readers = await readersFor(tx, addresses, mail.sender);
	const deals = await linkedFacts(tx, owner, id, ask);
	if (deals instanceof Refusal) return deals;
	const guidance = await claimGuidance(tx, target);
	const rules = await checkMandatoryActionRules(
		tx,
		{ kind: "reply_draft", target: { ref: { kind: "email", id } } },
		target,
		{},
	);
	const { ids, style } = await emailStyle(
		tx,
		owner,
		{
			audience: readers[0]?.role ?? "other",
			purpose: "reply",
			address: exact.sender,
			source: id,
			conversation: exact.conversation_id,
			depth: visible.length - 1,
		},
		claim,
	);
	const facts: Facts = {
		sender: actor.name,
		readers,
		thread,
		incomplete: thread.length < rows.length,
		allowed: deals.allowed,
		required,
		attachments: [],
		signoff: actor.name,
	};
	const length = await draftLength(tx);
	const notes = writerGuidance(guidance.packet.task_guidance);
	const writing: ComposeClaim["writing"] = {
		mode: "reply",
		current: null,
		instruction,
		draft_length: length,
		facts,
		style,
		...(notes.length > 0 && { guidance: notes }),
	};
	const basis = sortedHash({
		owner,
		target,
		addresses,
		rows,
		facts,
		deals,
		guidance: guidance.digest,
		rules,
		length,
		styleIds: ids,
	});
	const clarify =
		!thread.length ||
		deals.ambiguous ||
		!!rules.length ||
		guidance.packet.task_guidance?.status === "review";
	return { basis, writing, mail, guidance, deals, clarify };
}

export async function draftLength(tx: Tx): Promise<Writing["draft_length"]> {
	const value = (await readDocClaimPreferences(tx)).find(
		(p) => p.key === "draft_length",
	)?.value;
	return value === "short" || value === "detailed" ? value : "standard";
}

export function emailTemplate(
	tx: Tx,
	ref: NewRecord,
	copy: DraftText,
	instruction: string,
) {
	return checkMandatoryProposalTemplate(
		tx,
		{
			kind: "new_email",
			target: { ref },
			subject: copy.subject,
			body: copy.body,
		},
		ref,
		undefined,
		instruction,
	);
}

export async function newEmail(
	tx: Tx,
	owner: string,
	ref: NewRecord,
	recipient: string,
	instruction: string,
	claim = false,
) {
	const record = await emailRecord(tx, owner, ref);
	if (!record) return missing;
	const { source, contacts, cc, deal, revision } = record;
	const selected = contacts.filter((c) => c.address === recipient);
	const [reader] = selected;
	if (!reader || !cc) return changed;
	const actor = await tx
		.selectFrom("party")
		.select("name")
		.where("id", "=", owner)
		.executeTakeFirstOrThrow();
	const { ask, required } = outboundEdits(instruction);
	const details = deal ? dealFacts(deal, ask) : undefined;
	const context = { ...ref, email_workbench: { recipient } };
	const guidance = await claimGuidance(tx, context);
	const rules = await checkMandatoryActionRules(
		tx,
		{ kind: "new_email", target: { ref } },
		context,
		{},
	);
	const audience: Reader["role"] =
		ref.kind !== "deal"
			? ref.kind
			: reader.role === "client_contact" || reader.role === "client"
				? "client"
				: "other";
	const readers = await readersFor(tx, [cc], null);
	readers.unshift({ name: reader.name, role: audience });
	const { ids, style } = await emailStyle(
		tx,
		owner,
		{
			audience,
			purpose: "first",
			address: recipient,
			source: ref.id,
			conversation: null,
			depth: 0,
		},
		claim,
	);
	const facts: Facts = {
		sender: actor.name,
		readers,
		thread: [],
		incomplete: false,
		allowed: details?.allowed ?? [],
		required,
		attachments: [],
		signoff: actor.name,
	};
	const length = await draftLength(tx);
	const notes = writerGuidance(guidance.packet.task_guidance);
	const writing: ComposeClaim["writing"] = {
		mode: "new",
		current: null,
		instruction,
		draft_length: length,
		facts,
		style,
		...(notes.length > 0 && { guidance: notes }),
	};
	const basis = sortedHash({
		owner,
		ref,
		selected,
		cc,
		revision,
		details,
		facts,
		guidance: guidance.digest,
		rules,
		length,
		styleIds: ids,
	});
	const clarify =
		!!details?.ambiguous ||
		!!rules.length ||
		guidance.packet.task_guidance?.status === "review";
	return { source, guidance, basis, writing, clarify };
}

async function polishEmail(
	tx: Tx,
	owner: string,
	target: Extract<EmailRewrite["target"], { kind: "doc_email" }>,
	input: DraftText & { instruction: string },
	claim: boolean,
) {
	const draft = await draftRow(tx, target.draft_id);
	if (!draft) return missing;
	const [recipient] = draft.recipients;
	if (
		!recipient ||
		draft.recipients.length !== 1 ||
		(await checkDocEmailDestination(tx, draft, draft.recipients))
	)
		return changed;
	const ref = targetRef.parse({ kind: draft.target_kind, id: draft.target_id });
	const { instruction, ...copy } = input;
	const current = await newEmail(tx, owner, ref, recipient, instruction, claim);
	if (current instanceof Refusal) return current;
	const attachments = await tx
		.selectFrom("document")
		.select(["id", "name", "version", "sha256"])
		.where(sql<boolean>`id=any(${draft.document_ids}::uuid[])`)
		.limit(draft.document_ids.length)
		.orderBy("id")
		.execute();
	if (attachments.length !== draft.document_ids.length) return changed;
	const facts = {
		...current.writing.facts,
		attachments: attachments.map((d) => d.name),
		signoff: closing(copy.body, current.writing.facts.sender),
	};
	const writing = {
		...current.writing,
		current: copy,
		mode: "rewrite" as const,
		facts,
	};
	const template = await emailTemplate(tx, ref, copy, instruction);
	return {
		writing,
		ref,
		sourceId: undefined,
		clarify: current.clarify || !!template,
		stamp: {
			scope: "saved",
			basis: sortedHash({
				target,
				basis: current.basis,
				attachments,
				template,
			}),
		},
	};
}
