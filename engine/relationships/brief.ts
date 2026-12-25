import { type SqlBool, sql, type Transaction } from "kysely";
import type { Partner } from "../../shared/directory.ts";
import type {
	Fact,
	Named,
	PartySubject,
} from "../../shared/relationships-core.ts";
import type { ContactEvidence } from "../../shared/relationships-record.ts";
import type {
	BriefLine,
	Milestone,
	RefBody,
	SavedOutcome,
} from "../../shared/relationships-ref.ts";
import { Refusal } from "../answer.ts";
import { chicagoDay } from "../leads/follow-up-reads.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { today } from "./candidates.ts";
import { contactFact, readLastContact } from "./contact-evidence.ts";
import { type Link, linkOf, linkRecipient } from "./intro-facts.ts";
import { dayText, linkFact, partnerNames } from "./intro-options.ts";
import { dealOrigins } from "./origin.ts";

/** The part of a Referrals decision that a call needs, with the versions its two saves send back. */
type CallBrief = Pick<
	RefBody,
	"brief" | "outcomes" | "outcome_version" | "off_system_version"
>;

/** What `outcome` acts on. The brief and the save both build it here. */
export async function readOutcomeVersion(db: Transaction<DB>, party: string) {
	const outcomes = await db
		.selectFrom("referral_outcome")
		.select([
			"id",
			"kind",
			"deal_id",
			"milestone",
			"about_party_id",
			sql<string>`happened_on::text`.as("happened_on"),
		])
		.where("party_id", "=", party)
		.orderBy("id")
		.execute();
	return sortedHash({ kind: "outcome", party_id: party, outcomes });
}

/** What `off-system` acts on. Undefined when the party is not a vendor. */
export async function readOffSystem(db: Transaction<DB>, party: string) {
	const vendor = await db
		.selectFrom("party_role")
		.select("off_system")
		.where("party_id", "=", party)
		.where("role", "=", "vendor")
		.executeTakeFirst();
	return (
		vendor && {
			...vendor,
			version: sortedHash({ kind: "off_system", party_id: party, ...vendor }),
		}
	);
}

const named = (alias: string) =>
	sql<Named>`jsonb_build_object('id', ${sql.ref(`${alias}.id`)}, 'name', ${sql.ref(`${alias}.name`)})`;

async function readOutcomes(db: Transaction<DB>, party: string) {
	const { rows } = await sql<{ outcome: SavedOutcome }>`
		select jsonb_build_object('id', o.id, 'kind', o.kind, 'happened_on', o.happened_on, 'partner', partner.slug)
			|| case when o.kind = 'thanked'
				then jsonb_build_object('deal', ${named("d")}, 'milestone', o.milestone)
				else jsonb_build_object('about', ${named("about")}) end as outcome
		from referral_outcome o
		left join deal d on d.id = o.deal_id
		left join party about on about.id = o.about_party_id
		left join app_user partner on partner.id = coalesce(o.changed_for_user_id, o.changed_by_user_id)
			and partner.is_account_partner
		where o.party_id = ${party}
		order by o.happened_on desc, o.changed_at desc, o.id
	`.execute(db);
	return rows.map(({ outcome }) => outcome);
}

type Unthanked = {
	deal: Named;
	client: string;
	milestone: Milestone;
	on: string;
	answered_on: string;
	answered_by: Partner | null;
};

async function readUnthanked(db: Transaction<DB>, party: string) {
	const { rows } = await sql<Unthanked>`
		select ${named("d")} as deal, client.name as client, reached.milestone, reached."on"::text,
			${chicagoDay(sql.ref("o.answered_at"))}::text as answered_on, partner.slug as answered_by
		from ${dealOrigins} o
		join deal d on d.id = o.deal_id
		join party client on client.id = o.client_party_id
		left join app_user partner on partner.id = o.answered_by and partner.is_account_partner
		left join deal_state state on state.deal_id = d.id and state.cohort = 'closed_won'
		cross join lateral (
			values ('opened', ${chicagoDay(sql.ref("d.created_at"))}), ('closed', state.closed_on)
		) reached(milestone, "on")
		where o.source_party_id = ${party} and reached."on" <= ${today}
			and not exists (select from referral_outcome thanks where thanks.kind = 'thanked'
				and (thanks.deal_id, thanks.milestone) = (d.id, reached.milestone))
		order by reached."on" desc, reached.milestone, d.id
		limit 1
	`.execute(db);
	return rows[0];
}

type Reply = { about: Named; fact: Fact };

const unanswered = (party: string, about: string) =>
	sql<SqlBool>`not exists (select from referral_outcome reply
		where reply.party_id = ${party} and reply.about_party_id = ${sql.ref(about)})`;

/** An ask to the connector records its own answer, so an offer already asked about waits for no other. */
async function readOffer(db: Transaction<DB>, source: Named) {
	const { rows } = await sql<{ about: Named; link: Link }>`
		select ${named("about")} as about, ${linkOf} as link
		from party_link l join party about on about.id = l.other_party_id ${linkRecipient}
		where l.kind = 'can_introduce' and l.party_id = ${source.id}
			and (l.started_on is null or l.started_on <= ${today}) and l.ended_on is null
			and ${unanswered(source.id, "l.other_party_id")}
			and not exists (select from connector_ask ask where ask.response is distinct from 'step_closed'
				and (ask.connector_party_id, ask.target_party_id) = (l.party_id, l.other_party_id))
		order by l.started_on desc nulls last, l.id
		limit 1
	`.execute(db);
	return rows.map(
		({ about, link }): Reply => ({
			about,
			fact: linkFact(link, source.name, about.name),
		}),
	);
}

