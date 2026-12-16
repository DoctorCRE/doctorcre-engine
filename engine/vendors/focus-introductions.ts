import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	FocusDraft,
	FocusIntro,
	FocusPage,
	Intro,
} from "../../shared/vendor-focus.ts";
import { focusDay } from "../calendar/scheduling.ts";
import { attempt } from "../calendar/snapshot.ts";
import { contactHolds } from "../contact-holds.ts";
import { normalizeBoardPhase, selectDealState } from "../deals/next-board.ts";
import { selectOpenClientDeals } from "../deals/next-read.ts";
import {
	ownDatesOf,
	planChecklist,
	stepEvidenceOf,
	workflowForRead,
} from "../deals/plan-read.ts";
import type { DB, JsonArray } from "../next-database.d.ts";
import { pendingIntroductionPairs } from "../relationships/next-network-introductions.ts";
import { sortedHash } from "../save.ts";
import { focusVendorContacts } from "./focus-meetings.ts";
import { reachableMeetingContact } from "./meetings.ts";
import { affiliationOn, uniqueAddressOwner } from "./meetings-calendar.ts";

const requiredService = new Map([
	["introduce_lenders", "lender"],
	["financing_prework", "lender"],
	["financing_commitment", "lender"],
	["contract_draft", "attorney"],
	["attorney_comments", "attorney"],
	["legal_review", "attorney"],
	["ti_scope", "contractor"],
	["title_commitment", "title"],
	["inspections", "inspector"],
]);

async function openNeeds(db: Transaction<DB>, owner: string, day: string) {
	const open = selectOpenClientDeals(db, day)
		.where("d.owner_user_id", "=", owner)
		.clearSelect()
		.select("d.id");
	const deals = await selectDealState(db)
		.where("d.id", "in", open)
		.where("d.market_id", "is not", null)
		.crossJoinLateral(workflowForRead(sql.ref("d.id")))
		.select((eb) => [
			"selected_workflow.workflow",
			"d.changed_at",
			"p.changed_at as phase_revision",
			stepEvidenceOf(eb.ref("d.id")).as("step_evidence"),
			ownDatesOf(eb.ref("d.id")).as("dates"),
		])
		.execute();
	return deals.flatMap((deal) => {
		const checklist = planChecklist({
			...deal,
			today: day,
			critical_dates: [],
		});
		if (checklist.template_state !== "current") return [];
		const phaseId = normalizeBoardPhase(deal.phase);
		const phase = checklist.phases.find((p) => p.id === phaseId);
		if (!phase) return [];
		return phase.items.flatMap((item) => {
			const service = requiredService.get(item.id);
			if (!service || item.settlement?.state !== "open") return [];
			return [
				{
					deal_id: deal.id,
					todo: item.id,
					need: item.label,
					phase: phase.label,
					service,
					due: deal.dates[item.id] ?? null,
					evidence: sortedHash({
						workflow: checklist.workflow,
						deal: deal.changed_at,
						phase: deal.phase_revision,
						type: checklist.deal_type,
						settlement: item.settlement,
						proof: item.evidence_items,
					}),
				},
			];
		});
	});
}

