import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DraftRewriteTarget } from "../../shared/doc.ts";
import {
	type EmailCheckStatus,
	LEAD_DAILY_OUTREACH_VERSION,
	type LeadDailyOutreach,
	type LeadPlayCategory,
	type LeadVertical,
	type LeaseBucket,
	SEQUENCE_AUDIENCES,
} from "../../shared/lead-management-wire.ts";
import { Refusal } from "../answer.ts";
import { learnDraft, recordSignal } from "../doc-preference-learning.ts";
import type { DB } from "../next-database.d.ts";
import { trimmed } from "../prospect-eligibility.ts";
import { SaveRefusal } from "../save.ts";
import {
	approveCampaign,
	candidateBlock,
	corridorDevelopments,
	dailyPreviewFingerprint,
	eligibility,
	hashedUuid,
	leaseTiming,
	loadProspects,
	type OutreachFacts,
	outreachControl,
	ownerLock,
	type Prospect,
	partitionProspects,
	partnerName,
	prospectHolds,
	recipientLocks,
	reviewedTouches,
	type Sequence,
	savedWording,
	sequences,
	sourcedPracticeSignal,
	storedText,
	transitionEnrollments,
} from "./campaigns.ts";
import { classifyCandidate, leaseDates } from "./classify.ts";
import { sourceEmail, sourcePractice } from "./hub.ts";
import { LeadManagementError } from "./ingest.ts";
import { visitCorridor } from "./profile.ts";

const CENTRAL = "America/Chicago";
const DAY = 24 * 60 * 60_000;
const SKIPPED = "daily_skipped";
// Drafts of earlier days give their prospects back before a new day draws.
const EARLIER_DAYS = 7;
// Room for prospects a block or enrollment landing before the locked recheck sets aside.
const SHORTLIST_FACTOR = 3;
// Relocating owners have no campaign of their own; the second-location one speaks to them.
const BORROWED_PLAYS: Readonly<
	Partial<Record<string, readonly LeadPlayCategory[]>>
> = { "practice-owner-expansion": ["relocating"] };

const centralDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: CENTRAL,
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});
const centralWeekday = new Intl.DateTimeFormat("en-US", {
	timeZone: CENTRAL,
	weekday: "short",
});

const centralDate = (at: Date) => centralDay.format(at);
const weekday = (at: Date) =>
	!["Sat", "Sun"].includes(centralWeekday.format(at));

const dailyBatchId = (owner: string, date: string) =>
	hashedUuid(["daily outreach", owner, date]);

function earlierBatchIds(owner: string, date: string) {
	const day = Date.parse(date);
	return Array.from({ length: EARLIER_DAYS }, (_, index) =>
		dailyBatchId(
			owner,
			new Date(day - (index + 1) * DAY).toISOString().slice(0, 10),
		),
	);
}

// An estimated lease window already passed is the weakest reason to write.
const LEASE_WEIGHTS: Record<LeaseBucket, number> = {
	"0_12m": 12,
	"12_24m": 9,
	"24_36m": 6,
	past_due: 4,
};
const PRACTICE_FILING = 8;
const NEARBY_DEVELOPMENT = 6;

/** How strongly the facts on file give a reason to write today. */
function factScore(
	lease: LeaseBucket | null,
	facts: OutreachFacts | undefined,
) {
	return (
		(lease ? LEASE_WEIGHTS[lease] : 0) +
		(facts?.practice_signal ? PRACTICE_FILING : 0) +
		(facts?.corridor_signal ? NEARBY_DEVELOPMENT : 0)
	);
}

