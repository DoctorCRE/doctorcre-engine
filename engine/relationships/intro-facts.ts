import { type RawBuilder, sql, type Transaction } from "kysely";
import { PARTNERS, type Partner } from "../../shared/directory.ts";
import type { Named } from "../../shared/relationships-core.ts";
import type {
	ActiveAsk,
	ActivePermission,
	AskResponse,
	IntroBookQuery,
	TargetKind,
} from "../../shared/relationships-intro.ts";
import type { ContactEvidence } from "../../shared/relationships-record.ts";
import { chicagoDay } from "../leads/follow-up-reads.ts";
import type { DB } from "../next-database.d.ts";
import { uniqueAddressOwner } from "../vendors/meetings-calendar.ts";
import {
	type Affiliated,
	firmsOf,
	heldTables,
	isHeld,
	mayBeNamed,
	onCentralDay,
	today,
} from "./candidates.ts";
import { touches } from "./contact-evidence.ts";

export type Target = Affiliated & {
	kind: TargetKind;
	owner: Partner | null;
	held: boolean;
};

export type Link = {
	id: string;
	kind: "knows" | "can_introduce";
	started_on: string | null;
	ended_on: string | null;
	/** Central calendar days since it was made. Null when undated. */
	age: number | null;
	recipient_user_id: string | null;
	recipient: Partner | null;
};

/** One person who may know one target. Without a link, they only share a deal roster. */
export type Introducer = Affiliated & {
	target_id: string;
	links: Link[];
	owner: Partner | null;
	on_our_deal: boolean;
};

type Conversation = Omit<ContactEvidence, "count"> & { party_id: string };
export type AskFacts = Omit<ActiveAsk, "can_answer" | "version"> & {
	response: AskResponse | null;
	answered_on: string | null;
};
export type PermissionFacts = Omit<ActivePermission, "can_end" | "version">;

export type IntroFacts = {
	userIds: Map<Partner, string>;
	introducers: Map<string, Introducer[]>;
	conversations: Map<string, Conversation>;
	/** Newest answer first. */
	asksAbout: Map<string, AskFacts[]>;
	openAsks: Map<string, AskFacts>;
	permissions: Map<string, PermissionFacts[]>;
};

const targetKinds: TargetKind[] = ["lead", "client", "vendor"];

const partnerUser = (alias: string, id: RawBuilder<unknown>) =>
	sql`${sql.ref(`${alias}.id`)} = ${id} and ${sql.ref(`${alias}.is_account_partner`)}
		and ${sql.ref(`${alias}.slug`)} = any(${PARTNERS}::text[])`;

const namedOf = (alias: string) =>
	sql<Named>`jsonb_build_object('id', ${sql.ref(`${alias}.id`)}, 'name', ${sql.ref(`${alias}.name`)})`;

/** The current row `l` of `party_link` and its `recipient`. */
export const linkOf = sql<Link>`jsonb_build_object('id', l.id, 'kind', l.kind,
	'started_on', l.started_on, 'ended_on', l.ended_on, 'age', ${today} - l.started_on,
	'recipient_user_id', l.recipient_user_id, 'recipient', recipient.slug)`;
export const linkRecipient = sql`left join app_user recipient
	on ${partnerUser("recipient", sql.ref("l.recipient_user_id"))}`;

const matchingTargets = ({ q, kind, owner }: IntroBookQuery) => {
	const match = (column: string) =>
		sql`strpos(lower(${sql.ref(column)}), lower(${q})) > 0`;
	return sql<boolean>`not ${isHeld(sql.ref("p.id"))}
		and r.stage is distinct from 'archived' and r.lead_client_id is null
		and r.disposition is null and c.status is distinct from 'paused'
		${kind ? sql`and r.role = ${kind}` : sql``}
		${owner ? sql`and owner.slug = ${owner}` : sql``}
		${
			q
				? sql`and (${match("p.name")} or exists (
			select from party_company pc join party f on f.id = pc.company_id
			where pc.person_id = p.id and daterange(pc.started_on, pc.ended_on) @> ${today} and ${match("f.name")}
		))`
				: sql``
		}`;
};

async function readTargets(db: Transaction<DB>, matching: RawBuilder<boolean>) {
	const { rows } = await sql<Target>`
		with ${heldTables}
		select p.id, p.name, r.role as kind, owner.slug as owner,
			${firmsOf(sql.ref("p.id"), sql.ref("p.kind"))} as firms, ${isHeld(sql.ref("p.id"))} as held
		from party_role r join party p on p.id = r.party_id
		left join client c on c.party_id = p.id and r.role = 'client'
		left join app_user owner on ${partnerUser("owner", sql`coalesce(r.owner_user_id, c.owner_user_id)`)}
		where r.role = any(${targetKinds}::text[]) and ${matching}
	`.execute(db);
	return rows;
}

