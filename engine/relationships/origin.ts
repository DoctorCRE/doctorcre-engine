import { sql, type Transaction } from "kysely";
import type { Partner } from "../../shared/directory.ts";
import type {
	CommandReceipt,
	Evidence,
	Named,
} from "../../shared/relationships-core.ts";
import type {
	DealOriginCommand,
	Origin,
	OriginCounts,
	OriginKind,
} from "../../shared/relationships-origin.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal, sortedHash } from "../save.ts";

/** Every deal and its answer for the current client. An answer for a former client reads as unanswered. */
export const dealOrigins = sql`(
	select d.id as deal_id, c.party_id as client_party_id, c.created_at as client_since,
		coalesce(o.kind, 'unanswered') as kind, o.source_party_id, o.introduction_id,
		o.changed_at as answered_at, coalesce(o.changed_for_user_id, o.changed_by_user_id) as answered_by
	from deal d
	left join deal_party c on c.deal_id = d.id and c.role = 'client'
	left join deal_origin o on o.deal_id = d.id and o.client_party_id = c.party_id
)`;

// Records that name a source. They earn no credit until a partner answers.
const recordedSources = sql`(
	select i.deal_id, i.vendor_id as source_party_id, i.id as introduction_id,
		i.introduced_party_id, i.introduced_on
	from introduction i where i.confirmed and i.made_by = 'vendor'
	union all
	select c.deal_id, client.referred_by_party_id, null, null, null
	from deal_party c join party client on client.id = c.party_id
	where c.role = 'client' and client.referred_by_party_id is not null
)`;

type RecordedSource = {
	source: Named;
	/** Set only when the introduction can be cited: it introduced this deal's client. */
	introduction_id: string | null;
	introduced: string | null;
	introduced_on: string | null;
};
type OriginRow = Pick<
	Origin,
	"deal" | "client" | "kind" | "source" | "introduction_id" | "has_earlier_deal"
> & {
	answered_on: string | null;
	answered_by: Partner | null;
	recorded_sources: RecordedSource[];
};

const named = (party: string) =>
	sql`case when ${sql.ref(`${party}.id`)} is not null then
		jsonb_build_object('id', ${sql.ref(`${party}.id`)}, 'name', ${sql.ref(`${party}.name`)}) end`;

async function originRows(db: Transaction<DB>, dealIds: readonly string[]) {
	const ids = sql`${[...dealIds]}::uuid[]`;
	const { rows } = await sql<OriginRow>`
		select ${named("d")} as deal, ${named("client")} as client, o.kind, ${named("source")} as source,
			o.introduction_id, (o.answered_at at time zone 'America/Chicago')::date::text as answered_on,
			partner.slug as answered_by,
			exists (
				select from deal_party c join deal earlier on earlier.id = c.deal_id
				where c.party_id = o.client_party_id and c.role = 'client' and earlier.created_at < d.created_at
			) as has_earlier_deal,
			coalesce((
				select jsonb_agg(to_jsonb(s) order by s.source->>'name', s.source->>'id') from (
					select distinct on (r.source_party_id) ${named("source")} as source,
						case when r.introduced_party_id = o.client_party_id then r.introduction_id end as introduction_id,
						introduced.name as introduced, r.introduced_on
					from ${recordedSources} r join party source on source.id = r.source_party_id
					left join party introduced on introduced.id = r.introduced_party_id
					where r.deal_id = o.deal_id and r.source_party_id <> o.client_party_id
					order by r.source_party_id, r.introduced_party_id = o.client_party_id desc nulls last,
						r.introduced_on, r.introduction_id
				) s
			), '[]') as recorded_sources
		from ${dealOrigins} o join deal d on d.id = o.deal_id
		left join party client on client.id = o.client_party_id
		left join party source on source.id = o.source_party_id
		left join app_user partner on partner.id = o.answered_by and partner.is_account_partner
		where o.deal_id = any(${ids})
		order by array_position(${ids}, o.deal_id)`.execute(db);
	return rows;
}

const versionOf = (row: OriginRow) =>
	sortedHash({
		deal_id: row.deal.id,
		client_party_id: row.client?.id ?? null,
		kind: row.kind,
		source_party_id: row.source?.id ?? null,
		introduction_id: row.introduction_id,
	});