/** {@link factScore} for candidate `c`, from its lease estimate, sourced filings and corridor. */
function poolFactScore(at: Date, nearDevelopment: RawBuilder<unknown>) {
	const { start, endYearOne, endYearTwo, endYearThree } = leaseDates(at);
	return sql<number>`(case when c.estimated_lease_on < ${start}::date then ${sql.lit(LEASE_WEIGHTS.past_due)}
			when c.estimated_lease_on < ${endYearOne}::date then ${sql.lit(LEASE_WEIGHTS["0_12m"])}
			when c.estimated_lease_on < ${endYearTwo}::date then ${sql.lit(LEASE_WEIGHTS["12_24m"])}
			when c.estimated_lease_on < ${endYearThree}::date then ${sql.lit(LEASE_WEIGHTS["24_36m"])} else 0 end
		+ case when c.id in (select g.candidate_id from candidate_signal g where ${sourcedPracticeSignal})
			then ${sql.lit(PRACTICE_FILING)} else 0 end
		+ case when ${nearDevelopment} then ${sql.lit(NEARBY_DEVELOPMENT)} else 0 end)`;
}

const completeness = sql<number>`(case when ${sourcePractice} is not null then 1 else 0 end
	+ case when c.city is not null then 1 else 0 end
	+ case when c.vertical <> 'other' then 1 else 0 end)`;
// Best first: the strongest reason to write today, then a verified address, then fuller source facts.
const bestFirst = sql`fact_score desc, verified desc, completeness desc, id`;

const address = trimmed(sourceEmail);
const emailReady = (
	playCategories: readonly string[],
	statuses: readonly EmailCheckStatus[],
) => sql`from candidate c
	join lateral (select status from candidate_email_check where email = ${address} limit 1) ch on true
	where c.status = 'unreviewed' and c.action_channel = 'email'
		and c.play_category = any(${playCategories}::text[]) and ch.status = any(${statuses}::text[])`;

type Place = [state: string | null, county: string | null, city: string | null];

/** The places of email-ready prospects whose corridor has a development worth mentioning. */
async function developingPlaces(
	tx: Transaction<DB>,
	at: Date,
	ready: RawBuilder<unknown>,
): Promise<Place[]> {
	const { rows } = await sql<{
		state: string | null;
		county: string | null;
		city: string | null;
	}>`select distinct c.state, c.county, c.city ${ready}`.execute(tx);
	const corridors = new Set(
		rows.flatMap((place) => visitCorridor(place) ?? []),
	);
	const developing = new Set<string>(
		(await corridorDevelopments(tx, [...corridors], at)).map(
			({ corridor }) => corridor,
		),
	);
	return rows.flatMap(({ state, county, city }) => {
		const corridor = visitCorridor({ state, county, city });
		return corridor && developing.has(corridor) ? [[state, county, city]] : [];
	});
}

type PoolRow = {
	id: string;
	play_category: LeadPlayCategory;
	vertical: LeadVertical;
};

const plays = (sequence: Sequence) => [
	sequence.play_category,
	...(BORROWED_PLAYS[sequence.slug] ?? []),
];

function fit(sequence: Sequence, row: PoolRow) {
	if (!plays(sequence).includes(row.play_category)) return null;
	if (sequence.vertical) return sequence.vertical === row.vertical ? 2 : null;
	const audience = SEQUENCE_AUDIENCES[sequence.slug];
	if (!audience) return 0;
	return audience.includes(row.vertical) ? 1 : null;
}

function matchSequence(row: PoolRow, available: readonly Sequence[]) {
	let best: { sequence: Sequence; score: number } | undefined;
	for (const sequence of available) {
		const score = fit(sequence, row);
		if (score !== null && (!best || score > best.score))
			best = { sequence, score };
	}
	return best?.sequence;
}

/** Ranked rows, best first, taken one sequence at a time so each campaign gets its share. */
export function balancedPicks<Row extends PoolRow>(
	ranked: readonly Row[],
	available: readonly Sequence[],
) {
	const matched = ranked.flatMap((row) => {
		const sequence = matchSequence(row, available);
		return sequence ? [{ ...row, sequence }] : [];
	});
	const queues = [
		...Map.groupBy(matched, ({ sequence }) => sequence.id).values(),
	];
	const longest = Math.max(0, ...queues.map((queue) => queue.length));
	return Array.from({ length: longest }, (_, round) =>
		queues.flatMap((queue) => queue[round] ?? []),
	).flat();
}

