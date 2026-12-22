import { createHash } from "node:crypto";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	EMAIL_VERIFIER_PROVIDERS,
	type EmailCheckStatus,
	LEAD_CAMPAIGNS_VERSION,
	LEAD_OUTREACH_DUE_VERSION,
	type LeadCampaigns,
	type LeadOutreachDue,
	leadPlayCategorySchema,
	leadVerticalSchema,
	OUTREACH_BOUNCE_CIRCUIT_BREAKER,
	OUTREACH_GAP_MAX_MINUTES,
	OUTREACH_GAP_MIN_MINUTES,
	OUTREACH_HARD_CAP,
	OUTREACH_WEEK1_CAP,
} from "../../shared/lead-management.ts";
import {
	RADAR_CATEGORY_LABELS,
	RADAR_STAGE_LABELS,
	type RadarItem,
} from "../../shared/territory-radar-wire.ts";
import { linkActivity } from "../activity/next-record.ts";
import { heldEmails } from "../contact-holds.ts";
import { beforeEmailHistory } from "../leads/email-history.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import {
	candidateIdentity,
	type ProspectBlock,
	prospectBlock,
	trimmed,
} from "../prospect-eligibility.ts";
import { activeRadar } from "../territory-radar/noise.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import { candidateFields, classifyCandidate } from "./classify.ts";
import {
	type CandidateRow,
	candidateById,
	claimCandidate,
	partnerFirstName,
	sourceEmail,
} from "./hub.ts";
import { type emailChecksSchema, LeadManagementError } from "./ingest.ts";
import {
	naturalCase,
	outreachBodySha256,
	plainBody,
	withoutEmphasis,
} from "./outreach-text.ts";
import { visitCorridor } from "./profile.ts";

const paidProviders = EMAIL_VERIFIER_PROVIDERS.filter(
	(provider) => provider !== "local-mx",
);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CENTRAL = "America/Chicago";
const WINDOWS = [
	[465, 675],
	[810, 1260],
] as const;

type ScheduleTouch = {
	enrollment_id: string;
	step_order: number;
	delay_days: number;
};

function wallTime(timeZone: string) {
	const format = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
	return (instant: number) => {
		const parts = new Map(
			format
				.formatToParts(instant)
				.map(({ type, value }) => [type, Number(value)]),
		);
		return Date.UTC(
			parts.get("year") ?? 0,
			(parts.get("month") ?? 1) - 1,
			parts.get("day") ?? 1,
			parts.get("hour") ?? 0,
			parts.get("minute") ?? 0,
		);
	};
}

const calendarDay = (wall: number) => Math.floor(wall / DAY) * DAY;
const centralWallTime = wallTime(CENTRAL);

function inOutreachWindow(at: Date) {
	const local = centralWallTime(at.getTime());
	const weekday = new Date(local).getUTCDay();
	const minute = (local - calendarDay(local)) / MINUTE;
	return (
		weekday > 0 &&
		weekday < 6 &&
		WINDOWS.some(([start, end]) => minute >= start && minute <= end)
	);
}

function jitter(key: string) {
	const width = OUTREACH_GAP_MAX_MINUTES - OUTREACH_GAP_MIN_MINUTES + 1;
	return (
		OUTREACH_GAP_MIN_MINUTES +
		(createHash("sha256").update(key).digest().readUInt16BE() % width)
	);
}

function nextMinute(wall: number) {
	return wall % (30 * MINUTE) === 0 ? wall + MINUTE : wall;
}

function findWindowSlot({
	day,
	window: [startMinute, endMinute],
	earliest,
	previous,
	gap,
	reserved,
}: {
	day: number;
	window: readonly [number, number];
	earliest: number;
	previous: number;
	gap: number;
	reserved: readonly number[];
}) {
	const start = day + startMinute * MINUTE;
	const end = day + endMinute * MINUTE;
	const sameWindow = previous >= start && previous <= end;
	const minGap = OUTREACH_GAP_MIN_MINUTES * MINUTE;
	const maxGap = OUTREACH_GAP_MAX_MINUTES * MINUTE;
	const lower = Math.max(earliest, start, previous + minGap);
	const preferred = Math.max(
		lower,
		sameWindow ? previous + gap * MINUTE : start + (gap % 13) * MINUTE,
	);
	const fits = (time: number) =>
		reserved.every((other) => Math.abs(other - time) >= minGap);
	const target = nextMinute(preferred);
	if (
		target <= end &&
		(!sameWindow || target <= previous + maxGap) &&
		fits(target)
	)
		return target;
	const upper = Math.min(end, sameWindow ? previous + maxGap : end);
	for (let time = lower; time <= upper; time += MINUTE)
		if (time % (30 * MINUTE) !== 0 && fits(time)) return time;
	return null;
}

export function scheduleStaggeredSends<Touch extends ScheduleTouch>({
	sends,
	dailyCap,
	startAt,
	timeZone = CENTRAL,
	occupied = [],
}: {
	sends: readonly Touch[];
	dailyCap: number;
	startAt: Date;
	timeZone?: string;
	occupied?: readonly string[];
}): (Touch & { scheduled_for: string })[] {
	if (dailyCap <= 0 || !sends.length) return [];
	const cap = Math.min(dailyCap, OUTREACH_HARD_CAP);
	const toWall = wallTime(timeZone);
	const utc = (wall: number) => wall + (wall - toWall(wall));
	const firstAt = toWall(Math.ceil(startAt.getTime() / MINUTE) * MINUTE);
	const saved = occupied.map((iso) => toWall(Date.parse(iso)));
	const dayCounts = new Map<number, number>();
	for (const date of saved) {
		const day = calendarDay(date);
		dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
	}
	// Append after today's last reservation. Future reservations still leave room for earlier batches.
	const firstDay = calendarDay(firstAt);
	let previous = Math.max(
		-Infinity,
		...saved.filter(
			(date) => calendarDay(date) === firstDay && date <= firstAt,
		),
	);
	const byDay = Map.groupBy(saved, calendarDay);
	const pending = [
		...Map.groupBy(sends, ({ enrollment_id }) => enrollment_id).values(),
	].map((touches) => touches.sort((a, b) => a.step_order - b.step_order));
	const started = new Map<string, number>();
	const scheduled: (Touch & { scheduled_for: string })[] = [];

	function slot(earliest: number, gap: number) {
		for (let day = calendarDay(earliest); ; day += DAY) {
			const weekday = new Date(day).getUTCDay();
			if (!weekday || weekday === 6 || (dayCounts.get(day) ?? 0) >= cap)
				continue;
			const reserved = byDay.get(day) ?? [];
			for (const window of WINDOWS) {
				const found = findWindowSlot({
					day,
					window,
					earliest,
					previous,
					gap,
					reserved,
				});
				if (found !== null) return found;
			}
		}
	}

	while (pending.length) {
		const earliestAt = (touch: Touch) => {
			const first = started.get(touch.enrollment_id);
			return first === undefined
				? firstAt
				: Math.max(firstAt, calendarDay(first) + touch.delay_days * DAY);
		};
		pending.sort((left, right) => {
			const a = left[0];
			const b = right[0];
			if (!a || !b) return 0;
			return (
				earliestAt(a) - earliestAt(b) ||
				a.step_order - b.step_order ||
				a.enrollment_id.localeCompare(b.enrollment_id)
			);
		});
		const touches = pending[0];
		const touch = touches?.shift();
		if (!touch) break;
		if (!touches?.length) pending.shift();
		previous = slot(
			earliestAt(touch),
			jitter(`${touch.enrollment_id}:${touch.step_order}`),
		);
		const day = calendarDay(previous);
		dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
		if (!started.has(touch.enrollment_id))
			started.set(touch.enrollment_id, previous);
		scheduled.push({
			...touch,
			scheduled_for: new Date(utc(previous)).toISOString(),
		});
	}
	return scheduled;
}

export type Sequence = LeadCampaigns["sequences"][number];
type Control = NonNullable<LeadCampaigns["control"]>;

export async function sequences(tx: Transaction<DB>, id?: string) {
	const { rows } = await sql<Sequence>`
		select s.id, s.slug, s.name, s.play_category, s.vertical, s.description, s.active,
			greatest(s.updated_at, s.changed_at) as updated_at,
			coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'step_order', t.step_order, 'delay_days', t.delay_days,
				'subject_template', t.subject_template, 'body_template', t.body_template, 'offer_label', t.offer_label)
				order by t.step_order, t.changed_at) filter (where t.id is not null), '[]') as steps
		from lead_sequence s left join lead_sequence_step t on t.sequence_id = s.id
		${id ? sql`where s.id = ${id}` : sql``}
		group by s.id order by s.name, s.id
	`.execute(tx);
	return rows.map((sequence) => ({
		...sequence,
		updated_at: radarTimestamp(sequence.updated_at),
	}));
}

export const storedText = z
	.string()
	.trim()
	.min(1)
	.refine((text) => !text.includes("\0"));
export const sequenceEditSchema = z.strictObject({
	sequence_id: z.uuid(),
	steps: z
		.array(
			z.strictObject({
				id: z.uuid(),
				delay_days: z.int().min(0).max(365),
				subject_template: storedText.refine((text) => !/[\r\n]/.test(text)),
				body_template: storedText,
				offer_label: storedText,
			}),
		)
		.min(1)
		.max(20)
		.refine(
			(steps) => new Set(steps.map(({ id }) => id)).size === steps.length,
		),
});