const recordedText = ({ source, introduced }: RecordedSource) =>
	introduced === null
		? `The client record names ${source.name} as the referrer.`
		: `${source.name} introduced ${introduced}.`;

/** The origin of each deal, in the order asked, for the records that embed it. @public */
export async function readOrigins(
	db: Transaction<DB>,
	dealIds: readonly string[],
): Promise<Origin[]> {
	const rows = await originRows(db, dealIds);
	return rows.map((row) => ({
		deal: row.deal,
		client: row.client,
		kind: row.kind,
		source: row.source,
		introduction_id: row.introduction_id,
		suggestions: (row.kind === "unanswered" ? row.recorded_sources : []).map(
			(recorded) => ({
				source: recorded.source,
				introduction_id: recorded.introduction_id,
				fact: {
					id: `origin:${row.deal.id}`,
					text: recordedText(recorded),
					on: recorded.introduced_on,
					precision: recorded.introduced_on ? "day" : "unknown",
					trust: "suggested",
					partner: null,
				},
			}),
		),
		has_earlier_deal: row.has_earlier_deal,
		version: versionOf(row),
	}));
}

type Unanswered = { id: string; ahead: boolean; remaining: number };

/**
 * The next two unanswered deals after `passed`: those with a recorded source first, then the newest.
 * After the last one it starts over, with deals no longer `ahead`. An answered deal keeps its place.
 */
export async function readNextUnanswered(
	db: Transaction<DB>,
	passed: string | null,
) {
	const { rows } = await sql<Unanswered>`
		with queue as (
			select d.id, o.kind = 'unanswered' as waiting, row_number() over (order by exists (
				select from ${recordedSources} r where r.deal_id = d.id and r.source_party_id <> o.client_party_id
			) desc, d.created_at desc, d.name collate "C", d.id) as place
			from ${dealOrigins} o join deal d on d.id = o.deal_id
		), passed as (
			select coalesce(max(place), 0) as place from queue where id = ${passed}::uuid
		)
		select queue.id, queue.place > passed.place as ahead, (count(*) over ())::int as remaining
		from queue cross join passed
		where queue.waiting
		order by ahead desc, queue.place
		limit 2`.execute(db);
	return rows;
}

const settled = sql`(count(*) filter (where o.kind <> 'unanswered'))::int as answered,
	(count(*) filter (where o.kind in ('referred', 'returning', 'direct')))::int as resolved`;

export async function readOriginTotals(db: Transaction<DB>) {
	const { rows } = await sql<
		Pick<OriginCounts, "total" | "answered" | "resolved">
	>`select count(*)::int as total, ${settled} from ${dealOrigins} o`.execute(
		db,
	);
	const [counts] = rows;
	if (!counts) throw new Error("Origin totals returned no row");
	return counts;
}

/** @public */
export async function readOriginCounts(
	db: Transaction<DB>,
	sourcePartyId: string,
): Promise<OriginCounts> {
	const { rows } = await sql<OriginCounts>`
		select count(*)::int as total, ${settled},
			(count(*) filter (where o.source_party_id = asked.id))::int as credited,
			(count(*) filter (where o.kind = 'unanswered' and o.client_party_id <> asked.id and exists (
				select from ${recordedSources} r where r.deal_id = o.deal_id and r.source_party_id = asked.id
			)))::int as to_confirm
		from ${dealOrigins} o cross join (select ${sourcePartyId}::uuid as id) asked`.execute(
		db,
	);
	const [counts] = rows;
	if (!counts) throw new Error("Origin counts returned no row");
	return counts;
}

const partnerNames: Record<Partner, string> = { joe: "Joe", dell: "Dell" };

function sentenceOf({ kind, client, source }: OriginRow) {
	const sentences: Record<OriginKind, string> = {
		referred: `${source?.name} referred ${client?.name}.`,
		returning: `${client?.name} came back after an earlier deal.`,
		direct: `${client?.name} came to us directly.`,
		unknown: `We do not know how ${client?.name} came to us.`,
		disputed: `Who referred ${client?.name} is disputed.`,
		unanswered: "Nobody has said how this deal came in.",
	};
	return sentences[kind];
}