async function rankedPool(
	tx: Transaction<DB>,
	at: Date,
	playCategories: readonly string[],
	statuses: readonly EmailCheckStatus[],
	perGroup: number,
) {
	const ready = emailReady(playCategories, statuses);
	const developing = JSON.stringify(await developingPlaces(tx, at, ready));
	const score = poolFactScore(
		at,
		sql`jsonb_build_array(c.state, c.county, c.city) in (select jsonb_array_elements(${developing}::jsonb))`,
	);
	// Blocked and duplicate addresses leave before ranking, so they never fill a group's places.
	const { rows } = await sql<PoolRow>`
		select id, play_category, vertical from (
			select *, row_number() over (partition by play_category, vertical order by ${bestFirst}) as place
			from (select distinct on (address) * from (select c.id, c.play_category, c.vertical, ${address} as address,
				${score} as fact_score, ch.status = 'verified' as verified, ${completeness} as completeness
			${ready}
				and c.id not in (select candidate_id from lead_sequence_enrollment
					where candidate_id is not null and stop_reason is distinct from 'draft_superseded')
				and ${address} not in (select recipient_email from lead_sequence_enrollment
					where stop_reason is distinct from 'draft_superseded')
				and ${candidateBlock} is null) cleared
			order by address, ${bestFirst}) pool
		) ranked
		where place <= ${perGroup}
		order by ${bestFirst} limit 500
	`.execute(tx);
	return rows;
}

type DraftRow = Prospect & {
	recipient_email: string;
	enrollment_id: string;
	sequence_id: string;
	enrollment_status: string;
	approved: boolean;
	profile_id: string;
	play_category: LeadPlayCategory;
	vertical: LeadVertical;
	email_status: EmailCheckStatus;
};

const playReasons: Record<LeadPlayCategory, string> = {
	associate: "Associate planning a first office",
	transition: "Practice transition ahead",
	startup: "New practice forming",
	expansion: "Second location in view",
	relocating: "Relocating to the area",
	lease_renewal: "Lease renewal window",
	unclassified: "Practice in the territory",
};

const asTag = (fact: string) =>
	fact
		.replace(/^an? /, "")
		.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());

function reason(row: DraftRow, at: Date, facts: OutreachFacts | undefined) {
	const { practice_name, lease_bucket } = classifyCandidate(row, at);
	const known = [
		facts?.practice_signal && asTag(facts.practice_signal),
		lease_bucket === "past_due"
			? "Estimated lease window passed"
			: lease_bucket && `Lease ending ${leaseTiming[lease_bucket]}`,
		facts?.corridor_signal && asTag(facts.corridor_signal),
	].filter(Boolean);
	const play = playReasons[row.play_category];
	const parts = known.length
		? [...known, play]
		: [
				play,
				row.email_status === "verified"
					? "verified email"
					: "mail server checked",
				practice_name && "practice on file",
			];
	return parts.filter(Boolean).join(" · ");
}

/** A drafted row's place in {@link bestFirst} order, from its loaded facts. */
function draftRank(
	row: DraftRow,
	at: Date,
	facts: OutreachFacts | undefined,
): [factScore: number, verified: number, completeness: number] {
	const { practice_name, lease_bucket } = classifyCandidate(row, at);
	return [
		factScore(lease_bucket, facts),
		Number(row.email_status === "verified"),
		Number(practice_name !== null) +
			Number(row.city !== null) +
			Number(row.vertical !== "other"),
	];
}

async function batchRows(tx: Transaction<DB>, owner: string, batch: string) {
	const { rows } = await sql<DraftRow>`
		select e.id as enrollment_id, e.sequence_id, e.status as enrollment_status, e.recipient_email,
			e.approved_at is not null as approved, coalesce(e.party_id, c.promoted_party_id, c.id) as profile_id,
			c.id, c.id as candidate_id, c.name, c.city, c.source_row, c.estimated_lease_on::text, c.status,
			c.promoted_party_id, null as block, c.play_category, c.vertical,
			coalesce(ch.status, 'unverified') as email_status
		from lead_sequence_enrollment e join candidate c on c.id = e.candidate_id
		left join candidate_email_check ch on ch.email = e.recipient_email
		where e.batch_id = ${batch} and e.owner_user_id = ${owner}
		order by c.id limit 50
	`.execute(tx);
	return rows;
}

