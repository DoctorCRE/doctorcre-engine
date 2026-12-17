import { sql, type Transaction } from "kysely";
import { PARTNERS } from "../../shared/directory.ts";
import type {
	WeeklyCopyState as CopyState,
	WeeklyInputProgress as Progress,
	WeeklyCallSnapshot as Snapshot,
} from "../../shared/weekly-call-wire.ts";
import { isoMillis, Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";
import { asDocWorkJob } from "./doc-work-job.ts";
import { readCallNotes } from "./notes.ts";
import { readRoster } from "./roster.ts";

const isDealNextStep = sql<boolean>`status = 'open' and item_title is null and call_activity_id is null`;

type Partner = Snapshot["viewer"];
const isPartner = (slug: string | null): slug is Partner =>
	PARTNERS.some((partner) => partner === slug);
type ExcerptRow = Omit<Snapshot["excerpts"][number], "text"> & {
	object_key: string;
	expires_at: string;
};
export type SnapshotRows = Omit<Snapshot, "excerpts"> & {
	excerpts: ExcerptRow[];
};

async function readViewer(tx: Transaction<DB>) {
	const {
		rows: [viewer],
	} = await sql<{ id: string; slug: Partner }>`
		select id, slug from app_user where id = knowledge_partner()
	`.execute(tx);
	if (!viewer) throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return viewer;
}

function readCallRow(tx: Transaction<DB>, week_of: string) {
	return tx
		.selectFrom("weekly_call as c")
		.innerJoin("app_user as opener", "opener.id", "c.opened_by_user_id")
		.select([
			"c.id",
			sql<string>`c.week_of::text`.as("week_of"),
			sql<Partner>`opener.slug`.as("opened_by"),
			isoMillis(sql`c.started_at`).as("started_at"),
			sql<string | null>`${isoMillis(sql`c.ended_at`)}`.as("ended_at"),
			sql<string | null>`${isoMillis(sql`c.window_start`)}`.as("window_start"),
			"c.revision",
			"c.prepared_revision",
		])
		.where("c.week_of", "=", week_of)
		.executeTakeFirst();
}

// Every covered deal plus every deal that counts now; a deal that left stays inactive.
async function readCallRoster(tx: Transaction<DB>, callId: string) {
	const counted = new Map(
		(await readRoster(tx)).map((deal) => [deal.deal_id, deal]),
	);
	const notes = await readCallNotes(tx, callId);
	const { rows } = await sql<{
		id: string;
		name: string;
		owner: Partner | null;
		phase: string | null;
		next_step: string | null;
		due_on: string | null;
		evidence_revision: number;
	}>`
		select d.id, d.name, case when u.is_account_partner then u.slug end as owner,
			(select p.phase from deal_phase_change p where p.deal_id = d.id
				order by p.happened_at desc limit 1) as phase,
			(select s.what from next_step s where s.deal_id = d.id and ${isDealNextStep}
				order by s.created_at desc, s.id desc limit 1) as next_step,
			(select n.due_on::text from deal_next_date n where n.deal_id = d.id) as due_on,
			coalesce(w.evidence_revision, 1) as evidence_revision
		from deal d
		join app_user u on u.id = d.owner_user_id
		left join weekly_call_deal w on w.call_id = ${callId} and w.deal_id = d.id
		where d.id = any(${[...counted.keys()]}::uuid[]) or w.call_id is not null
		order by d.name, d.id
	`.execute(tx);
	return rows.map((row) => {
		const deal = counted.get(row.id);
		return {
			...row,
			phase: deal?.phase ?? row.phase ?? "other",
			account_name: deal?.account_name ?? null,
			scope:
				deal?.workspace === "national"
					? ("national_account" as const)
					: ("local" as const),
			active: deal !== undefined,
			notes: (notes.get(row.id) ?? []).map(({ activity_id, by, ...note }) => ({
				id: activity_id,
				by: isPartner(by) ? by : null,
				...note,
			})),
		};
	});
}

const progressOf = (row: {
	status: string;
	source_kind: string;
	recorder_until: string | null;
	recorder_expired: boolean;
	call_ended: boolean;
	work_state: string | null;
	excerpts: number;
}): Progress => {
	if (row.status === "excluded" || row.status === "discarded")
		return row.status;
	if (row.status === "incomplete" || row.recorder_expired) return "incomplete";
	// After End call a recorder may only flush its last bytes.
	if (row.status === "open")
		return row.recorder_until && !row.call_ended ? "recording" : "uploading";
	if (row.work_state === "queued") return "waiting_for_mac";
	if (row.work_state === "working")
		return row.source_kind === "text" ? "attributing" : "transcribing";
	if (row.work_state === "failed" || row.work_state === "expired")
		return "needs_help";
	return row.work_state !== null || row.excerpts > 0 ? "ready" : "transcribing";
};

async function readInputs(tx: Transaction<DB>, callId: string, at: string) {
	const { rows } = await sql<{
		id: string;
		source_kind: Snapshot["inputs"][number]["source_kind"];
		status: Snapshot["inputs"][number]["status"];
		consented_by: Partner;
		expires_at: string;
		recorder_until: string | null;
		recorder_expired: boolean;
		call_ended: boolean;
		work_id: string | null;
		excerpts: number;
	}>`
		select i.id, i.source_kind, i.status, by.slug as consented_by,
			${isoMillis(sql`i.expires_at`)} as expires_at,
			i.recorder_until::text as recorder_until,
			coalesce(i.recorder_until <= ${at}::timestamptz, false) as recorder_expired,
			c.ended_at is not null as call_ended, i.extraction_work_id as work_id,
			(select count(*)::int from weekly_call_excerpt x where x.input_id = i.id) as excerpts
		from weekly_call_input i
		join weekly_call c on c.id = i.call_id
		join app_user by on by.id = i.consented_by_user_id
		where i.call_id = ${callId}
		order by i.consented_at, i.id
	`.execute(tx);
	return rows;
}

// Both partners follow every extraction, but Doc work rows open only to their owner or the Doc work job.
async function withExtraction(
	tx: Transaction<DB>,
	rows: Awaited<ReturnType<typeof readInputs>>,
) {
	const ids = rows.flatMap(({ work_id }) => (work_id ? [work_id] : []));
	const work = new Map(
		ids.length
			? (
					await asDocWorkJob(tx, (tx) =>
						tx
							.selectFrom("doc_work")
							.select(["id", "state", "failure"])
							.where("id", "in", ids)
							.limit(ids.length)
							.execute(),
					)
				).map((row) => [row.id, row])
			: [],
	);
	return rows.map(({ work_id, ...row }) => {
		const { state = null, failure = null } =
			(work_id && work.get(work_id)) || {};
		return {
			id: row.id,
			source_kind: row.source_kind,
			status: row.status,
			progress: progressOf({ ...row, work_state: state }),
			consented_by: row.consented_by,
			expires_at: row.expires_at,
			failure: state === "failed" ? failure : null,
		};
	});
}

export async function readInputProgress(
	tx: Transaction<DB>,
	callId: string,
	at: string,
) {
	return withExtraction(tx, await readInputs(tx, callId, at));
}

async function readExcerpts(tx: Transaction<DB>, callId: string) {
	const { rows } = await sql<ExcerptRow>`
		select x.id, x.input_id, x.start_offset, x.end_offset, x.start_ms, x.end_ms,
			x.status, x.proposed_deal_id, x.deal_id, by.slug as decided_by, x.revision,
			i.object_key, ${isoMillis(sql`i.expires_at`)} as expires_at
		from weekly_call_excerpt x
		join weekly_call_input i on i.id = x.input_id
		left join app_user by on by.id = x.decided_by_user_id
		where x.call_id = ${callId}
		order by i.consented_at, x.input_id, x.start_offset
	`.execute(tx);
	return rows;
}

const copyState = (row: {
	turn_id: string | null;
	turn_state: string | null;
	work_state: string | null;
	outcome: string | null;
	review_required: boolean;
	released: boolean;
}): CopyState => {
	if (row.turn_id === null) return "gathering";
	// A question, an unsafe answer or a timeout fails the turn before any draft or work exists.
	if (row.turn_state === "failed" || row.turn_state === "cancelled")
		return "held";
	if (row.work_state === "ready") return "review";
	if (row.work_state === "rejected") return "skipped";
	if (row.work_state === "failed" || row.work_state === "expired")
		return "held";
	if (row.work_state !== "approved") return "writing";
	if (!row.released) return "queued";
	if (row.outcome === "confirmed_sent") return "sent";
	if (row.outcome === "failed") return "failed";
	return row.review_required ? "stopped" : "pending";
};

// Row security returns only the viewer's own copies.
async function readOwnCopies(tx: Transaction<DB>, callId: string) {
	const { rows } = await sql<{
		update_id: string;
		deal_id: string;
		audience: "client" | "vendor";
		role: string;
		recipient_name: string;
		address: string;
		turn_id: string | null;
		conversation_id: string | null;
		revision: number;
		turn_state: string | null;
		work_state: string | null;
		outcome: string | null;
		review_required: boolean;
		released: boolean;
	}>`
		select u.id as update_id, u.deal_id, u.audience, u.role, contact.name as recipient_name,
			u.address::text as address, u.turn_id, t.conversation_id, u.revision, t.state as turn_state,
			w.state as work_state,
			release.outcome, release.review_required_at is not null as review_required,
			release.draft_id is not null as released
		from weekly_update u
		join party contact on contact.id = u.contact_id
		left join doc_turn t on t.id = u.turn_id
		left join doc_work w on w.event_id = u.event_id
		left join lateral (
			select r.draft_id, r.outcome, r.review_required_at from reply_draft_release r
			where r.doc_email_draft_id = u.turn_id order by r.ready_at desc limit 1
		) release on true
		where u.call_id = ${callId} and u.owner_user_id = knowledge_partner()
			and u.retired_at is null
		order by u.deal_id, contact.name, u.id
	`.execute(tx);
	const copies = new Map<string, Snapshot["coverage"][number]["preparation"]>();
	for (const {
		deal_id,
		turn_state,
		work_state,
		outcome,
		review_required,
		released,
		...copy
	} of rows) {
		const list = copies.get(deal_id) ?? { candidate_facts: [], copies: [] };
		list.copies.push({
			...copy,
			state: copyState({
				...copy,
				turn_state,
				work_state,
				outcome,
				review_required,
				released,
			}),
		});
		copies.set(deal_id, list);
	}
	return copies;
}

async function readPrepared(tx: Transaction<DB>, callId: string) {
	const { rows } = await sql<{ deal_id: string }>`
		select deal_id from weekly_call_deal_owner
		where call_id = ${callId} and owner_user_id = knowledge_partner()
	`.execute(tx);
	return new Set(rows.map(({ deal_id }) => deal_id));
}

function coverageStatus(
	deal: Snapshot["roster"][number],
	prepared: boolean,
): Snapshot["coverage"][number]["status"] {
	if (!deal.active) return "unavailable";
	if (deal.owner === null) return "assign_owner";
	if (!prepared) return "pending";
	return "ready";
}

// The call screen's whole read. Excerpt words live in the expiring source and are read after commit.
export async function readSnapshotRows(
	tx: Transaction<DB>,
	week_of: string,
	at: string,
): Promise<SnapshotRows | null> {
	const viewer = await readViewer(tx);
	const call = await readCallRow(tx, week_of);
	if (!call) return null;
	const [roster, inputs, excerpts, copies, ownPrepared] = await Promise.all([
		readCallRoster(tx, call.id),
		readInputProgress(tx, call.id, at),
		readExcerpts(tx, call.id),
		readOwnCopies(tx, call.id),
		readPrepared(tx, call.id),
	]);
	const filed = new Set(
		excerpts.flatMap(({ status, deal_id }) =>
			status === "filed" && deal_id ? [deal_id] : [],
		),
	);
	const prepared = call.prepared_revision !== null;
	return {
		viewer: viewer.slug,
		call,
		roster,
		inputs,
		excerpts,
		coverage: roster.map((deal) => {
			const own = deal.owner === viewer.slug;
			return {
				deal_id: deal.id,
				status: coverageStatus(
					deal,
					prepared && (!own || ownPrepared.has(deal.id)),
				),
				discussed: deal.notes.length > 0 || filed.has(deal.id),
				preparation: own
					? (copies.get(deal.id) ?? { candidate_facts: [], copies: [] })
					: null,
			};
		}),
	};
}