export async function readOriginEvidence(
	db: Transaction<DB>,
	dealId: string,
): Promise<Evidence | Refusal> {
	const [row] = await originRows(db, [dealId]);
	if (!row) return new Refusal(404, "not_found");
	const unanswered = row.kind === "unanswered";
	const recorded = (sources: RecordedSource[]) =>
		sources.map(recordedText).join(" ") || null;
	return {
		id: `origin:${row.deal.id}`,
		sentence: sentenceOf(row),
		on: row.answered_on,
		precision: row.answered_on ? "day" : "unknown",
		trust: unanswered ? "suggested" : "recorded",
		partner: row.answered_by,
		provenance: unanswered
			? (recorded(row.recorded_sources) ?? "No record names a source.")
			: `${row.answered_by ? partnerNames[row.answered_by] : "A system job"} recorded this answer.`,
		// A returning client's first referrer does not contradict the answer.
		disagreement:
			unanswered || row.kind === "returning"
				? null
				: recorded(
						row.recorded_sources.filter(
							({ source }) => source.id !== row.source?.id,
						),
					),
		corrections: [
			{
				command: "deal-origin",
				label: unanswered ? "Record origin" : "Change origin",
				blocked: row.client ? null : "Add the deal's client first.",
			},
		],
	};
}

const refuse = (...refusal: ConstructorParameters<typeof Refusal>): never => {
	throw new SaveRefusal(new Refusal(...refusal));
};

async function currentRow(tx: Transaction<DB>, dealId: string) {
	const [row] = await originRows(tx, [dealId]);
	return row ?? refuse(404, "not_found");
}

type Referral = Extract<DealOriginCommand, { kind: "referred" }>;

async function checkReferral(
	tx: Transaction<DB>,
	{ deal_id, source_party_id, introduction_id }: Referral,
	client: string,
) {
	if (source_party_id === client)
		refuse(422, "invalid_field_value", { fields: ["source_party_id"] });
	const source = await tx
		.selectFrom("party")
		.select("id")
		.where("id", "=", source_party_id)
		.executeTakeFirst();
	if (!source) refuse(404, "not_found");
	if (!introduction_id) return;
	const cited = await tx
		.selectFrom("introduction")
		.select("id")
		.where("id", "=", introduction_id)
		.where("confirmed", "=", true)
		.where("made_by", "=", "vendor")
		.where("deal_id", "=", deal_id)
		.where("introduced_party_id", "=", client)
		.where("vendor_id", "=", source_party_id)
		.executeTakeFirst();
	if (!cited) refuse(422, "invalid_introduction_citation");
}

export async function saveDealOrigin(
	tx: Transaction<DB>,
	command: DealOriginCommand,
): Promise<CommandReceipt> {
	const { deal_id, kind } = command;
	await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.forNoKeyUpdate()
		.execute();
	const current = await currentRow(tx, deal_id);
	const current_version = versionOf(current);
	if (command.version !== current_version)
		refuse(409, "version_conflict", { current_version });

	if (kind === "unanswered") {
		await tx.deleteFrom("deal_origin").where("deal_id", "=", deal_id).execute();
	} else {
		const { id: client_party_id } =
			current.client ??
			refuse(422, "invalid_field_value", { fields: ["deal_id"] });
		if (kind === "returning" && !current.has_earlier_deal)
			refuse(422, "returning_needs_earlier_deal");
		if (kind === "referred") await checkReferral(tx, command, client_party_id);
		// The citation trigger runs only when introduction_id is written, so every save writes it.
		const answer = {
			client_party_id,
			kind,
			source_party_id: kind === "referred" ? command.source_party_id : null,
			introduction_id:
				kind === "referred" ? (command.introduction_id ?? null) : null,
		};
		await tx
			.insertInto("deal_origin")
			.values({ deal_id, ...answer, changed_at: sql<string>`now()` })
			.onConflict((conflict) => conflict.column("deal_id").doUpdateSet(answer))
			.execute();
	}
	return { version: versionOf(await currentRow(tx, deal_id)) };
}