export async function readDailyOutreach(
	tx: Transaction<DB>,
	owner: string,
	at = new Date(),
	attempted = false,
): Promise<LeadDailyOutreach> {
	const date = centralDate(at);
	const batch = dailyBatchId(owner, date);
	const [control, partner, available, rows] = await Promise.all([
		outreachControl(tx, owner),
		partnerName(tx, owner),
		sequences(tx),
		batchRows(tx, owner, batch),
	]);
	const saved = await savedWording(
		tx,
		rows.map(({ enrollment_id }) => enrollment_id),
	);
	const rank = (row: DraftRow) =>
		draftRank(row, at, saved.facts.get(row.enrollment_id));
	// Rows arrive in id order, so a stable sort settles full ties as the pool does.
	rows.sort((left, right) => {
		const [l, r] = [rank(left), rank(right)];
		return r[0] - l[0] || r[1] - l[1] || r[2] - l[2];
	});
	const empty = {
		schema_version: LEAD_DAILY_OUTREACH_VERSION,
		date,
		preview_fingerprint: null,
		approved: rows.filter(({ approved }) => approved).length,
		drafts: [],
	} satisfies Omit<LeadDailyOutreach, "state">;
	if (control.paused || !control.daily_cap)
		return { ...empty, state: "paused" };
	const drafts = rows.flatMap((row) => {
		const sequence = available.find(({ id }) => id === row.sequence_id);
		return row.enrollment_status === "draft_batch" && sequence
			? [
					{
						row,
						sequence,
						touches: reviewedTouches(sequence, row, partner, saved),
					},
				]
			: [];
	});
	if (!drafts.length)
		return {
			...empty,
			state:
				rows.length || attempted || !weekday(at) ? "settled" : "unprepared",
		};
	return {
		...empty,
		state: "ready",
		preview_fingerprint: dailyPreviewFingerprint(
			batch,
			control.allow_mx_only,
			drafts.flatMap(({ touches }) => touches),
		),
		drafts: drafts.map(({ row, sequence, touches }) => ({
			enrollment_id: row.enrollment_id,
			profile_id: row.profile_id,
			name: row.name,
			vertical: row.vertical,
			city: row.city,
			sequence_name: sequence.name,
			reason: reason(row, at, saved.facts.get(row.enrollment_id)),
			touches: touches.map(({ step_order, delay_days, subject, body }) => ({
				step_order,
				delay_days,
				subject,
				body,
			})),
		})),
	};
}

// Sends already on today's calendar use the same daily cap the new batch draws on.
async function bookedToday(tx: Transaction<DB>, owner: string, at: Date) {
	const now = sql`${at.toISOString()}::timestamptz`;
	const { rows } = await sql<{ booked: number }>`
		select count(*)::int as booked from lead_outreach_send
		where owner_user_id = ${owner} and status in ('queued', 'dispatched', 'sent', 'bounced')
			and coalesce(sent_at, scheduled_for) >= date_trunc('day', ${now}, ${CENTRAL})
			and coalesce(sent_at, scheduled_for) < (((${now} at time zone ${CENTRAL})::date + 1)::timestamp at time zone ${CENTRAL})
	`.execute(tx);
	return rows[0]?.booked ?? 0;
}