function representedClients(owner: string, day: string) {
	return sql`
		with holds as materialized (
			${contactHolds}
			union all select h.party_id, e.address::text from do_not_contact h left join party_email e using (party_id)
			where h.until_date is null or h.until_date >= ${day}::date
		), represented as (
			select dp.deal_id, dp.party_id, dp.role, dp.changed_at, case when p.kind = 'person' then p.id else (
				select min(dc.party_id::text)::uuid from deal_party dc
				where dc.deal_id = dp.deal_id and dc.role = 'client_contact'
					and exists (select from affiliations f where f.person_id = dc.party_id and f.company_id = p.id)
				having count(*) = 1
			) end as contact_id
			from deal_party dp join party p on p.id = dp.party_id
			where dp.deal_id in (select deal_id from needs)
				and (dp.role = 'client' or (dp.role = 'client_contact' and p.kind = 'person'))
		), chosen as (
			select distinct on (deal_id, contact_id) r.*, cl.changed_at as client_revision from represented r
			join client cl on cl.party_id = r.party_id
			join party_role pr on pr.party_id = r.party_id and pr.role = 'client'
			where cl.status <> 'paused' and (cl.owner_user_id is null or cl.owner_user_id = ${owner}::uuid)
			order by deal_id, contact_id, (r.role = 'client') desc
		)
		select r.deal_id, p.id, p.name, c.id as contact_id, c.name as contact_name,
			e.id as address_id, e.address, f.company_id as firm_id,
			array(select p.id union select c.id union select f.company_id where f.company_id is not null
				union select a.person_id from affiliations a where a.company_id = f.company_id order by 1) as ids,
			lower(btrim(cv.vertical)) as vertical,
			array(select lower(btrim(s.label)) from party_specialty ps join specialty s on s.slug = ps.specialty
				where ps.person_id = c.id order by s.slug) as specialties,
			jsonb_build_array(r.changed_at, r.client_revision, c.changed_at, e.changed_at, f.changed_at) as revisions
		from chosen r
		join party p on p.id = r.party_id join party c on c.id = r.contact_id and c.kind = 'person'
		left join client_vertical cv on cv.party_id = p.id
		left join lateral (select a.company_id, a.changed_at from affiliations a
			where a.person_id = c.id order by a.changed_at desc, a.id limit 1) f on true
		join lateral (
			select e.* from party_email e where e.party_id = c.id
				and e.address !~* '^(no-reply|noreply|do-not-reply|donotreply|postmaster|mailer-daemon|bounce|notifications)([+._-]|@)'
				and ${uniqueAddressOwner(sql.ref("e.address"), sql.ref("e.party_id"))}
				and not exists (select from holds where address = e.address)
			order by (e.label = 'work') desc, (e.label = 'work' and e.is_primary) desc, e.address collate "C" limit 1
		) e on true
		where ${reachableMeetingContact(sql.ref("e.address"))}
			and not exists (select from affiliations a where a.person_id = c.id and a.company_id <> f.company_id)
			and not exists (select from app_user u where u.id = c.id and u.is_account_partner)
			and not exists (select from holds where party_id in (p.id, c.id, f.company_id))`;
}

function providers(owner: string, now: Date, day: string) {
	return sql`
		select v.vendor_id as id, v.vendor_name as name, v.contact_id, v.contact_name, v.address_id, v.address,
			v.firm_id, array(select distinct id from unnest(array_remove(v.party_ids, null)) id order by id) as ids,
			v.market_ids, v.territories,
			v.relationship_level as level, pr.refers_business is true as refers,
			coalesce((v.owner_touch->>'on')::date >= ${day}::date - 90, false) as recent,
			jsonb_build_array(v.role_revision, v.contact_facts, v.owner_touch) as revisions,
			array(select lower(btrim(vertical)) from vendor_vertical where party_id = v.vendor_id order by vertical) as verticals,
			array(select distinct ps.specialty from party_specialty ps where ps.person_id = any(v.party_ids) order by ps.specialty) as specialties,
			array(select distinct r.slug from party_role vr join role r on r.slug = vr.role
				where vr.party_id = any(v.party_ids) and r.category_of = 'vendor' order by r.slug) as all_services,
			exists (select from party_role vr where vr.party_id = any(v.party_ids) and vr.role = 'vendor'
				and vr.rivalry_note ~ '\\S') as rivalry,
			v.services
		from (${focusVendorContacts(owner, now, { minLevel: 1 })}) v
		join party_role pr on pr.party_id = v.vendor_id and pr.role = 'vendor'`;
}