const withinOneFirm = sql`exists (
	select from party_company pc where daterange(pc.started_on, pc.ended_on) @> ${today} and (
		(pc.person_id, pc.company_id) in ((t.party_id, c.party_id), (c.party_id, t.party_id))
		or (pc.person_id = t.party_id and exists (
			select from party_company colleague where colleague.person_id = c.party_id
				and colleague.company_id = pc.company_id
				and daterange(colleague.started_on, colleague.ended_on) @> ${today}
		))
	))`;

async function readIntroducers(db: Transaction<DB>, targets: string[]) {
	const { rows } = await sql<Introducer>`
		with ${heldTables}, denied as (
			select target_party_id as target_id, connector_party_id as introducer_id, max(answered_at) as at
			from connector_ask where response = 'doesnt_know' and target_party_id = any(${targets}::uuid[])
			group by target_party_id, connector_party_id
		), pair_link as (
			select pair.target_id, pair.introducer_id, l.*
			from party_link l cross join lateral (
				values (l.party_id, l.other_party_id), (l.other_party_id, l.party_id)
			) pair(introducer_id, target_id)
			where pair.target_id = any(${targets}::uuid[])
				and (l.kind = 'knows' or pair.introducer_id = l.party_id)
		), linked as (
			select l.target_id, l.introducer_id, jsonb_agg(${linkOf} order by l.kind) as links
			from pair_link l ${linkRecipient}
			left join denied d on (d.target_id, d.introducer_id) = (l.target_id, l.introducer_id)
			where l.ended_on is null and (l.started_on is null or l.started_on <= ${today})
				and (d.at is null or l.created_at > d.at)
			group by l.target_id, l.introducer_id
		), listed as (
			select distinct t.party_id as target_id, c.party_id as introducer_id
			from deal_party t join deal_party c on c.deal_id = t.deal_id and c.party_id <> t.party_id
			where t.party_id = any(${targets}::uuid[]) and not ${withinOneFirm}
			except (
				select target_id, introducer_id from linked
				union all select target_id, introducer_id from pair_link where ended_on is not null
				union all select target_id, introducer_id from denied
			)
		)
		select pair.target_id, p.id, p.name, pair.links, ${firmsOf(sql.ref("p.id"), sql.ref("p.kind"))} as firms,
			(select min(owner.slug) from party_role r left join client c on c.party_id = r.party_id
				join app_user owner on ${partnerUser("owner", sql`coalesce(r.owner_user_id, c.owner_user_id)`)}
				where r.party_id = p.id) as owner,
			exists (select from deal_party dp where dp.party_id = p.id) as on_our_deal
		from (
			select target_id, introducer_id, links from linked
			union all select target_id, introducer_id, '[]' from listed
		) pair join party p on p.id = pair.introducer_id
		where ${mayBeNamed(sql.ref("p.id"))} and p.id not in (select id from app_user)
		order by p.name collate "C", p.id
	`.execute(db);
	return rows;
}

/** The latest time each party spoke with a partner. A message nobody answered and a call nobody took are not conversations. */
async function readConversations(db: Transaction<DB>, parties: string[]) {
	const { rows } = await sql<Conversation>`
		with address as materialized (
			select pe.party_id, pe.address from party_email pe where pe.party_id = any(${parties}::uuid[])
				and ${uniqueAddressOwner(sql.ref("pe.address"), sql.ref("pe.party_id"))}
		), spoken as materialized (
			select about.party_id, a.id as activity_id
			from activity_about about join activity a on a.id = about.activity_id
			where about.party_id = any(${parties}::uuid[]) and a.happened_at <= now()
				and case a.kind when 'meeting' then true when 'call' then a.reached end
			union
			(select distinct on (address.party_id) address.party_id, a.id
			from address join email e on e.sender = address.address join activity a on a.id = e.activity_id
			where exists (select from email_mailbox m join app_user u on ${partnerUser("u", sql.ref("m.user_id"))}
				where m.activity_id = a.id)
			order by address.party_id, a.happened_at desc, a.id)
		)
		select distinct on (spoken.party_id) spoken.party_id, 'contact:' || contact.activity_id as id,
			contact.kind, contact."on", contact.partner, contact.direction
		from spoken join (${touches(sql`select distinct activity_id from spoken`)}) contact using (activity_id)
		order by spoken.party_id, contact.happened_at desc, contact.activity_id
	`.execute(db);
	return new Map(rows.map((row) => [row.party_id, row]));
}