type Introduced = {
	id: string;
	about: Named;
	made_by: "vendor" | "team";
	on: string | null;
	introduced_by: Partner | null;
	recorded_by: Partner | null;
};

const introductionFact = (row: Introduced, source: string): Fact => ({
	id: `introduction:${row.id}`,
	text:
		row.made_by === "vendor"
			? `${source} introduced ${row.about.name} to us.`
			: `${row.introduced_by ? partnerNames[row.introduced_by] : "Our team"} introduced ${source} and ${row.about.name}.`,
	on: row.on,
	precision: row.on ? "day" : "unknown",
	trust: "recorded",
	partner: row.recorded_by,
});

/** Introductions this source made to us, and ones we made for them. */
async function readIntroduction(db: Transaction<DB>, source: Named) {
	const { rows } = await sql<Introduced>`
		select i.id, ${named("about")} as about, i.made_by, i.introduced_on::text as "on",
			maker.slug as introduced_by, recorder.slug as recorded_by
		from introduction i
		join party about on about.id = case when i.vendor_id = ${source.id} then i.introduced_party_id else i.vendor_id end
		left join app_user maker on maker.id = i.introduced_by_user_id and maker.is_account_partner
		left join app_user recorder on recorder.id = coalesce(i.changed_for_user_id, i.changed_by_user_id)
			and recorder.is_account_partner
		where i.confirmed and (i.introduced_on is null or i.introduced_on <= ${today})
			and ((i.vendor_id = ${source.id} and i.made_by in ('vendor', 'team'))
				or (i.introduced_party_id = ${source.id} and i.made_by = 'team'))
			and ${unanswered(source.id, "about.id")}
		order by i.introduced_on desc nulls last, i.id
		limit 1
	`.execute(db);
	return rows.map(
		(row): Reply => ({
			about: row.about,
			fact: introductionFact(row, source.name),
		}),
	);
}

const thankLine = (
	{ deal, client, milestone, on, answered_on, answered_by }: Unthanked,
	source: string,
): BriefLine => ({
	kind: "thank",
	text: `Thank ${source} for ${deal.name}. It ${milestone} on ${dayText(on)}.`,
	fact: {
		id: `origin:${deal.id}`,
		text: `${source} referred ${client}.`,
		on: answered_on,
		precision: "day",
		trust: "recorded",
		partner: answered_by,
	},
	chips: [
		{
			label: "Thanked",
			outcome: { kind: "thanked", deal_id: deal.id, milestone },
		},
	],
});

const replyLine = ({ about, fact }: Reply): BriefLine => ({
	kind: "reply",
	text: `${fact.text} Ask where things stand.`,
	fact,
	chips: [
		{
			label: "Interested",
			outcome: { kind: "interested", about_party_id: about.id },
		},
		{
			label: "Not now",
			outcome: { kind: "not_now", about_party_id: about.id },
		},
	],
});

/** Without a contact, the line rests on what ties them to us. With neither, there is nothing to say. */
function checkInLine(
	source: string,
	contact: ContactEvidence | null,
	tie: Fact | undefined,
): BriefLine | undefined {
	const fact = contact ? contactFact(contact) : tie;
	const last = contact
		? `Last shared contact was ${dayText(contact.on)}.`
		: "No shared contact on record.";
	return (
		fact && {
			kind: "check_in",
			text: `Check in with ${source}. ${last}`,
			fact,
			chips: [],
		}
	);
}

export async function readCallBrief(
	db: Transaction<DB>,
	{ id }: PartySubject,
): Promise<CallBrief | Refusal> {
	const source = await db
		.selectFrom("party")
		.select(["id", "name"])
		.where("id", "=", id)
		.executeTakeFirst();
	if (!source) return new Refusal(404, "not_found");
	const [
		outcomes,
		outcome_version,
		vendor,
		unthanked,
		offers,
		introductions,
		contact,
	] = await Promise.all([
		readOutcomes(db, id),
		readOutcomeVersion(db, id),
		readOffSystem(db, id),
		readUnthanked(db, id),
		readOffer(db, source),
		readIntroduction(db, source),
		readLastContact(db, id),
	]);
	const off_system = vendor?.off_system ?? false;
	const [reply] = [...introductions, ...offers].sort((a, b) =>
		(b.fact.on ?? "").localeCompare(a.fact.on ?? ""),
	);
	const thank = unthanked && thankLine(unthanked, source.name);
	const answer = reply && replyLine(reply);
	const checkIn = off_system
		? undefined
		: checkInLine(source.name, contact, thank?.fact ?? answer?.fact);
	return {
		brief: {
			lines: [thank, answer, checkIn].filter((line) => line !== undefined),
			off_system,
		},
		outcomes,
		outcome_version,
		off_system_version: vendor?.version ?? null,
	};
}