async function draftPicks(
	tx: Transaction<DB>,
	owner: string,
	batch: string,
	at: Date,
	cap: number,
	allowMxOnly: boolean,
) {
	const available = (await sequences(tx)).filter(
		({ active, steps }) => active && steps.length,
	);
	const shortlist = balancedPicks(
		await rankedPool(
			tx,
			at,
			[...new Set(available.flatMap(plays))],
			allowMxOnly ? ["verified", "mx_ok"] : ["verified"],
			cap * SHORTLIST_FACTOR,
		),
		available,
	).slice(0, cap * SHORTLIST_FACTOR);
	if (!shortlist.length) return;
	const audience = { candidate_ids: shortlist.map(({ id }) => id) };
	const initial = await loadProspects(tx, audience, false);
	const emails = initial.flatMap(({ recipient_email }) =>
		recipient_email ? [recipient_email] : [],
	);
	await recipientLocks(tx, emails);
	const prospects = new Map(
		(await loadProspects(tx, audience, true)).map((row) => [row.id, row]),
	);
	const ordered = shortlist.flatMap(({ id }) => prospects.get(id) ?? []);
	const [checks, holds] = await Promise.all([
		eligibility(tx, emails),
		prospectHolds(tx, ordered, owner),
	]);
	const sequenceOf = new Map(shortlist.map((row) => [row.id, row.sequence]));
	const picks = partitionProspects(
		ordered,
		checks,
		allowMxOnly,
		holds,
		owner,
	).eligible.slice(0, cap);
	await sql`
		insert into lead_sequence_enrollment (sequence_id, candidate_id, owner_user_id, recipient_email, batch_id)
		select i.sequence_id, i.candidate_id, ${owner}, i.recipient_email, ${batch}
		from jsonb_to_recordset(${JSON.stringify(
			picks.map((row) => ({
				sequence_id: sequenceOf.get(row.id)?.id,
				candidate_id: row.candidate_id,
				recipient_email: row.recipient_email,
			})),
		)}::jsonb) as i(sequence_id uuid, candidate_id uuid, recipient_email text)
		on conflict do nothing
	`.execute(tx);
}

/** Drafts today's batch once; later calls the same Central day return it unchanged. */
export async function prepareDailyOutreach(
	tx: Transaction<DB>,
	owner: string,
	at = new Date(),
) {
	await ownerLock(tx, owner);
	const date = centralDate(at);
	const batch = dailyBatchId(owner, date);
	const control = await outreachControl(tx, owner);
	const {
		rows: [drafted],
	} = await sql`
		select from lead_sequence_enrollment where batch_id = ${batch} and owner_user_id = ${owner} limit 1
	`.execute(tx);
	if (!drafted && !control.paused && control.daily_cap && weekday(at)) {
		await transitionEnrollments(
			tx,
			{
				status: "stopped_manual",
				stop_reason: "draft_superseded",
				match: sql`e.owner_user_id = ${owner} and e.batch_id = any(${earlierBatchIds(owner, date)}::uuid[])`,
			},
			["draft_batch"],
		);
		const slots = control.daily_cap - (await bookedToday(tx, owner, at));
		if (slots > 0)
			await draftPicks(tx, owner, batch, at, slots, control.allow_mx_only);
	}
	return readDailyOutreach(tx, owner, at, true);
}

export const dailySkipSchema = z.strictObject({ enrollment_id: z.uuid() });

export async function skipDailyDraft(
	tx: Transaction<DB>,
	owner: string,
	{ enrollment_id }: z.infer<typeof dailySkipSchema>,
	at = new Date(),
) {
	await ownerLock(tx, owner);
	const skipped = await transitionEnrollments(
		tx,
		{
			status: "stopped_manual",
			stop_reason: SKIPPED,
			match: sql`e.id = ${enrollment_id} and e.owner_user_id = ${owner}
				and e.batch_id = ${dailyBatchId(owner, centralDate(at))}`,
		},
		["draft_batch"],
	);
	if (!skipped.length) throw new LeadManagementError(404, "not_found");
	await recordSignal(tx, "daily_skip", `daily_skip/${enrollment_id}`);
	return readDailyOutreach(tx, owner, at);
}

const legacyDailyEdit = z.strictObject({
	enrollment_id: z.uuid(),
	subject: storedText.refine((text) => !/[\r\n]/.test(text)),
	body: storedText,
});

const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
export const dailyEditSchema = z.union([
	legacyDailyEdit,
	legacyDailyEdit.extend({
		idempotency_key: z.uuid().toLowerCase(),
		rewrite_id: z.uuid().toLowerCase().nullish(),
		preview_fingerprint: fingerprint,
	}),
]);