export async function editSequence(
	tx: Transaction<DB>,
	input: z.infer<typeof sequenceEditSchema>,
) {
	const updated =
		await sql`update lead_sequence set updated_at = now() where id = ${input.sequence_id}`.execute(
			tx,
		);
	if (!updated.numAffectedRows) throw new LeadManagementError(404, "not_found");
	const steps = await sql`
		update lead_sequence_step s set delay_days = i.delay_days, subject_template = i.subject_template,
			body_template = i.body_template, offer_label = i.offer_label
		from jsonb_to_recordset(${JSON.stringify(input.steps)}::jsonb) as i(
			id uuid, delay_days integer, subject_template text, body_template text, offer_label text)
		where s.sequence_id = ${input.sequence_id} and s.id = i.id
	`.execute(tx);
	if (Number(steps.numAffectedRows) !== input.steps.length)
		throw new LeadManagementError(404, "sequence_step_not_found");
	return { sequences: await sequences(tx, input.sequence_id) };
}

export async function outreachControl(
	tx: Transaction<DB>,
	owner: string,
): Promise<Control> {
	const { rows } = await sql<Control>`
		select owner_user_id, daily_cap, paused, allow_mx_only, pause_reason,
			greatest(updated_at, changed_at) as updated_at
		from lead_outreach_control where owner_user_id = ${owner}
	`.execute(tx);
	const control = rows[0];
	return control
		? { ...control, updated_at: radarTimestamp(control.updated_at) }
		: {
				owner_user_id: owner,
				daily_cap: OUTREACH_WEEK1_CAP,
				paused: false,
				allow_mx_only: false,
				pause_reason: null,
				updated_at: new Date().toISOString(),
			};
}

export function ownerLock(tx: Transaction<DB>, owner: string) {
	return sql`select pg_advisory_xact_lock(hashtextextended(${`lead outreach ${owner}`}, 0))`.execute(
		tx,
	);
}

export const controlSchema = z
	.strictObject({
		daily_cap: z.int().min(0).max(OUTREACH_HARD_CAP).optional(),
		allow_mx_only: z.boolean().optional(),
		paused: z.boolean().optional(),
	})
	.refine((update) => Object.keys(update).length > 0);

export async function setOutreachControl(
	tx: Transaction<DB>,
	owner: string,
	update: z.infer<typeof controlSchema>,
) {
	await ownerLock(tx, owner);
	const prior = await outreachControl(tx, owner);
	await sql`
		insert into lead_outreach_control (owner_user_id, daily_cap, paused, allow_mx_only, pause_reason)
		values (${owner}, ${update.daily_cap ?? prior.daily_cap}, ${update.paused ?? prior.paused},
			${update.allow_mx_only ?? prior.allow_mx_only},
			${update.paused === undefined ? prior.pause_reason : update.paused ? "manual" : null})
		on conflict (owner_user_id) do update set daily_cap = excluded.daily_cap, paused = excluded.paused,
			allow_mx_only = excluded.allow_mx_only, pause_reason = excluded.pause_reason, updated_at = now()
	`.execute(tx);
	return { control: await outreachControl(tx, owner) };
}

const selection = {
	sequence_id: z.uuid(),
	allow_mx_only: z.boolean().optional(),
};
export const enrollmentSchema = z.union([
	z.strictObject({
		...selection,
		candidate_ids: z.array(z.uuid()).min(1).max(50),
	}),
	z.strictObject({ ...selection, party_ids: z.array(z.guid()).min(1).max(50) }),
	z.strictObject({
		...selection,
		child_job_ids: z.array(z.uuid()).min(1).max(50),
	}),
	z.strictObject({
		...selection,
		play: leadPlayCategorySchema,
		verticals: z.array(leadVerticalSchema).max(10),
		counties: z.array(z.string().trim().min(1)).max(50),
	}),
]);
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const approveSchema = z.strictObject({
	batch_id: z.uuid(),
	allow_mx_only: z.boolean().optional(),
	preview_fingerprint: sha256Schema.optional(),
});

type Enrollment = z.infer<typeof enrollmentSchema>;
type ProspectSelection = Exclude<Enrollment, { child_job_ids: string[] }>;
type ProspectAudience =
	| { candidate_ids: string[] }
	| { party_ids: string[] }
	| Pick<
			Extract<ProspectSelection, { play: unknown }>,
			"play" | "verticals" | "counties"
	  >;

export type Prospect = Pick<
	CandidateRow,
	| "id"
	| "name"
	| "city"
	| "source_row"
	| "estimated_lease_on"
	| "status"
	| "promoted_party_id"
> & {
	recipient_email: string | null;
	candidate_id: string | null;
	block: ProspectBlock | null;
};
type Recipient = Prospect & { recipient_email: string };

function prospectEmail(row: Prospect) {
	const raw = row.recipient_email?.trim().toLowerCase();
	return raw?.includes("@") ? raw : null;
}

type RecipientCheck = {
	email: string;
	status: EmailCheckStatus;
	provider: string | null;
	dnc: boolean;
	active: boolean;
};

export async function eligibility(
	tx: Transaction<DB>,
	recipients: string[],
	batch?: string,
) {
	const { rows } = await sql<RecipientCheck>`
		select e.email, coalesce(ch.status, 'unverified') as status, ch.provider,
			e.email in (${heldEmails(recipients)}) as dnc,
			exists (select from lead_sequence_enrollment a where a.recipient_email = e.email and a.status = 'active'
				and a.batch_id is distinct from ${batch ?? null}::uuid) as active
		from unnest(${recipients}::text[]) as e(email)
		left join candidate_email_check ch on ch.email = e.email
		limit 500
	`.execute(tx);
	return new Map(rows.map((row) => [row.email, row]));
}

function ineligible(row: RecipientCheck | undefined, allowMx: boolean) {
	if (row?.dnc) return "do_not_contact";
	if (row?.active) return "already_enrolled";
	if (row?.status === "verified" || (allowMx && row?.status === "mx_ok"))
		return null;
	return row?.status ?? "unverified";
}

export async function partnerName(tx: Transaction<DB>, owner: string) {
	const result = await sql<{
		name: string;
	}>`select name from party where id = ${owner}`.execute(tx);
	return result.rows[0]?.name ?? "";
}

export type OutreachFacts = {
	practice_signal: string | null;
	corridor_signal: string | null;
};
const factSlot = /\{\{(practice_signal|lease_timing|corridor_signal)\}\}/g;
const sentences = new Intl.Segmenter("en-US", { granularity: "sentence" });
const factDate = new Intl.DateTimeFormat("en-US", {
	dateStyle: "long",
	timeZone: CENTRAL,
});
export const leaseTiming = {
	past_due: "soon, if it has not already",
	"0_12m": "within the next 12 months",
	"12_24m": "in 12 to 24 months",
	"24_36m": "in 24 to 36 months",
};
const practiceSignals = new Map([
	["practice_location_added", "a new practice location"],
	["entity_formed", "a new business registration"],
	["license_issued", "a new professional license"],
	["medicare_enrollment", "a new Medicare enrollment"],
	["group_reassignment", "a Medicare group reassignment"],
	["nppes_new_npi", "a new provider registration"],
]);
/** A practice filing a partner can cite: linked to its public source or dated. */
export const sourcedPracticeSignal = sql`(g.source_url ~ '^https://' or g.signal_date is not null)
	and g.signal_kind = any(${[...practiceSignals.keys()]}::text[])`;
type Development = Pick<
	RadarItem,
	"corridor" | "category" | "stage" | "detected_at"
>;

/** The latest Territory Radar development firm enough to mention to a prospect, in each corridor that has one. */
export async function corridorDevelopments(
	tx: Transaction<DB>,
	corridors: readonly string[],
	at: Date,
) {
	if (!corridors.length) return [];
	const { rows } = await sql<Development>`
		select places.corridor, item.category, item.stage, item.detected_at
		from unnest(${corridors}::text[]) places(corridor)
		cross join lateral (
			select i.category, i.stage, i.detected_at from territory_radar_item i
			where i.corridor = places.corridor and ${activeRadar}
				and i.stage <> 'rumored' and i.category <> 'other' and i.detected_at <= ${at.toISOString()}
			order by i.detected_at desc, i.id desc limit 1
		) item
	`.execute(tx);
	return rows;
}

async function outreachFacts(
	tx: Transaction<DB>,
	recipients: RawBuilder<unknown>,
) {
	const { rows } = await sql<{
		id: string;
		city: string | null;
		state: string | null;
		county: string | null;
		signal_kind: string | null;
		signal_date: string | null;
	}>`
		with recipient as materialized (select r.id, r.candidate_id, r.promoted_party_id from ${recipients}),
		-- One pass over the filings: no index on the candidate covers every practice filing.
		filed as (
			select distinct on (linked.recipient) linked.recipient, g.signal_kind, g.signal_date::text
			from (
				select id as recipient, candidate_id from recipient where candidate_id is not null
				union all select r.id, c.id from recipient r join candidate c on c.promoted_party_id = r.promoted_party_id
					where r.candidate_id is null
			) linked
			join candidate_signal g on g.candidate_id = linked.candidate_id
			where ${sourcedPracticeSignal}
			order by linked.recipient, g.signal_date desc nulls last, g.id desc
		)
		select r.id, coalesce(c.city, p.city) as city,
			coalesce(c.state, county.state) as state,
			coalesce(c.county, regexp_replace(county.name, ' County$', '')) as county,
			filed.signal_kind, filed.signal_date
		from recipient r
		left join candidate c on c.id = r.candidate_id
		left join party p on p.id = r.promoted_party_id
		left join census_county county on county.county_fips = p.county_fips
		left join filed on filed.recipient = r.id
	`.execute(tx);
	const places = rows.map((row) => ({ ...row, corridor: visitCorridor(row) }));
	const corridors = [
		...new Set(places.flatMap(({ corridor }) => (corridor ? [corridor] : []))),
	];
	const nearby = await corridorDevelopments(tx, corridors, new Date());
	// Public project titles and summaries can identify another practice.
	const developments = new Map<string, string>(
		nearby.map((item) => {
			const kind = RADAR_CATEGORY_LABELS[item.category].toLowerCase();
			const article = /^[aeiou]/.test(kind) ? "an" : "a";
			const stage = RADAR_STAGE_LABELS[item.stage].toLowerCase();
			const date = factDate.format(new Date(item.detected_at));
			return [
				item.corridor,
				`${article} ${kind} project (${stage}, recorded ${date})`,
			];
		}),
	);
	return new Map(
		places.map(
			({ id, corridor, signal_kind, signal_date }): [string, OutreachFacts] => {
				const signal = practiceSignals.get(signal_kind ?? "");
				const date =
					signal_date && factDate.format(new Date(`${signal_date}T12:00:00Z`));
				return [
					id,
					{
						practice_signal:
							signal && date ? `${signal} (dated ${date})` : (signal ?? null),
						corridor_signal: corridor
							? (developments.get(corridor) ?? null)
							: null,
					},
				];
			},
		),
	);
}