const clientMatches = sql`
	with filled as (
		select array_agg(distinct coalesce(category.slug, dp.role)) as services, dp.deal_id
		from deal_party dp
		left join affiliations f on dp.role = 'vendor' and f.person_id = dp.party_id and not exists (
			select from affiliations other where other.person_id = f.person_id and other.company_id <> f.company_id)
		left join party_role pr on dp.role = 'vendor' and pr.party_id in (dp.party_id, f.company_id)
		left join role category on category.slug = pr.role and category.category_of = 'vendor'
		where dp.deal_id in (select deal_id from needs)
		group by dp.deal_id
	)
	select v.id as vendor_id, c.id as peer_id, n.deal_id, n.todo, n.due, n.evidence,
		n.service, null::text as peer_service, null::uuid as territory_id,
		coalesce(c.vertical = any(v.verticals), false) or c.specialties && v.verticals as matched,
		jsonb_build_object('kind', 'client', 'phase', n.phase, 'need', n.need,
			'service', jsonb_build_object('slug', n.service, 'label', s.label),
			'market', jsonb_build_object('id', m.id, 'name', m.name)) as why
	from needs n join clients c using(deal_id) join filled using(deal_id)
	join deal d on d.id = n.deal_id join market m on m.id = d.market_id
	join role s on s.slug = n.service and s.category_of = 'vendor'
	join vendors v on n.service = any(v.services) and d.market_id = any(v.market_ids)
	where (c.vertical is null or cardinality(v.verticals) = 0 or c.vertical = any(v.verticals))
		and not n.service = any(filled.services)`;

const vendorMatches = sql`
	with combinations(service, peer_service) as (values
		('architect', 'contractor'), ('lender', 'attorney'), ('lender', 'title'), ('contractor', 'inspector')
	), coverage as (
		select min(t.name) as name, v.id, t.territory_id, service
		from vendors v cross join lateral unnest(v.services) service
		cross join lateral jsonb_to_recordset(v.territories) t(territory_id uuid, name text)
		where not v.rivalry group by v.id, t.territory_id, service
	)
	select v.id as vendor_id, p.id as peer_id, null::uuid, null::text, null::date, null::text,
		k.service, k.peer_service, a.territory_id, v.verticals && p.verticals,
		jsonb_build_object('kind', 'vendor', 'both_refer', v.refers and p.refers,
			'services', jsonb_build_array(jsonb_build_object('slug', s.slug, 'label', s.label),
				jsonb_build_object('slug', other.slug, 'label', other.label)),
			'territory', jsonb_build_object('id', a.territory_id, 'name', a.name))
	from combinations k join coverage a on a.service = k.service
	join coverage b on b.service = k.peer_service and b.territory_id = a.territory_id
	join role s on s.slug = k.service join role other on other.slug = k.peer_service
	join vendors v on v.id = a.id join vendors p on p.id = b.id
	where not (v.all_services && p.all_services or v.specialties && p.specialties)`;

type Endpoint = FocusIntro["people"][number] & {
	address_id: string;
	address: string;
	ids: string[];
	firm_id: string | null;
	revisions: JsonArray;
};
type Provider = Endpoint & {
	level: number;
	recent: boolean;
};
type Match = {
	vendor: Provider;
	peer: Endpoint;
	deal_id: string | null;
	deal_name: string | null;
	todo: string | null;
	due: string | null;
	evidence: string | null;
	matched: boolean;
	service: string;
	peer_service: string | null;
	territory_id: string | null;
	why: FocusIntro["why"];
	peer_level: number | null;
	peer_recent: boolean | null;
};