export async function dailyRewriteRestriction(
	tx: Transaction<DB>,
	owner: string,
	{
		enrollment_id,
		preview_fingerprint,
	}: Extract<DraftRewriteTarget, { kind: "daily" }>,
) {
	await ownerLock(tx, owner);
	const at = new Date();
	const current = await readDailyOutreach(tx, owner, at);
	const draft = current.drafts.find(
		(draft) => draft.enrollment_id === enrollment_id,
	);
	if (!draft?.touches.some(({ step_order }) => step_order === 1))
		return new Refusal(404, "not_found");
	if (current.preview_fingerprint !== preview_fingerprint)
		return new Refusal(409, "draft_changed");

	const batch = dailyBatchId(owner, current.date);
	const row = await tx
		.selectFrom("lead_sequence_enrollment")
		.innerJoin(
			"lead_sequence",
			"lead_sequence.id",
			"lead_sequence_enrollment.sequence_id",
		)
		.select(["candidate_id", "recipient_email"])
		.where("lead_sequence_enrollment.id", "=", enrollment_id)
		.where("lead_sequence.active", "=", true)
		.executeTakeFirst();
	if (!row?.candidate_id) return new Refusal(409, "draft_changed");
	const { candidate_id, recipient_email } = row;
	await recipientLocks(tx, [recipient_email]);
	const [prospects, checks, control] = await Promise.all([
		loadProspects(tx, { candidate_ids: [candidate_id] }, true),
		eligibility(tx, [recipient_email], batch),
		outreachControl(tx, owner),
	]);
	const holds = await prospectHolds(tx, prospects, owner);
	if (holds.get(candidate_id)?.owner_user_id === owner)
		holds.delete(candidate_id);
	const { eligible } = partitionProspects(
		prospects,
		checks,
		control.allow_mx_only,
		holds,
		owner,
	);
	return eligible[0]?.recipient_email === recipient_email
		? null
		: new Refusal(409, "draft_changed");
}

export async function writeDailyDraft(
	tx: Transaction<DB>,
	owner: string,
	input: z.infer<typeof dailyEditSchema>,
) {
	await ownerLock(tx, owner);
	const at = new Date();
	const { enrollment_id, subject, body } = input;
	let before: { subject: string; body: string } | undefined;
	if ("preview_fingerprint" in input) {
		const current = await readDailyOutreach(tx, owner, at);
		if (current.preview_fingerprint !== input.preview_fingerprint)
			throw new SaveRefusal(new Refusal(409, "batch_preview_changed"));
		before = current.drafts
			.find((d) => d.enrollment_id === enrollment_id.toLowerCase())
			?.touches.find((touch) => touch.step_order === 1);
		if (!before) throw new SaveRefusal(new Refusal(404, "not_found"));
	}
	const {
		rows: [draft],
	} = await sql`
		select from lead_sequence_enrollment
		where id = ${enrollment_id} and owner_user_id = ${owner} and status = 'draft_batch'
			and batch_id = ${dailyBatchId(owner, centralDate(at))}
		for update
	`.execute(tx);
	if (!draft) throw new SaveRefusal(new Refusal(404, "not_found"));
	await sql`
		insert into lead_outreach_draft_edit (enrollment_id, step_order, subject, body)
		values (${enrollment_id}, 1, ${subject}, ${body})
		on conflict (enrollment_id, step_order) do update set subject = excluded.subject, body = excluded.body
	`.execute(tx);
	if (before && "rewrite_id" in input && input.rewrite_id !== undefined) {
		const id = enrollment_id.toLowerCase();
		const revision = (await savedWording(tx, [id])).get(`${id}:1`)?.revision;
		if (revision)
			await learnDraft(
				tx,
				{
					kind: "daily",
					enrollment_id: id,
					preview_fingerprint: input.preview_fingerprint,
				},
				revision,
				before,
				input,
				input.rewrite_id,
			);
	}
}

export const dailyApproveSchema = z.strictObject({
	preview_fingerprint: fingerprint,
});

export function approveDailyOutreach(
	tx: Transaction<DB>,
	owner: string,
	{ preview_fingerprint }: z.infer<typeof dailyApproveSchema>,
	at = new Date(),
) {
	return approveCampaign(
		tx,
		owner,
		{ batch_id: dailyBatchId(owner, centralDate(at)), preview_fingerprint },
		true,
	);
}