export function personalize(
	sequence: Pick<Sequence, "steps">,
	person: Pick<
		Recipient,
		"name" | "city" | "source_row" | "estimated_lease_on" | "recipient_email"
	>,
	partner: string,
	facts?: OutreachFacts,
) {
	const { practice_name, lease_bucket } = classifyCandidate(person, new Date());
	const names = person.name
		.trim()
		.replace(/^Dr\.?\s+/i, "")
		.split(/\s+/);
	const field = candidateFields(person.source_row);
	const tokens = new Map([
		["first_name", naturalCase(field("first_name") ?? names[0] ?? "there")],
		["last_name", naturalCase(field("last_name") ?? names.slice(1).join(" "))],
		["practice_name", naturalCase(practice_name ?? "your practice")],
		["city", naturalCase(person.city ?? "your area")],
		["practice_signal", facts?.practice_signal],
		["lease_timing", lease_bucket ? leaseTiming[lease_bucket] : null],
		["corridor_signal", facts?.corridor_signal],
		["partner_name", partner],
	]);
	const missingFact = (text: string) =>
		[...text.matchAll(factSlot)].some(([, key]) => !tokens.get(key ?? ""));
	const fill = (template: string) => {
		const text = missingFact(template)
			? template
					.split(/\r?\n(?:[ \t]*\r?\n)+/)
					.map((paragraph) => {
						// Sentence segmentation otherwise leaves a title such as "Dr." behind.
						const marked = paragraph.replace(
							/\b(Dr|Mr|Mrs|Ms|Prof|St)\.(?=[ \t])/gi,
							"$1·",
						);
						return Array.from(sentences.segment(marked), ({ segment, index }) =>
							paragraph.slice(index, index + segment.length),
						)
							.filter((sentence) => !missingFact(sentence))
							.join("")
							.trim();
					})
					.filter(Boolean)
					.join("\n\n")
			: template;
		return text.replace(
			/\{\{([a-z_]+)\}\}/g,
			(token, key: string) => tokens.get(key) ?? token,
		);
	};
	return sequence.steps.map(
		({ step_order, delay_days, subject_template, body_template }) => ({
			step_order,
			delay_days,
			recipient_email: person.recipient_email,
			subject: withoutEmphasis(fill(subject_template))
				.replace(/[\r\n]+/g, " ")
				.trim(),
			body: plainBody(fill(body_template), partner),
		}),
	);
}

type Wording = { subject: string; body: string; revision: string | null };
type SavedWording = {
	get(key: string): Wording | undefined;
	facts: ReadonlyMap<string, OutreachFacts>;
};
const wordingKey = (enrollmentId: string, stepOrder: number) =>
	`${enrollmentId}:${stepOrder}`;

/** Wording partners saved over their drafted touches, kept exactly as typed. */
export async function savedWording(
	tx: Transaction<DB>,
	enrollmentIds: readonly string[],
): Promise<SavedWording> {
	const { rows } = await sql<
		Wording & { enrollment_id: string; step_order: number }
	>`
		select e.enrollment_id, e.step_order, e.subject, e.body, (
			select id::text as edit_revision from change
			where table_name = 'lead_outreach_draft_edit'
				and record = jsonb_build_object('enrollment_id', e.enrollment_id, 'step_order', e.step_order)
			order by id desc limit 1
		) as revision
		from lead_outreach_draft_edit e where e.enrollment_id = any(${enrollmentIds}::uuid[])
	`.execute(tx);
	const edits = new Map(
		rows.map(({ enrollment_id, step_order, subject, body, revision }) => [
			wordingKey(enrollment_id, step_order),
			{ subject, body, revision },
		]),
	);
	const facts = await outreachFacts(
		tx,
		sql`
		(select e.id, e.candidate_id, e.party_id as promoted_party_id
			from lead_sequence_enrollment e where e.id = any(${enrollmentIds}::uuid[])) r
	`,
	);
	return { get: (key: string) => edits.get(key), facts };
}

/** The touches a partner reviews and approves: the filled templates, with any wording the partner saved instead. */
export function reviewedTouches(
	sequence: Pick<Sequence, "steps">,
	person: Parameters<typeof personalize>[1] & { enrollment_id: string },
	partner: string,
	saved: SavedWording,
) {
	return personalize(
		sequence,
		person,
		partner,
		saved.facts.get(person.enrollment_id),
	).map((touch) => ({
		...touch,
		revision: null,
		...saved.get(wordingKey(person.enrollment_id, touch.step_order)),
		enrollment_id: person.enrollment_id,
	}));
}

export function dailyPreviewFingerprint(
	batchId: string,
	allowMxOnly: boolean,
	touches: ReturnType<typeof reviewedTouches>,
) {
	const revisions = touches
		.map(
			({ enrollment_id, step_order, revision }) =>
				[enrollment_id, step_order, revision] as const,
		)
		.sort(
			([left, leftStep], [right, rightStep]) =>
				left.localeCompare(right) || leftStep - rightStep,
		);
	return createHash("sha256")
		.update(
			JSON.stringify([
				previewFingerprint(batchId, allowMxOnly, touches),
				revisions,
			]),
		)
		.digest("hex");
}

export function previewFingerprint(
	batchId: string,
	allowMxOnly: boolean,
	touches: ReturnType<typeof personalize>,
) {
	const serializedTouches = touches.map(
		({ recipient_email, step_order, delay_days, subject, body }) =>
			JSON.stringify([recipient_email, step_order, delay_days, subject, body]),
	);
	return createHash("sha256")
		.update(JSON.stringify([batchId, allowMxOnly, serializedTouches.sort()]))
		.digest("hex");
}

// Keep the review on the Engine even when the preceding App omits its fingerprint.
// The batch's random UUID makes each preview unique, including identical retries.
function reviewedEnrollmentId(
	fingerprint: string,
	owner: string,
	sender: string,
	sequence: Sequence,
	row: Recipient,
) {
	return hashedUuid([
		fingerprint,
		owner,
		sender,
		sequence.id,
		sequence.updated_at,
		row.candidate_id,
		row.promoted_party_id,
		row.recipient_email,
	]);
}