export function introPairKey(a: string, b: string) {
	return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function recipientId(endpoint: Endpoint) {
	return endpoint.firm_id ?? endpoint.id;
}

async function eligible(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	excluded: ReadonlySet<string>,
	targets?: readonly Intro[],
) {
	const day = focusDay(now);
	const needs = await openNeeds(db, owner, day);
	const pairs = [...excluded].map((key) => {
		const [first, second] = key.split(":");
		return { first, second };
	});
	const requested = targets?.map(({ vendor_id, peer }) => ({
		key: introPairKey(vendor_id, peer.id),
		first: vendor_id,
		second: peer.id,
	}));
	const reviewedPairs = requested
		? sql`join (
			select distinct * from jsonb_to_recordset(${JSON.stringify(requested)}::jsonb)
				as r(key text, first uuid, second uuid)
		) requested on (
			(requested.first = any(endpoint.a) and requested.second = any(endpoint.b)) or
			(requested.second = any(endpoint.a) and requested.first = any(endpoint.b))
		)`
		: sql``;
	const { rows } = await sql<Match & { requested_pair: string | null }>`
		with needs as materialized (
			select * from jsonb_to_recordset(${JSON.stringify(needs)}::jsonb)
				n(deal_id uuid, todo text, need text, phase text, service text, due date, evidence text)
		), affiliations as materialized (
			select pc.id, pc.person_id, pc.company_id, pc.changed_at
			from party_company pc where ${affiliationOn(sql`${day}::date`)}
		), clients as materialized (${representedClients(owner, day)}),
		vendors as materialized (${providers(owner, now, day)}),
		excluded as (
			select coalesce(a.survivor_id, x.first) as first, coalesce(b.survivor_id, x.second) as second
			from jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) x(first uuid, second uuid)
			left join merged_party a on a.id = x.first left join merged_party b on b.id = x.second
		), matches as (
			(${clientMatches}) union all (${vendorMatches})
		), involved as (
			select unnest(ids) as id from vendors union select unnest(ids) from clients
		), teams as (
			select array_agg(distinct party_id) as members from (
				select deal_id, party_id from deal_party
				union all
				select deal_id, party_id from imported_deal_party
				union all
				select (c.record->>'deal_id')::uuid, coalesce(m.survivor_id, (c.record->>'party_id')::uuid)
				from change c left join merged_party m on m.id = (c.record->>'party_id')::uuid
				where c.table_name = 'deal_party' and c.action = 'delete'
			) participants where party_id in (select id from involved)
			group by deal_id having count(distinct party_id) > 1
		)
		select m.*, d.name as deal_name, to_jsonb(v) as vendor, coalesce(to_jsonb(c), to_jsonb(p)) as peer,
			${requested ? sql`requested.key` : sql`null::text`} as requested_pair,
			p.level as peer_level, p.recent as peer_recent
		from matches m join vendors v on v.id = m.vendor_id
		left join clients c on c.id = m.peer_id and c.deal_id = m.deal_id
		left join vendors p on p.id = m.peer_id and m.deal_id is null
		left join deal d on d.id = m.deal_id
		cross join lateral (select v.ids as a, coalesce(c.ids, p.ids) as b) endpoint
		${reviewedPairs}
		where not (endpoint.a && endpoint.b)
			and not exists (select from excluded x where
				(x.first = any(endpoint.a) and x.second = any(endpoint.b)) or
				(x.second = any(endpoint.a) and x.first = any(endpoint.b)))
			and not exists (select from introduction i where i.confirmed and (
				(i.vendor_id = any(endpoint.a) and i.introduced_party_id = any(endpoint.b)) or
				(i.vendor_id = any(endpoint.b) and i.introduced_party_id = any(endpoint.a))))
			and not exists (select from party_link l where daterange(l.started_on, l.ended_on) @> ${day}::date
				and ((l.party_id = any(endpoint.a) and l.other_party_id = any(endpoint.b)) or
				(l.party_id = any(endpoint.b) and l.other_party_id = any(endpoint.a))))
			and not exists (select from teams where members && endpoint.a and members && endpoint.b)`.execute(
		db,
	);
	const grouped = Map.groupBy(rows, ({ vendor, peer, requested_pair }) => {
		const pair = introPairKey(recipientId(vendor), recipientId(peer));
		// A requested pair may match aliases in several canonical pairs.
		return requested_pair ? `${requested_pair}/${pair}` : pair;
	});
	const pending = await pendingIntroductionPairs(
		db,
		Array.from(grouped, ([key, matches]) => {
			const first = new Set<string>();
			const second = new Set<string>();
			for (const { vendor, peer } of matches) {
				const [a, b] =
					recipientId(vendor) < recipientId(peer)
						? [vendor, peer]
						: [peer, vendor];
				for (const id of a.ids) first.add(id);
				for (const id of b.ids) second.add(id);
			}
			return { key, first: [...first], second: [...second] };
		}),
	);
	for (const key of pending) grouped.delete(key);
	return [...grouped.values()].flatMap((matches) => best(matches, day));
}

type ScoreFacts = { level: number; matched: boolean; recent: boolean } & (
	| { kind: "client"; dueSoon: boolean }
	| { kind: "vendor"; peerRecent: boolean; bothRefer: boolean }
);
export function scoreIntroduction(f: ScoreFacts) {
	const base = 5 * f.level + (f.recent ? 5 : 0);
	return f.kind === "client"
		? 50 + base + (f.matched ? 10 : 0) + (f.dueSoon ? 5 : 0)
		: 40 +
				base +
				(f.peerRecent ? 5 : 0) +
				(f.bothRefer ? 10 : 0) +
				(f.matched ? 5 : 0);
}

const optionalId = z.union([z.guid(), z.literal("")]);
const slug = z.string().regex(/^[a-z_]*$/);
const rankSchema = z.tuple([
	z.int().min(-85).max(-45),
	z.literal([0, 1]),
	z.iso.date(),
	z.guid(),
	z.guid(),
	optionalId,
	slug,
	slug,
	slug,
	optionalId,
	z.guid(),
	z.guid(),
]);
type Rank = z.infer<typeof rankSchema>;
function rank(row: Match, day: string): Rank {
	const { vendor, peer, why, matched, due } = row;
	const recent = vendor.recent;
	const score =
		why.kind === "client"
			? scoreIntroduction({
					kind: "client",
					level: vendor.level,
					recent,
					matched,
					dueSoon:
						due !== null &&
						due >= day &&
						Date.parse(due) - Date.parse(day) <= 14 * 86400000,
				})
			: scoreIntroduction({
					kind: "vendor",
					level: Math.min(vendor.level, row.peer_level ?? 0),
					recent,
					matched,
					peerRecent: row.peer_recent === true,
					bothRefer: why.both_refer,
				});
	const [first, second] =
		vendor.id < peer.id ? [vendor.id, peer.id] : [peer.id, vendor.id];
	return [
		-score,
		why.kind === "client" ? 0 : 1,
		due ?? "9999-12-31",
		first,
		second,
		row.deal_id ?? "",
		row.todo ?? "",
		row.service,
		row.peer_service ?? "",
		row.territory_id ?? "",
		vendor.contact_id,
		peer.contact_id,
	];
}
function compare(a: Rank, b: Rank) {
	for (const [i, x] of a.entries()) {
		const y = b[i];
		if (y !== undefined && x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

export function parseIntroCursor(after: string, day: string) {
	if (after.length > 768) return;
	try {
		return z
			.tuple([z.literal("vendor_intro"), z.literal(day), rankSchema])
			.safeParse(JSON.parse(atob(after))).data?.[2];
	} catch (error) {
		if (error instanceof SyntaxError || error instanceof DOMException) return;
		throw error;
	}
}

function person({ id, name, contact_id, contact_name }: Endpoint) {
	return { id, name, contact_id, contact_name };
}
function vendorLink({ id, name }: Endpoint) {
	return { href: `/vendors?record=${id}`, label: name };
}
function itemFor(
	{ requested_pair: _, ...row }: Match & { requested_pair: string | null },
	owner: string,
): FocusIntro {
	const { vendor, peer, why } = row;
	const contact = { id: peer.id, contact_id: peer.contact_id };
	const reference: Intro["peer"] =
		row.deal_id && row.todo
			? { ...contact, kind: "client", deal_id: row.deal_id, todo: row.todo }
			: { ...contact, kind: "vendor" };
	return {
		target: {
			kind: "vendor_intro",
			vendor_id: vendor.id,
			contact_id: vendor.contact_id,
			peer: reference,
			version: sortedHash({ owner, ...row }),
		},
		people: [person(vendor), person(peer)],
		why,
		source_links: [
			vendorLink(vendor),
			row.deal_id && row.deal_name
				? { href: `/deals?deal=${row.deal_id}`, label: row.deal_name }
				: vendorLink(peer),
		],
	};
}

function best<Row extends Match>(rows: Row[], day: string) {
	let winner: { row: Row; rank: Rank } | undefined;
	for (const row of rows) {
		const order = rank(row, day);
		if (!winner || compare(order, winner.rank) < 0)
			winner = { row, rank: order };
	}
	return winner ? [winner] : [];
}

type Options = {
	after?: string;
	excludedPairs?: ReadonlySet<string>;
	cleared?: readonly Intro[];
};
export async function readFocusIntroductions(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	options: Options = {},
): Promise<FocusPage<FocusIntro>> {
	const day = focusDay(now);
	const after =
		options.after === undefined ? null : parseIntroCursor(options.after, day);
	if (after === undefined) return { unavailable: true };
	const winners = await attempt(db, () =>
		eligible(db, owner, now, options.excludedPairs ?? new Set()),
	);
	if (!winners) return { unavailable: true };
	const ranked = winners
		.filter((candidate) => !after || compare(candidate.rank, after) > 0)
		.sort((a, b) => compare(a.rank, b.rank));
	const page: { item: FocusIntro; rank: Rank }[] = [];
	const cleared = new Set(options.cleared?.map((target) => sortedHash(target)));
	for (const { row, rank } of ranked) {
		const item = itemFor(row, owner);
		if (cleared.size && cleared.has(sortedHash(item.target))) continue;
		page.push({ item, rank });
		if (page.length === 4) break;
	}
	const hasMore = page.length === 4;
	if (hasMore) page.pop();
	const last = page.at(-1);
	return {
		items: page.map(({ item }) => item),
		next:
			last && hasMore
				? btoa(JSON.stringify(["vendor_intro", day, last.rank]))
				: null,
	};
}

function recipient(p: Endpoint) {
	return { contact_id: p.contact_id, name: p.contact_name, email: p.address };
}

function roleName(label: string) {
	const role = label.toLowerCase();
	if (role === "title") return "a title provider";
	return `${/^[aeiou]/.test(role) ? "an" : "a"} ${role}`;
}

function warmIntro({ vendor, peer, why }: Match): FocusDraft {
	const context =
		why.kind === "client"
			? `${vendor.contact_name} works with clients in the ${why.market.name} market as ${roleName(why.service.label)}.`
			: `You both serve the ${why.territory.name} territory, one as ${roleName(why.services[0].label)} and the other as ${roleName(why.services[1].label)}.`;
	return {
		to: [recipient(vendor), recipient(peer)],
		subject: `Introduction to ${vendor.contact_name} and ${peer.contact_name}`,
		body: `Hi ${vendor.contact_name} and ${peer.contact_name},\n\nI wanted to introduce you. ${context} Would you like to connect?`,
	};
}

type Resolution =
	| { state: "changed" | "unavailable" }
	| { state: "ready"; item: FocusIntro; draft: FocusDraft };

export async function readFocusIntroductionTargets(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	targets: readonly Intro[],
	excludedPairs: ReadonlySet<string>,
) {
	if (!targets.length) return [];
	const winners = await attempt(db, () =>
		eligible(db, owner, now, excludedPairs, targets),
	);
	return (
		winners?.flatMap(({ row }) =>
			row.requested_pair === introPairKey(row.vendor.id, row.peer.id)
				? [itemFor(row, owner)]
				: [],
		) ?? []
	);
}

export async function resolveFocusIntroduction(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	target: Intro,
	excludedPairs: ReadonlySet<string> = new Set(),
): Promise<Resolution> {
	const winners = await attempt(db, () =>
		eligible(db, owner, now, excludedPairs, [target]),
	);
	if (!winners) return { state: "unavailable" };
	const winner = winners.find(
		({ row }) =>
			row.vendor.id === target.vendor_id && row.peer.id === target.peer.id,
	);
	if (!winner) return { state: "changed" };
	const item = itemFor(winner.row, owner);
	if (sortedHash(item.target) !== sortedHash(target))
		return { state: "changed" };
	return { state: "ready", item, draft: warmIntro(winner.row) };
}