async function readAsks(
	db: Transaction<DB>,
	targets: string[],
	introducers: string[],
) {
	const { rows } = await sql<AskFacts>`
		select a.id, ${namedOf("connector")} as connector, ${namedOf("target")} as target, a.basis,
			requester.slug as requested_by, assignee.slug as assigned_to,
			${chicagoDay(sql.ref("a.created_at"))}::text as asked_on, a.next_step_id,
			a.response, ${chicagoDay(sql.ref("a.answered_at"))}::text as answered_on
		from connector_ask a
		join party connector on connector.id = a.connector_party_id
		join party target on target.id = a.target_party_id
		join app_user requester on ${partnerUser("requester", sql.ref("a.requested_by_user_id"))}
		join app_user assignee on ${partnerUser("assignee", sql.ref("a.assigned_to_user_id"))}
		where a.id = any(array(
			select id from connector_ask where target_party_id = any(${targets}::uuid[])
			union select id from connector_ask where response is null and connector_party_id = any(${introducers}::uuid[])
		))
		order by a.answered_at desc, a.created_at desc, a.id
	`.execute(db);
	return rows;
}

async function readPermissions(db: Transaction<DB>, targets: string[]) {
	const { rows } = await sql<PermissionFacts>`
		select n.id, ${namedOf("connector")} as connector, ${namedOf("target")} as target,
			grantee.slug as granted_to, n.channel, n.granted_on::text, n.expires_on::text
		from name_permission n
		join party connector on connector.id = n.connector_party_id
		join party target on target.id = n.target_party_id
		join app_user grantee on ${partnerUser("grantee", sql.ref("n.granted_to_user_id"))}
		where n.target_party_id = any(${targets}::uuid[]) and n.used_at is null and n.revoked_at is null
			and n.expires_on > ${today}
		order by n.expires_on, n.id
	`.execute(db);
	return rows;
}

async function readPartnerIds(db: Transaction<DB>) {
	const { rows } = await sql<{ id: string; partner: Partner }>`
		select id, slug as partner from app_user where slug = any(${PARTNERS}::text[]) and is_account_partner
	`.execute(db);
	return new Map(rows.map(({ id, partner }) => [partner, id]));
}

/**
 * An offer was made to us. Anyone else has to be someone we can already ask, or the path needs a second connector.
 * A shared roster says the least, so it takes a conversation.
 */
function canReach({ links, owner, on_our_deal }: Introducer, spoke: boolean) {
	const [link] = links;
	return (
		spoke ||
		link?.kind === "can_introduce" ||
		(link !== undefined && (owner !== null || on_our_deal))
	);
}

async function readIntroFacts(
	db: Transaction<DB>,
	matching: RawBuilder<boolean>,
): Promise<IntroFacts & { targets: Target[] }> {
	const { targets, introducers } = await onCentralDay(db, async () => {
		const targets = await readTargets(db, matching);
		return {
			targets,
			introducers: await readIntroducers(
				db,
				targets.map(({ id }) => id),
			),
		};
	});
	const targetIds = targets.map(({ id }) => id);
	const introducerIds = introducers.map(({ id }) => id);
	const conversations = await readConversations(db, [
		...new Set([...targetIds, ...introducerIds]),
	]);
	const reachable = introducers.filter((introducer) =>
		canReach(introducer, conversations.has(introducer.id)),
	);
	const asks = await readAsks(db, targetIds, introducerIds);
	return {
		targets,
		userIds: await readPartnerIds(db),
		introducers: Map.groupBy(reachable, ({ target_id }) => target_id),
		conversations,
		asksAbout: Map.groupBy(asks, ({ target }) => target.id),
		openAsks: new Map(
			asks
				.filter(({ response }) => !response)
				.map((ask) => [ask.connector.id, ask]),
		),
		permissions: Map.groupBy(
			await readPermissions(db, targetIds),
			({ target }) => target.id,
		),
	};
}

export const readMatchingTargets = (
	db: Transaction<DB>,
	query: IntroBookQuery,
) => readIntroFacts(db, matchingTargets(query));

export async function readTarget(
	db: Transaction<DB>,
	{ id, context }: { id: string; context: TargetKind },
) {
	const { targets, ...facts } = await readIntroFacts(
		db,
		sql`r.party_id = ${id} and r.role = ${context}`,
	);
	const [target] = targets;
	return target && { target, facts };
}