export function hashedUuid(parts: readonly (string | null)[]) {
	const hex = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
	// UUIDv8 with an RFC 9562 variant.
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const partyAddress = sql`(select address::text from party_email where party_id = p.id order by is_primary desc, address limit 1)`;
const candidateAddress = sql`case when c.promoted_party_id is null then ${sourceEmail}
	else (select address::text from party_email where party_id = c.promoted_party_id
		and (is_primary or address = ${sourceEmail}) order by is_primary desc, address limit 1) end`;
// prospectEmail for an enrollment's candidate c or party p, so approval and release read one address.
const currentRecipient = trimmed(
	sql`case when c.id is not null then ${candidateAddress} else ${partyAddress} end`,
);

const recipientBlock = (
	party: RawBuilder<unknown>,
	email: RawBuilder<unknown>,
) =>
	prospectBlock({
		party,
		...candidateIdentity(sql.ref("c.source_row")),
		email,
	});

export const candidateBlock = recipientBlock(
	sql.ref("c.promoted_party_id"),
	candidateAddress,
);

export async function loadProspects(
	tx: Transaction<DB>,
	input: ProspectAudience,
	checkBlock: boolean,
) {
	const { rows } =
		"party_ids" in input
			? await sql<Prospect>`
		select p.id, null::uuid as candidate_id, p.name, p.city, jsonb_build_object('city', p.city, 'segment', r.segment) as source_row,
			r.estimated_lease_on::text, 'promoted' as status, p.id as promoted_party_id,
			${partyAddress} as recipient_email,
			${checkBlock ? prospectBlock({ party: sql.ref("p.id"), email: partyAddress, phone: sql`null`, npi: sql`null` }) : sql`null`} as block
		from party p join party_role r on p.id = r.party_id and r.role = 'lead'
		where p.id = any(${input.party_ids}::uuid[]) order by p.id limit 50
	`.execute(tx)
			: await sql<Prospect>`
		select c.id, c.id as candidate_id, c.name, c.city, c.source_row, c.estimated_lease_on::text, c.status, c.promoted_party_id,
			${candidateAddress} as recipient_email, ${checkBlock ? candidateBlock : sql`null`} as block
		from candidate c
		where ${
			"candidate_ids" in input
				? sql`c.id = any(${input.candidate_ids}::uuid[])`
				: sql`
			c.status = 'unreviewed' and c.play_category = ${input.play}
			${input.verticals.length ? sql`and c.vertical = any(${input.verticals}::text[])` : sql``}
			${input.counties.length ? sql`and lower(c.county) = any(${input.counties.map((county) => county.toLowerCase().replace(/ county$/, ""))}::text[])` : sql``}
		`
		}
		order by ${"play" in input ? sql`(c.action_channel = 'email') desc, ` : sql``}c.id limit 500
	`.execute(tx);
	return rows.map((row) => ({
		...row,
		recipient_email: prospectEmail(row),
	}));
}

function prospectRestriction(row: Prospect) {
	if (row.status !== "unreviewed" && row.status !== "promoted")
		return "candidate_already_reviewed";
	return row.block;
}

function exclusionReason(
	row: Prospect,
	seen: Set<string>,
	checks: Map<string, RecipientCheck>,
	allowMx: boolean,
) {
	const restriction = prospectRestriction(row);
	if (restriction) return restriction;
	if (!row.recipient_email) return "email_missing";
	if (!z.email().safeParse(row.recipient_email).success) return "invalid";
	if (seen.has(row.recipient_email)) return "duplicate_email";
	return ineligible(checks.get(row.recipient_email), allowMx);
}

export function partitionProspects(
	prospects: Prospect[],
	checks: Map<string, RecipientCheck>,
	allowMx: boolean,
	holds: Map<string, { first_name: string; owner_user_id: string }>,
	owner: string,
) {
	const seen = new Set<string>();
	const eligible: Recipient[] = [];
	const excluded: {
		candidate_id: string;
		reason: string;
		first_name?: string;
	}[] = [];
	for (const row of prospects) {
		const hold = holds.get(row.id);
		const partnerHold = hold && hold.owner_user_id !== owner;
		const reason = partnerHold
			? "held_by_partner"
			: hold
				? "already_enrolled"
				: exclusionReason(row, seen, checks, allowMx);
		if (reason || !row.recipient_email) {
			excluded.push({
				candidate_id: row.id,
				reason: reason ?? "email_missing",
				...(partnerHold && { first_name: hold.first_name }),
			});
			continue;
		}
		eligible.push({ ...row, recipient_email: row.recipient_email });
		seen.add(row.recipient_email);
		if (eligible.length === 50) break;
	}
	return { eligible, excluded };
}

// One sorted pass over email and party keys: a lead that changes address keeps the same party key, and a fixed order cannot deadlock.
export function recipientLocks(
	tx: Transaction<DB>,
	emails: readonly string[],
	parties: readonly string[] = [],
) {
	return sql`
		select pg_advisory_xact_lock(hashtextextended(key, 0))
		from (
			select distinct key from (
				select 'lead outreach email ' || email as key from unnest(${emails}::text[]) e(email)
				union all
				select 'lead outreach party ' || party from unnest(${parties}::text[]) p(party)
			) keys order by key limit 1000
		) locks
		limit 1000
	`.execute(tx);
}

const staleDraft = sql`e.changed_at < now() - interval '24 hours'`;

const enrolledParty = (party: RawBuilder<unknown>) => sql`(e.party_id = ${party}
	or e.candidate_id in (select id from candidate where promoted_party_id = ${party})
	or e.recipient_email in (select address::text from party_email where party_id = ${party}))`;

export async function leadsHeldByPartner(
	tx: Transaction<DB>,
	owner: string | RawBuilder<string>,
	leads: readonly string[],
) {
	const { rows } = await sql<{ id: string }>`
		select l.id from unnest(${leads}::uuid[]) l(id)
		where exists (
			select from lead_sequence_enrollment e
			where e.owner_user_id <> ${owner}
				and (e.status = 'active' or (e.status = 'draft_batch' and not ${staleDraft}))
				and ${enrolledParty(sql.ref("l.id"))}
		)
		limit 50
	`.execute(tx);
	return rows.map(({ id }) => id);
}

// Row security keeps another partner's jobs out, so their ids read as not reviewed.
async function reviewedLeads(tx: Transaction<DB>, jobs: readonly string[]) {
	const { rows } = await sql<{ lead_id: string }>`
		select lead_id from doc_child_job where id = any(${jobs}::uuid[]) and state = 'ready'
	`.execute(tx);
	if (rows.length !== new Set(jobs).size)
		throw new LeadManagementError(409, "not_reviewed");
	return [...new Set(rows.map(({ lead_id }) => lead_id))];
}

async function prospectSelection(
	tx: Transaction<DB>,
	request: Enrollment,
): Promise<ProspectSelection> {
	if (!("child_job_ids" in request)) return request;
	const { child_job_ids, ...selection } = request;
	return {
		...selection,
		party_ids: await reviewedLeads(tx, child_job_ids),
	};
}

async function retireDrafts(
	tx: Transaction<DB>,
	owner: string,
	ids: string[],
	emails: string[],
) {
	await transitionEnrollments(
		tx,
		{
			status: "stopped_manual",
			stop_reason: "draft_superseded",
			match: sql`${staleDraft}
			or (e.owner_user_id = ${owner} and (
				e.candidate_id = any(${ids}::uuid[]) or e.recipient_email = any(${emails}::text[])
			))`,
		},
		["draft_batch"],
	);
}

export async function prospectHolds(
	tx: Transaction<DB>,
	prospects: Prospect[],
	owner: string,
) {
	const { rows } = await sql<{
		id: string;
		first_name: string;
		owner_user_id: string;
	}>`
		select i.id, h.first_name, h.owner_user_id
		from jsonb_to_recordset(${JSON.stringify(prospects.map(({ id, candidate_id, promoted_party_id, recipient_email }) => ({ id, candidate_id, promoted_party_id, recipient_email })))}::jsonb)
			as i(id uuid, candidate_id uuid, promoted_party_id uuid, recipient_email text)
		cross join lateral (
			select ${partnerFirstName} as first_name, e.owner_user_id
			from lead_sequence_enrollment e join party p on p.id = e.owner_user_id
			where e.status in ('draft_batch', 'active')
				and (e.candidate_id = i.candidate_id or e.recipient_email = i.recipient_email
					or (e.owner_user_id <> ${owner} and ${enrolledParty(sql.ref("i.promoted_party_id"))}))
			order by (e.owner_user_id <> ${owner}) desc, e.id limit 1
		) h limit 500
	`.execute(tx);
	return new Map(rows.map((row) => [row.id, row]));
}

export async function enrollCampaign(
	tx: Transaction<DB>,
	owner: string,
	request: Enrollment,
) {
	const input = await prospectSelection(tx, request);
	const [available, control, partner] = await Promise.all([
		sequences(tx, input.sequence_id),
		outreachControl(tx, owner),
		partnerName(tx, owner),
	]);
	const sequence = available[0];
	if (!sequence?.active || !sequence.steps.length)
		throw new LeadManagementError(404, "sequence_not_found");
	await ownerLock(tx, owner);
	const initial = await loadProspects(tx, input, false);
	const emails = new Set(
		initial.flatMap(({ recipient_email }) =>
			recipient_email ? [recipient_email] : [],
		),
	);
	await recipientLocks(
		tx,
		[...emails],
		[
			...new Set(
				initial.flatMap(({ promoted_party_id }) =>
					promoted_party_id ? [promoted_party_id] : [],
				),
			),
		],
	);
	await retireDrafts(
		tx,
		owner,
		initial.flatMap(({ candidate_id }) => (candidate_id ? [candidate_id] : [])),
		[...emails],
	);
	const prospects = await loadProspects(tx, input, true);
	if (
		prospects.some(
			({ recipient_email }) => recipient_email && !emails.has(recipient_email),
		)
	)
		throw new LeadManagementError(409, "batch_preview_changed");
	const [checks, holds] = await Promise.all([
		eligibility(tx, [...emails]),
		prospectHolds(tx, prospects, owner),
	]);
	const allowMxOnly = input.allow_mx_only ?? control.allow_mx_only;
	const { eligible, excluded } = partitionProspects(
		prospects,
		checks,
		allowMxOnly,
		holds,
		owner,
	);
	const batch_id = crypto.randomUUID();
	const facts = sequence.steps.some(
		({ subject_template, body_template }) =>
			subject_template.search(factSlot) >= 0 ||
			body_template.search(factSlot) >= 0,
	)
		? await outreachFacts(
				tx,
				sql`
		jsonb_to_recordset(${JSON.stringify(
			eligible.map(({ id, candidate_id, promoted_party_id }) => ({
				id,
				candidate_id,
				promoted_party_id,
			})),
		)}::jsonb)
			as r(id uuid, candidate_id uuid, promoted_party_id uuid)
	`,
			)
		: undefined;
	const previews = eligible.flatMap((row) => {
		const check = checks.get(row.recipient_email);
		return personalize(sequence, row, partner, facts?.get(row.id)).map(
			(preview) => ({
				...preview,
				email_status: check?.status ?? "unverified",
				checked_by: check?.provider ?? null,
			}),
		);
	});
	const fingerprint = previewFingerprint(batch_id, allowMxOnly, previews);
	try {
		await sql`
		insert into lead_sequence_enrollment (id, sequence_id, candidate_id, party_id, owner_user_id, recipient_email, batch_id)
		select i.id, ${sequence.id}, i.candidate_id, i.promoted_party_id, ${owner}, i.recipient_email, ${batch_id}
		from jsonb_to_recordset(${JSON.stringify(
			eligible.map((row) => ({
				id: reviewedEnrollmentId(fingerprint, owner, partner, sequence, row),
				candidate_id: row.candidate_id,
				promoted_party_id: row.promoted_party_id,
				recipient_email: row.recipient_email,
			})),
		)}::jsonb) as i(id uuid, candidate_id uuid, promoted_party_id uuid, recipient_email text)
	`.execute(tx);
	} catch (error) {
		if (
			error instanceof Error &&
			"code" in error &&
			error.code === "23505" &&
			"constraint" in error &&
			(error.constraint === "lead_sequence_enrollment_held_email" ||
				error.constraint === "lead_sequence_enrollment_held_candidate")
		)
			throw new LeadManagementError(409, "held_by_partner");
		throw error;
	}
	return {
		batch_id,
		...("child_job_ids" in request
			? {
					excluded: excluded.filter(({ reason }) => reason !== "email_missing"),
					missing_contact: excluded.flatMap(({ candidate_id, reason }) =>
						reason === "email_missing" ? [{ candidate_id }] : [],
					),
				}
			: { excluded }),
		previews,
		sender: partner,
		preview_fingerprint: fingerprint,
	};
}

type EnrollmentTransition = {
	enrollment_id: string;
	status: "active" | "completed" | StopStatus | "stopped_manual";
	stop_reason?: string | null;
	stopped_at?: string;
	approved_by_user_id?: string | null;
};

type EnrollmentSelection = Omit<EnrollmentTransition, "enrollment_id"> & {
	match: RawBuilder<unknown>;
};

export async function transitionEnrollments(
	tx: Transaction<DB>,
	transitions: EnrollmentTransition[] | EnrollmentSelection,
	allowedFrom: readonly string[],
) {
	if (Array.isArray(transitions) && !transitions.length) return [];
	const changes = Array.isArray(transitions)
		? {
				from: sql`jsonb_to_recordset(${JSON.stringify(transitions)}::jsonb)
				as i(enrollment_id uuid, status text, stop_reason text, stopped_at timestamptz, approved_by_user_id uuid)`,
				match: sql`e.id = i.enrollment_id`,
			}
		: {
				from: sql`(values (${transitions.status}::text, ${transitions.stop_reason ?? null}::text,
				${transitions.stopped_at ?? null}::timestamptz, ${transitions.approved_by_user_id ?? null}::uuid))
				as i(status, stop_reason, stopped_at, approved_by_user_id)`,
				match: transitions.match,
			};
	const { rows } = await sql<{ id: string }>`
		update lead_sequence_enrollment e
		set status = i.status,
			stop_reason = coalesce(i.stop_reason, e.stop_reason),
			stopped_at = case when i.status like 'stopped_%' then coalesce(i.stopped_at, now()) else e.stopped_at end,
			approved_by_user_id = coalesce(i.approved_by_user_id, e.approved_by_user_id),
			approved_at = case when i.status = 'active' then now() else e.approved_at end
		from ${changes.from}
		where (${changes.match}) and e.status = any(${allowedFrom}::text[])
		returning e.id
	`.execute(tx);
	return rows.map(({ id }) => id);
}

async function setOutreachSendStatus(
	tx: Transaction<DB>,
	{
		match,
		status,
		sentAt = null,
		sentItemId = null,
		sentMessageId = null,
		failureReason = null,
		allowedFrom,
	}: {
		match: RawBuilder<unknown>;
		status: "sent" | "failed" | "cancelled" | "bounced";
		sentAt?: string | null;
		sentItemId?: string | null;
		sentMessageId?: string | null;
		failureReason?: string | null;
		allowedFrom: readonly string[];
	},
) {
	const { rows } = await sql<{ id: string }>`
		update lead_outreach_send
		set status = ${status},
			sent_at = coalesce(${sentAt}::timestamptz, sent_at),
			sent_item_id = coalesce(${sentItemId}, sent_item_id),
			sent_message_id = coalesce(${sentMessageId}, sent_message_id),
			failure_reason = coalesce(${failureReason}, failure_reason)
		where (${match}) and status = any(${allowedFrom}::text[])
		returning id
	`.execute(tx);
	return rows.map(({ id }) => id);
}

const firstScheduled = (sends: readonly { scheduled_for: string }[]) =>
	sends.map(({ scheduled_for }) => scheduled_for).sort()[0] ?? null;

// A daily batch spans sequences and is approved against its preview fingerprint alone.
export async function approveCampaign(
	tx: Transaction<DB>,
	owner: string,
	input: z.infer<typeof approveSchema>,
	daily = false,
) {
	await ownerLock(tx, owner);
	const loadBatch = () =>
		sql<
			Recipient & {
				enrollment_id: string;
				sequence_id: string;
				enrollment_status: string;
				current_address: string | null;
				stop_reason: string | null;
			}
		>`
		select e.id as enrollment_id, e.sequence_id, e.status as enrollment_status, e.stop_reason, e.recipient_email,
			${currentRecipient} as current_address,
			coalesce(c.id, p.id) as id, c.id as candidate_id, coalesce(c.name, p.name) as name,
			coalesce(c.status, 'promoted') as status, case when c.id is not null then c.city else p.city end as city,
			coalesce(c.source_row, jsonb_build_object('city', p.city, 'segment', r.segment)) as source_row,
			(case when c.id is not null then c.estimated_lease_on else r.estimated_lease_on end)::text as estimated_lease_on,
			coalesce(c.promoted_party_id, e.party_id) as promoted_party_id,
			${recipientBlock(sql`coalesce(c.promoted_party_id, e.party_id)`, currentRecipient)} as block
		from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
		left join party p on p.id = e.party_id
		left join party_role r on r.party_id = p.id and r.role = 'lead'
		where e.batch_id = ${input.batch_id} and e.owner_user_id = ${owner} order by e.recipient_email limit 50
	`.execute(tx);
	const initial = (await loadBatch()).rows;
	if (!initial.length) throw new LeadManagementError(404, "batch_not_found");
	await recipientLocks(
		tx,
		initial.map(({ recipient_email }) => recipient_email),
	);
	const { rows } = await loadBatch();
	const draft = rows.filter((row) => row.enrollment_status === "draft_batch");
	const now = new Date();
	const at = sql`${now.toISOString()}::timestamptz`;
	if (!draft.length) {
		if (rows.every((row) => row.stop_reason === "draft_superseded"))
			throw new LeadManagementError(409, "batch_superseded");
		return { batch_id: input.batch_id, replayed: true };
	}
	const [control, partner, available, checks, occupied] = await Promise.all([
		outreachControl(tx, owner),
		partnerName(tx, owner),
		sequences(tx).then(
			(all) => new Map(all.map((sequence) => [sequence.id, sequence])),
		),
		eligibility(
			tx,
			draft.map(({ recipient_email }) => recipient_email),
			input.batch_id,
		),
		sql<{ at: string }>`
			select coalesce(sent_at, scheduled_for) as at from lead_outreach_send
			where owner_user_id = ${owner} and status in ('queued', 'dispatched', 'sent', 'bounced')
				and scheduled_for >= date_trunc('day', ${at}, ${CENTRAL}) - interval '1 day'
				and coalesce(sent_at, scheduled_for) >= date_trunc('day', ${at}, ${CENTRAL})
			limit 5000
		`.execute(tx),
	]);
	const saved = await savedWording(
		tx,
		draft.map(({ enrollment_id }) => enrollment_id),
	);
	if (!control.daily_cap)
		throw new LeadManagementError(409, "outreach_cap_zero");
	if (daily && control.paused)
		throw new LeadManagementError(409, "outreach_paused");
	if (
		draft.some(({ sequence_id }) => {
			const sequence = available.get(sequence_id);
			return !sequence?.active || !sequence.steps.length;
		})
	)
		throw new LeadManagementError(409, "sequence_unavailable");
	const allowMxOnly = input.allow_mx_only ?? control.allow_mx_only;
	const allowed: typeof draft = [];
	const excluded: { enrollment_id: string; reason: string }[] = [];
	for (const row of draft) {
		const reason =
			prospectRestriction(row) ??
			ineligible(checks.get(row.recipient_email), allowMxOnly);
		if (reason) excluded.push({ enrollment_id: row.enrollment_id, reason });
		else allowed.push(row);
	}
	const reviewed = (
		daily ? draft : rows.filter((row) => row.stop_reason !== "draft_superseded")
	).flatMap((row) => {
		const sequence = available.get(row.sequence_id);
		return sequence ? reviewedTouches(sequence, row, partner, saved) : [];
	});
	const fingerprint = daily
		? dailyPreviewFingerprint(input.batch_id, allowMxOnly, reviewed)
		: previewFingerprint(input.batch_id, allowMxOnly, reviewed);
	const sameRecipients = draft.every((row) => {
		const sequence = available.get(row.sequence_id);
		return (
			sequence &&
			row.recipient_email === row.current_address &&
			(daily ||
				row.enrollment_id ===
					reviewedEnrollmentId(fingerprint, owner, partner, sequence, row))
		);
	});
	if (
		(input.preview_fingerprint && input.preview_fingerprint !== fingerprint) ||
		!sameRecipients
	)
		throw new LeadManagementError(409, "batch_preview_changed");
	const allowedIds = new Set(allowed.map(({ enrollment_id }) => enrollment_id));
	const sends = scheduleStaggeredSends({
		sends: reviewed.filter(({ enrollment_id }) =>
			allowedIds.has(enrollment_id),
		),
		dailyCap: control.daily_cap,
		startAt: now,
		occupied: occupied.rows.map(({ at }) => radarTimestamp(at)),
	}).map((send) => ({
		...send,
		body_sha256: outreachBodySha256(send.body),
	}));
	await transitionEnrollments(
		tx,
		excluded.map(({ enrollment_id, reason }) => ({
			enrollment_id,
			status: reason === "do_not_contact" ? "stopped_dnc" : "stopped_manual",
			stop_reason: reason,
		})),
		["draft_batch"],
	);
	const activated = await transitionEnrollments(
		tx,
		allowed.map(({ enrollment_id }) => ({
			enrollment_id,
			status: "active",
			approved_by_user_id: owner,
		})),
		["draft_batch"],
	);
	const ids = new Set(activated);
	const queued = sends.filter(({ enrollment_id }) => ids.has(enrollment_id));
	await sql`
		insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email,
			subject, body, scheduled_for, body_sha256)
		select enrollment_id, step_order, ${owner}, recipient_email, subject, body, scheduled_for, body_sha256
		from jsonb_to_recordset(${JSON.stringify(queued)}::jsonb) as i(enrollment_id uuid, step_order integer,
			recipient_email text, subject text, body text, scheduled_for timestamptz, body_sha256 text)
		on conflict (enrollment_id, step_order) do nothing
	`.execute(tx);
	return {
		batch_id: input.batch_id,
		approved: activated.length,
		sends_queued: queued.length,
		first_scheduled_at: firstScheduled(queued),
		excluded,
	};
}

const today = sql`date_trunc('day', now(), 'America/Chicago')`;
const tomorrow = sql`(((now() at time zone 'America/Chicago')::date + 1)::timestamp at time zone 'America/Chicago')`;

const OUTREACH_FOLLOW_UP_HOLD_REASON =
	"Held: follow-ups wait until they can be sent as a reply in the original conversation";
const OUTREACH_FOLLOW_UP_DRAFT_HOLD_REASON =
	"Held: follow-up waits for Doc to draft a fresh message from Touch 1";
// Owner ruling 2026-12-20 (#3774, #3812): follow-ups stay held until threaded Outlook reply
// sending lands (#3768), and even after threading turns on, a static template may never send.
const THREADED_FOLLOW_UP_RELEASE_ENABLED = false;

export function canReleaseOutreachStep(
	stepOrder: RawBuilder<unknown>,
	personalizedAt: RawBuilder<unknown>,
) {
	return sql`(${stepOrder} = 1 or (${THREADED_FOLLOW_UP_RELEASE_ENABLED}::boolean and ${stepOrder} > 1 and ${personalizedAt} is not null))`;
}

export function outreachSendHoldReason(
	stepOrder: RawBuilder<unknown>,
	status?: RawBuilder<unknown>,
	personalizedAt?: RawBuilder<unknown>,
) {
	const pending = status
		? sql`${status} in ('queued', 'dispatched') and `
		: sql``;
	if (!THREADED_FOLLOW_UP_RELEASE_ENABLED) {
		return sql<string | null>`case when ${pending}${stepOrder} > 1
			then ${OUTREACH_FOLLOW_UP_HOLD_REASON} else null end`;
	}
	const missingDraft = personalizedAt
		? sql`${personalizedAt} is null`
		: sql`true`;
	return sql<
		string | null
	>`case when ${pending}${stepOrder} > 1 and ${missingDraft}
		then ${OUTREACH_FOLLOW_UP_DRAFT_HOLD_REASON} else null end`;
}

export async function outreachQueue(tx: Transaction<DB>, owner: string) {
	const [queue, sends, stops] = await Promise.all([
		sql<LeadCampaigns["queue"][number]>`
			select id, enrollment_id, step_order, owner_user_id, recipient_email, subject, scheduled_for, status,
				${outreachSendHoldReason(sql.ref("step_order"), sql.ref("status"), sql.ref("personalized_at"))} as hold_reason
			from lead_outreach_send where owner_user_id = ${owner}
				and scheduled_for >= ${today} and scheduled_for < ${tomorrow}
			order by scheduled_for, id
		`.execute(tx),
		sql<{ sent: number; bounced: number }>`
			select count(*) filter (where sent_at >= ${today})::int as sent,
				count(*) filter (where status = 'bounced' and changed_at >= ${today})::int as bounced
			from lead_outreach_send where owner_user_id = ${owner}
		`.execute(tx),
		sql<{ replied: number; auto_stopped: number }>`
			select count(*) filter (where status = 'stopped_reply')::int as replied, count(*)::int as auto_stopped
			from lead_sequence_enrollment where owner_user_id = ${owner} and coalesce(stopped_at, changed_at) >= ${today}
				and status in ('stopped_reply', 'stopped_bounce', 'stopped_dnc')
		`.execute(tx),
	]);
	return {
		schema_version: LEAD_CAMPAIGNS_VERSION,
		queue: queue.rows.map((send) => ({
			...send,
			scheduled_for: radarTimestamp(send.scheduled_for),
		})),
		counts: {
			sent: 0,
			replied: 0,
			bounced: 0,
			auto_stopped: 0,
			...sends.rows[0],
			...stops.rows[0],
		},
	};
}

export async function dueOutreach(
	tx: Transaction<DB>,
	owner: string,
	limit: number,
): Promise<LeadOutreachDue> {
	await ownerLock(tx, owner);
	const control = await outreachControl(tx, owner);
	const empty = {
		schema_version: LEAD_OUTREACH_DUE_VERSION,
		sends: [],
	} satisfies LeadOutreachDue;
	const now = new Date();
	if (control.paused || !control.daily_cap || !inOutreachWindow(now))
		return empty;
	const at = sql`${now.toISOString()}::timestamptz`;
	const gapCutoff = new Date(
		now.getTime() - OUTREACH_GAP_MIN_MINUTES * MINUTE,
	).toISOString();
	const { rows } = await sql<LeadOutreachDue["sends"][number]>`
		with capacity as (
			select case when max(sent_at) > ${gapCutoff}::timestamptz then 0
				else greatest(0, ${control.daily_cap} - count(*)) end as available
			from lead_outreach_send where owner_user_id = ${owner}
				and sent_at >= date_trunc('day', ${at}, ${CENTRAL})
				and sent_at < (((${at} at time zone ${CENTRAL})::date + 1)::timestamp at time zone ${CENTRAL})
		)
		select s.id, s.enrollment_id, s.step_order, s.owner_user_id, s.recipient_email,
			s.subject, s.body, s.scheduled_for, s.body_sha256
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		left join candidate c on c.id = e.candidate_id left join party p on p.id = e.party_id
		join candidate_email_check ch on ch.email = s.recipient_email
		where s.owner_user_id = ${owner} and s.scheduled_for <= ${at} and s.status in ('queued', 'dispatched')
			and ${canReleaseOutreachStep(sql.ref("s.step_order"), sql.ref("s.personalized_at"))}
			and (s.step_order = 1 or s.personalized_at is not null)
			and e.status = 'active'
			and (
				(ch.status = 'verified' and ch.provider = any(${paidProviders}::text[]))
				or (${control.allow_mx_only}::boolean and ch.status = 'mx_ok' and ch.provider = 'local-mx')
			)
			and s.recipient_email = ${currentRecipient}
			and (c.status is null or c.status not in ('declined', 'suppressed'))
			-- A late touch still waits the reviewed interval before the next one.
			and not exists (
				select from lead_outreach_send earlier where earlier.enrollment_id = s.enrollment_id
				and earlier.step_order < s.step_order and (earlier.status in ('queued', 'dispatched')
					or earlier.sent_at + (s.scheduled_for - earlier.scheduled_for) > ${at})
			)
			and ${recipientBlock(sql`coalesce(c.promoted_party_id, e.party_id)`, sql.ref("s.recipient_email"))} is null
		order by s.scheduled_for, s.id limit (select least(available, ${limit}) from capacity)
	`.execute(tx);
	return {
		...empty,
		sends: rows.map((send) => ({
			...send,
			scheduled_for: radarTimestamp(send.scheduled_for),
		})),
	};
}

// Bare like email.message_id: Studio strips the angle brackets the header carries.
const messageIdSchema = z
	.string()
	.transform((id) => id.replace(/^[\s<>]+|[\s<>]+$/g, ""))
	.pipe(storedText.refine((id) => !/[\r\n]/.test(id)));

export const receiptSchema = z.discriminatedUnion("status", [
	z.strictObject({
		status: z.literal("sent"),
		sent_item_id: storedText,
		sent_message_id: messageIdSchema.optional(),
		sent_at: z.iso.datetime({ offset: true }),
		body_sha256: sha256Schema,
	}),
	z.strictObject({
		status: z.enum(["failed", "cancelled"]),
		reason: storedText.optional(),
		failure_reason: storedText.optional(),
		body_sha256: sha256Schema.optional(),
	}),
]);

type OutreachReceipt = z.infer<typeof receiptSchema>;

const receiptFields = (receipt: OutreachReceipt) =>
	receipt.status === "sent"
		? {
				sentAt: receipt.sent_at,
				sentItemId: receipt.sent_item_id,
				sentMessageId: receipt.sent_message_id ?? null,
				failureReason: null,
			}
		: {
				sentAt: null,
				sentItemId: null,
				sentMessageId: null,
				failureReason: receipt.reason ?? receipt.failure_reason ?? null,
			};

export async function recordOutreachReceipt(
	tx: Transaction<DB>,
	owner: string,
	id: string,
	receipt: OutreachReceipt,
) {
	await ownerLock(tx, owner);
	const {
		rows: [existing],
	} = await sql<{
		status: string;
		sent_item_id: string | null;
		sent_message_id: string | null;
		body_sha256: string;
		enrollment_id: string;
		party_id: string | null;
		recipient_email: string;
		subject: string;
	}>`
		select s.status, s.sent_item_id, s.sent_message_id, s.body_sha256, s.enrollment_id, s.subject, s.recipient_email,
			coalesce(e.party_id, c.promoted_party_id) as party_id
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		left join candidate c on c.id = e.candidate_id
		where s.id = ${id} and s.owner_user_id = ${owner} limit 1
	`.execute(tx);
	if (!existing) throw new LeadManagementError(404, "not_found");
	if (receipt.body_sha256 && receipt.body_sha256 !== existing.body_sha256)
		throw new LeadManagementError(409, "send_body_changed");
	const sent = receipt.status === "sent";
	const fields = receiptFields(receipt);
	const alreadyBounced = sent && existing.status === "bounced";
	if (
		(existing.status === receipt.status || alreadyBounced) &&
		(!sent || existing.sent_item_id === receipt.sent_item_id)
	) {
		await backfillMessageId(
			tx,
			id,
			existing.sent_message_id,
			fields.sentMessageId,
		);
		return { id, status: existing.status, replayed: true };
	}
	const allowedFrom =
		alreadyBounced && existing.sent_item_id === null
			? ["bounced"]
			: ["queued", "dispatched"];
	const status = alreadyBounced ? "bounced" : receipt.status;
	const updated = await setOutreachSendStatus(tx, {
		match: sql`id = ${id}`,
		status,
		...fields,
		allowedFrom,
	});
	if (!updated.length)
		throw new LeadManagementError(409, "send_already_decided");
	if (alreadyBounced) return { id, status, replayed: false };
	if (sent) {
		await recordSentActivity(tx, {
			owner,
			partyId: existing.party_id,
			subject: existing.subject,
			sentAt: receipt.sent_at,
		});
		const stop = await scanRecentResponses(
			tx,
			owner,
			id,
			existing.recipient_email,
			receipt.sent_at,
		);
		if (stop?.status === "stopped_bounce")
			return { id, status: "bounced", replayed: false };
	}
	await finishEnrollmentSend(tx, existing.enrollment_id, fields.failureReason);
	return { id, status, replayed: false };
}

// A replay from a newer sender may add the Message-ID an older receipt lacked, never change it.
async function backfillMessageId(
	tx: Transaction<DB>,
	id: string,
	stored: string | null,
	received: string | null,
) {
	if (!received || stored === received) return;
	if (stored) throw new LeadManagementError(409, "send_message_id_changed");
	await sql`update lead_outreach_send set sent_message_id = ${received}
		where id = ${id} and sent_message_id is null`.execute(tx);
}

async function recordSentActivity(
	tx: Transaction<DB>,
	{
		owner,
		partyId,
		subject,
		sentAt,
	}: {
		owner: string;
		partyId: string | null;
		subject: string;
		sentAt: string;
	},
) {
	if (!partyId) return;
	await sql`
				with saved as (
					insert into activity (kind, happened_at, from_party_id, summary)
					values ('note', ${sentAt}, ${owner}, ${`Outreach email sent: ${subject}`})
					returning id
				)
				insert into activity_about (activity_id, party_id)
				select id, ${partyId} from saved
				on conflict do nothing
			`.execute(tx);
}

async function finishEnrollmentSend(
	tx: Transaction<DB>,
	enrollmentId: string,
	reason: string | null,
) {
	if (reason === "do_not_contact") {
		await stopEnrollments(tx, [enrollmentId], "stopped_dnc", reason);
	} else {
		const remaining = await sql<{ id: string }>`
			select id from lead_outreach_send
			where enrollment_id = ${enrollmentId} and status in ('queued', 'dispatched')
			limit 1
		`.execute(tx);
		if (!remaining.rows.length) {
			await transitionEnrollments(
				tx,
				[{ enrollment_id: enrollmentId, status: "completed" }],
				["active"],
			);
		}
	}
}

type StopStatus = "paused" | "stopped_reply" | "stopped_bounce" | "stopped_dnc";

async function stopEnrollments(
	tx: Transaction<DB>,
	enrollmentIds: readonly string[],
	status: StopStatus,
	reason: string,
	keepSendIds: readonly string[] = [],
	stoppedAt?: string,
) {
	const stopped = await transitionEnrollments(
		tx,
		enrollmentIds.map((enrollment_id) => ({
			enrollment_id,
			status,
			stop_reason: reason,
			...(stoppedAt && { stopped_at: stoppedAt }),
		})),
		["active", "completed", "paused"],
	);
	await cancelQueuedSends(tx, stopped, reason, keepSendIds);
	return stopped;
}

async function cancelQueuedSends(
	tx: Transaction<DB>,
	enrollmentIds: string[],
	reason: string,
	keepSendIds: readonly string[] = [],
) {
	if (!enrollmentIds.length) return;
	await setOutreachSendStatus(tx, {
		match: sql`enrollment_id = any(${enrollmentIds}::uuid[]) and not (id = any(${keepSendIds}::uuid[]))`,
		status: "cancelled",
		failureReason: reason,
		allowedFrom: ["queued", "dispatched"],
	});
}

export async function saveEmailChecks(
	tx: Transaction<DB>,
	{ checks }: z.infer<typeof emailChecksSchema>,
) {
	const { rows } = await sql<{ email: string; status: EmailCheckStatus }>`
		insert into candidate_email_check (email, status, provider, checked_at, mx_host, reason)
		select distinct on (email) email, status, provider, checked_at, mx_host, reason
		from jsonb_to_recordset(${JSON.stringify(checks)}::jsonb)
			as c(email text, status text, provider text, checked_at timestamptz, mx_host text, reason text)
		order by email, checked_at desc, status, provider, mx_host, reason
		on conflict (email) do update set status = excluded.status, provider = excluded.provider,
			checked_at = excluded.checked_at, mx_host = excluded.mx_host, reason = excluded.reason
		where candidate_email_check.checked_at <= excluded.checked_at
		returning email, status
	`.execute(tx);
	const invalid = rows
		.filter(({ status }) => status === "invalid" || status === "role_address")
		.map(({ email }) => email);
	if (invalid.length) {
		const stopped = await transitionEnrollments(
			tx,
			{
				status: "stopped_manual",
				stop_reason: "email_invalid",
				match: sql`e.recipient_email = any(${invalid}::text[])`,
			},
			["active"],
		);
		await cancelQueuedSends(tx, stopped, "email_invalid");
	}
	return { updated: rows.length };
}

type Incoming = {
	sender: string;
	subject: string;
	authored: string;
	happened_at: string;
};

const finalRecipient = /^[ \t]*(?:final-recipient|recipient address):/im;
const originalRecipient = /^[ \t]*original-recipient:/im;

function noticeRecipients(body: string, sender: string) {
	const address =
		/\byour message to\s+<?([^\s<>;,@]+@[^\s<>;,@]+)>?\s+couldn['’]t be delivered/i.exec(
			body,
		)?.[1] ??
		/\byour message wasn['’]t delivered to\s+<?([^\s<>;,@]+@[\w.-]+[\w-])>?(?=[.,]?(?:\s|$))/i.exec(
			body,
		)?.[1];
	if (address) {
		const email = address.toLowerCase();
		return email === sender ? [] : [email];
	}
	const block = body.split(
		/^[ \t]*delivery has failed to these recipients or groups:/im,
		2,
	)[1];
	if (!block) return [];
	const recipients = new Set<string>();
	for (const line of block.trimStart().split(/\r?\n/)) {
		const email = /^<?([^\s<>;,@]+@[^\s<>;,@]+)>?$/
			.exec(line.trim())?.[1]
			?.toLowerCase();
		if (!email) break;
		if (email !== sender) recipients.add(email);
		if (recipients.size === 50) break;
	}
	return [...recipients];
}

function failedRecipients(body: string, sender: string) {
	const recipients = new Set<string>();
	for (const block of body.split(/\r?\n[ \t]*\r?\n/)) {
		const label = finalRecipient.test(block)
			? finalRecipient
			: originalRecipient;
		for (const report of block.split(label).slice(1)) {
			const action = /^[ \t]*Action:[ \t]*(\w+)/im.exec(report)?.[1];
			if (action && action.toLowerCase() !== "failed") continue;
			if (/^[ \t]*Status:[ \t]*[24]\./im.test(report)) continue;
			const email =
				/^[ \t]*(?:rfc822;[ \t]*)?<?([^\s<>;,@]+@[^\s<>;,@]+)>?[ \t]*(?:[\r\n]|$)/i
					.exec(report)?.[1]
					?.toLowerCase();
			if (email && email !== sender) recipients.add(email);
			if (recipients.size === 50) return [...recipients];
		}
	}
	return [...recipients];
}

const automaticReply =
	/\b(?:auto(?:matic|mated)?[- ]?(?:reply|response|message)|out[- ]of[- ](?:the[- ])?office|away from (?:the )?office|on vacation|vacation (?:reply|response|notice))\b/i;
const automaticHeader =
	/^(?:auto-submitted:\s*auto-(?:replied|generated)|x-auto(?:reply|respond):)/im;
const lineStartOptOuts = [
	"unsubscribe\\b",
	"stop(?:[.!?]|$|\\s+(?:sending|emailing|contacting|all)\\b)",
	"remove me\\b",
	"not interested\\b",
	"opt(?: me)?[- ]?out\\b",
	// Alone on its line, so "close the loop on pricing" stays a reply.
	"close the loop(?:,? (?:please|thanks|thank you))?[ \\t.!]*$",
];
const anywhereOptOuts = [
	"please (?:unsubscribe|remove) me",
	"stop (?:e-?mailing|contacting|sending|messaging) (?:me|us)",
	"(?:am|are|i['’]m|we['’]re) not interested",
	// Our own footer offers "If you prefer no further emails".
	"(?<!if you prefer )no (?:further|more) e-?mails?",
	"(?:take|remove) me (?:off|from) (?:of )?(?:your|this|the) (?:\\w+ )?list",
	"(?:do not|don['’]?t) (?:contact|e-?mail|message) (?:me|us)",
	"opt me out",
];
const optOutCommand = new RegExp(
	`(?:^|[\\r\\n])\\s*(?:please\\s+)?(?:${lineStartOptOuts.join("|")})|\\b(?:${anywhereOptOuts.join("|")})\\b`,
	"im",
);

export function outreachResponse({ sender, subject, authored }: Incoming) {
	const from = sender.toLowerCase();
	const body = beforeEmailHistory(authored).trim();
	const title = subject.trim().replace(/^(?:re:\s*)+/i, "");
	const daemon =
		/^(?:(?:mailer-daemon|postmaster)(?:[+._-][^@]*)?|microsoftexchange[0-9a-f]+)@/i.test(
			from,
		);
	const isBounce =
		daemon ||
		/^(?:undeliverable|mail delivery (?:failed|subsystem)|delivery status notification|returned mail)\b/i.test(
			title,
		) ||
		/^\s*(?:smtp\s+)?550\s+5\.1\.1\b/im.test(body);
	if (isBounce) {
		const recipients =
			daemon && !finalRecipient.test(body) && !originalRecipient.test(body)
				? noticeRecipients(body, from)
				: failedRecipients(body, from);
		if (recipients.length)
			return { kind: "stopped_bounce", recipients } as const;
	}
	const recipients = [from];
	if (optOutCommand.test(body) || optOutCommand.test(title))
		return { kind: "stopped_dnc", recipients } as const;
	if (
		!body ||
		isBounce ||
		/^vacation\b/i.test(title) ||
		/\booo\b/i.test(title) ||
		automaticReply.test(title) ||
		automaticReply.test(body) ||
		automaticHeader.test(body)
	)
		return { kind: "paused", recipients } as const;
	return { kind: "stopped_reply", recipients } as const;
}

async function recordBounces(
	tx: Transaction<DB>,
	owner: string,
	bounces: readonly { send_id: string; recipient_email: string }[],
	happened_at: string,
) {
	if (!bounces.length) return;
	await setOutreachSendStatus(tx, {
		match: sql`id = any(${bounces.map(({ send_id }) => send_id)}::uuid[])`,
		status: "bounced",
		failureReason: "delivery_failed",
		allowedFrom: ["sent", "queued"],
	});
	const emails = [
		...new Set(bounces.map(({ recipient_email }) => recipient_email)),
	];
	await sql`
		insert into candidate_email_check (email, status, provider, checked_at, reason)
		select email, 'invalid', 'outlook', ${happened_at}::timestamptz, 'delivery_failed'
		from unnest(${emails}::text[]) as e(email)
		on conflict (email) do update set status = excluded.status, provider = excluded.provider,
			checked_at = greatest(candidate_email_check.checked_at, excluded.checked_at), mx_host = null, reason = excluded.reason
	`.execute(tx);
	await sql`
		insert into lead_outreach_control (owner_user_id, paused, pause_reason)
		select ${owner}::uuid, true, 'bounce_circuit_breaker'
		from lead_outreach_send where owner_user_id = ${owner} and status = 'bounced'
			and changed_at >= now() - interval '24 hours'
		having count(*) >= ${OUTREACH_BOUNCE_CIRCUIT_BREAKER}
		on conflict (owner_user_id) do update set paused = true, pause_reason = excluded.pause_reason, updated_at = now()
	`.execute(tx);
}

function matchingResponses(
	tx: Transaction<DB>,
	owner: string,
	recipients: readonly string[],
	happenedAt: string,
	receiptSendId?: string,
) {
	return sql<{
		enrollment_id: string;
		candidate_id: string | null;
		party_id: string | null;
		recipient_email: string;
		send_id: string;
		sequence_name: string;
	}>`
		select distinct on (s.recipient_email) e.id as enrollment_id, e.candidate_id,
			coalesce(e.party_id, c.promoted_party_id) as party_id,
			s.recipient_email, s.id as send_id, q.name as sequence_name
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		join lead_sequence q on q.id = e.sequence_id
		left join candidate c on c.id = e.candidate_id
		where s.owner_user_id = ${owner} and s.recipient_email = any(${recipients}::text[])
			and e.status in ('active', 'completed', 'paused') and (
				${
					receiptSendId
						? sql`s.id = ${receiptSendId} and s.status = 'sent'`
						: sql`
				(s.status = 'sent' and s.sent_at <= ${happenedAt}::timestamptz)
				or (s.status = 'queued' and e.status in ('active', 'paused') and s.scheduled_for between
					${happenedAt}::timestamptz - interval '24 hours' and ${happenedAt}::timestamptz + interval '5 minutes')
				`
				}
			)
		order by s.recipient_email, coalesce(s.sent_at, s.scheduled_for) desc, s.id limit 50
	`.execute(tx);
}

async function asOutreachJob<Result>(
	tx: Transaction<DB>,
	run: () => Promise<Result>,
) {
	const {
		rows: [stamp],
	} = await sql<{ previous: string | null }>`
		select current_setting('engine.job', true) as previous
	`.execute(tx);
	await sql`select set_config('engine.job', 'lead_outreach', true)`.execute(tx);
	const result = await run();
	await sql`select set_config('engine.job', ${stamp?.previous ?? ""}, true)`.execute(
		tx,
	);
	return result;
}

export async function engageOutreachReply(
	tx: Transaction<DB>,
	partyId: string,
	activityId: string,
) {
	await asOutreachJob(tx, () =>
		sql`
			insert into lead_stage_move (party_id, from_stage, to_stage, activity_id, evidence_ref, strength, reason)
			select r.party_id, r.stage, 'engaged', ${activityId}, ${`activity:${activityId}`}, 'strong', 'Replied to outreach.'
			from party_role r
			where r.party_id = ${partyId} and r.role = 'lead'
				and r.stage in ('new', 'qualified', 'outreach_active')
				and (r.owner_user_id is null or r.owner_user_id = ${ACTING_USER})
				and r.lead_client_id is null
				and not exists (select from active_do_not_contact where party_id = r.party_id)
				and not exists (select from party_role where party_id = r.party_id and role = 'client')
				and not exists (select from deal_party where party_id = r.party_id and role in ('client', 'client_contact'))
			for no key update of r
			on conflict (party_id, from_stage, to_stage, activity_id) do nothing
		`.execute(tx),
	);
}

// A prospect someone else now answers to stays for review.
async function replyingLead(
	tx: Transaction<DB>,
	owner: string,
	candidateId: string,
	sequenceName: string,
) {
	const candidate = await candidateById(tx, candidateId, true);
	if (candidate?.promoted_party_id) return candidate.promoted_party_id;
	if (candidate?.status !== "unreviewed") return null;
	const claimed = await claimCandidate(tx, {
		id: candidate.id,
		owner,
		stage: "engaged",
		sequenceName,
	});
	return "party_id" in claimed ? claimed.party_id : null;
}

async function applyOutreachResponse(
	tx: Transaction<DB>,
	owner: string,
	rows: Awaited<ReturnType<typeof matchingResponses>>["rows"],
	status: StopStatus,
	happenedAt: string,
) {
	const [match] = rows;
	if (!match) return null;
	return asOutreachJob(tx, async () => {
		const stopped = await stopEnrollments(
			tx,
			rows.map(({ enrollment_id }) => enrollment_id),
			status,
			status === "paused" ? "unconfirmed_reply" : status,
			rows.map(({ send_id }) => send_id),
			happenedAt,
		);
		let partyId = match.party_id;
		if (status === "stopped_bounce") {
			await recordBounces(tx, owner, rows, happenedAt);
		} else if (status === "stopped_reply") {
			if (!stopped.includes(match.enrollment_id)) return null;
			if (!partyId && match.candidate_id)
				partyId = await replyingLead(
					tx,
					owner,
					match.candidate_id,
					match.sequence_name,
				);
			if (partyId)
				await sql`update lead_sequence_enrollment set party_id = ${partyId}
					where id = ${match.enrollment_id} and party_id is null`.execute(tx);
		}
		return { status, party_id: partyId };
	});
}

async function scanRecentResponses(
	tx: Transaction<DB>,
	owner: string,
	sendId: string,
	recipient: string,
	sentAt: string,
) {
	const { rows } = await sql<Incoming & { activity_id: string }>`
		select e.activity_id, e.sender, e.subject, coalesce(e.authored, e.body) as authored, a.happened_at
		from email_mailbox m join email e on e.activity_id = m.activity_id
		join activity a on a.id = e.activity_id
		where m.user_id = ${owner} and a.happened_at >= ${sentAt}::timestamptz - interval '5 minutes'
			and (e.sender = ${recipient} or strpos(lower(coalesce(e.authored, e.body)), ${recipient}) > 0)
		order by a.happened_at desc, a.id desc limit 20
	`.execute(tx);
	const recipientMail = rows
		.map((mail) => ({ mail, ...outreachResponse(mail) }))
		.filter(({ recipients }) => recipients.includes(recipient));
	const response =
		recipientMail.find(({ kind }) => kind === "stopped_dnc") ??
		recipientMail.find(({ kind }) => kind !== "paused") ??
		recipientMail[0];
	if (!response) return null;
	const { mail } = response;
	const { rows: matches } = await matchingResponses(
		tx,
		owner,
		[recipient],
		mail.happened_at,
		sendId,
	);
	const stopped = await applyOutreachResponse(
		tx,
		owner,
		matches,
		response.kind,
		mail.happened_at,
	);
	if (stopped?.status === "stopped_reply" && stopped.party_id) {
		await linkActivity(tx, mail.activity_id, [{ party_id: stopped.party_id }]);
		await engageOutreachReply(tx, stopped.party_id, mail.activity_id);
	}
	return stopped;
}

export async function stopOutreachOnReplyOrBounce(
	tx: Transaction<DB>,
	mail: Incoming,
) {
	const response = outreachResponse(mail);
	const {
		rows: [mailbox],
	} = await sql<{ id: string }>`
		select id from app_user where id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner
		limit 1
	`.execute(tx);
	if (!mailbox) return null;
	const matching = () =>
		matchingResponses(tx, mailbox.id, response.recipients, mail.happened_at);
	if (!(await matching()).rows.length) return null;
	await ownerLock(tx, mailbox.id);
	const { rows } = await matching();
	return applyOutreachResponse(
		tx,
		mailbox.id,
		rows,
		response.kind,
		mail.happened_at,
	);
}

export async function stopLeadOutreach(
	tx: Transaction<DB>,
	prospect: string,
	client: string,
) {
	const parties = [prospect, client];
	const stopped = await transitionEnrollments(
		tx,
		{
			status: "stopped_manual",
			stop_reason: "converted_to_deal",
			match: sql`e.party_id = any(${parties}::uuid[])
			or e.candidate_id in (select id from candidate where promoted_party_id = any(${parties}::uuid[]))
			or e.recipient_email in (select address from party_email where party_id = any(${parties}::uuid[]))`,
		},
		["active", "draft_batch", "paused"],
	);
	if (stopped.length)
		await setOutreachSendStatus(tx, {
			match: sql`enrollment_id = any(${stopped}::uuid[])`,
			status: "cancelled",
			failureReason: "converted_to_deal",
			allowedFrom: ["queued", "dispatched"],
		});
}
