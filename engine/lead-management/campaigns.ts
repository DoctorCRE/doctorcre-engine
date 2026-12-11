import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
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
import type { DB } from "../next-database.d.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import { candidateFields, classifyCandidate } from "./classify.ts";
import {
	type CandidateRow,
	candidateById,
	promoteCandidate,
	sourceEmail,
} from "./hub.ts";
import { LeadManagementError } from "./ingest.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CENTRAL = "America/Chicago";
const WINDOWS = [
	[465, 675],
	[810, 975],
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

type Sequence = LeadCampaigns["sequences"][number];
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

const storedText = z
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
				allow_mx_only: true,
				pause_reason: null,
				updated_at: new Date().toISOString(),
			};
}

function ownerLock(tx: Transaction<DB>, owner: string) {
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
	z.strictObject({ ...selection, party_ids: z.array(z.uuid()).min(1).max(50) }),
	z.strictObject({
		...selection,
		play: leadPlayCategorySchema,
		verticals: z.array(leadVerticalSchema).max(10),
		counties: z.array(z.string().trim().min(1)).max(50),
	}),
]);
export const approveSchema = z.strictObject({
	batch_id: z.uuid(),
	allow_mx_only: z.boolean().optional(),
});

type Prospect = Pick<
	CandidateRow,
	| "id"
	| "name"
	| "source_row"
	| "estimated_lease_on"
	| "status"
	| "promoted_party_id"
> & {
	recipient_email: string | null;
	candidate_id: string | null;
};
type Recipient = Prospect & { recipient_email: string };

function prospectEmail(row: Prospect) {
	const raw = row.recipient_email?.trim().toLowerCase();
	if (raw?.includes("@")) return raw;
	return classifyCandidate(row, new Date()).email;
}

type RecipientCheck = {
	email: string;
	status: string;
	dnc: boolean;
	active: boolean;
};

async function eligibility(
	tx: Transaction<DB>,
	recipients: string[],
	batch?: string,
) {
	const { rows } = await sql<RecipientCheck>`
		select e.email, coalesce(ch.status, 'unverified') as status,
			exists (select from party_email a join active_do_not_contact d on d.party_id = a.party_id where a.address = e.email)
				or exists (select from lead_sequence_enrollment optout where optout.recipient_email = e.email and optout.status = 'stopped_dnc')
				or exists (select from candidate c where ${sourceEmail} = e.email and c.status = 'suppressed' and c.reason = 'do_not_contact') as dnc,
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

async function partnerName(tx: Transaction<DB>, owner: string) {
	const result = await sql<{
		name: string;
	}>`select name from party where id = ${owner}`.execute(tx);
	return result.rows[0]?.name ?? "";
}

function personalize(sequence: Sequence, person: Recipient, partner: string) {
	const facts = classifyCandidate(person, new Date());
	const names = person.name
		.trim()
		.replace(/^Dr\.?\s+/i, "")
		.split(/\s+/);
	const field = candidateFields(person.source_row);
	const tokens = new Map([
		["first_name", field("first_name") ?? names[0] ?? "there"],
		["last_name", field("last_name") ?? names.slice(1).join(" ")],
		["practice_name", facts.practice_name ?? "your practice"],
		["city", facts.city ?? "your area"],
		[
			"corridor_signal",
			field("corridor_signal") ?? "recent development in your area",
		],
		["partner_name", partner],
	]);
	const fill = (template: string) =>
		template.replace(
			/\{\{([a-z_]+)\}\}/g,
			(token, key: string) => tokens.get(key) ?? token,
		);
	return sequence.steps.map(
		({ step_order, delay_days, subject_template, body_template }) => ({
			step_order,
			delay_days,
			recipient_email: person.recipient_email,
			subject: fill(subject_template)
				.replace(/[\r\n]+/g, " ")
				.trim(),
			body: fill(body_template).trim(),
		}),
	);
}

function matchesAudience(
	candidate: Prospect,
	selection: Extract<z.infer<typeof enrollmentSchema>, { play: string }>,
) {
	const facts = classifyCandidate(candidate, new Date());
	const wantedCounties = selection.counties.map((county) =>
		county.toLowerCase().replace(/ county$/, ""),
	);
	return (
		facts.play_category === selection.play &&
		(!selection.verticals.length ||
			selection.verticals.includes(facts.vertical)) &&
		(!wantedCounties.length ||
			(facts.county !== null &&
				wantedCounties.includes(facts.county.toLowerCase())))
	);
}

async function loadProspects(
	tx: Transaction<DB>,
	input: z.infer<typeof enrollmentSchema>,
) {
	const { rows } =
		"party_ids" in input
			? await sql<Prospect>`
		select p.id, null::uuid as candidate_id, p.name, jsonb_build_object('city', p.city, 'segment', r.segment) as source_row,
			r.estimated_lease_on::text, 'promoted' as status, p.id as promoted_party_id,
			(select address::text from party_email e where e.party_id = p.id order by is_primary desc, address limit 1) as recipient_email
		from party p join party_role r on p.id = r.party_id and r.role = 'lead'
		where p.id = any(${input.party_ids}::uuid[]) order by p.id
	`.execute(tx)
			: await sql<Prospect>`
		select c.id, c.id as candidate_id, c.name, c.source_row, c.estimated_lease_on::text, c.status, c.promoted_party_id,
			coalesce((select address::text from party_email where party_id = c.promoted_party_id and is_primary),
				${sourceEmail}) as recipient_email
		from candidate c
		where ${"candidate_ids" in input ? sql`c.id = any(${input.candidate_ids}::uuid[])` : sql`c.status = 'unreviewed'`}
		order by c.id
	`.execute(tx);
	const filtered =
		"play" in input ? rows.filter((row) => matchesAudience(row, input)) : rows;
	return filtered.map((row) => ({
		...row,
		recipient_email: prospectEmail(row),
	}));
}

function exclusionReason(
	row: Prospect,
	seen: Set<string>,
	checks: Map<string, RecipientCheck>,
	allowMx: boolean,
) {
	if (row.status !== "unreviewed" && row.status !== "promoted")
		return "candidate_already_reviewed";
	if (!row.recipient_email) return "email_missing";
	if (!z.email().safeParse(row.recipient_email).success) return "invalid";
	if (seen.has(row.recipient_email)) return "duplicate_email";
	return ineligible(checks.get(row.recipient_email), allowMx);
}

function partitionProspects(
	prospects: Prospect[],
	checks: Map<string, RecipientCheck>,
	allowMx: boolean,
) {
	const seen = new Set<string>();
	const eligible: Recipient[] = [];
	const excluded: { candidate_id: string; reason: string }[] = [];
	for (const row of prospects) {
		const reason = exclusionReason(row, seen, checks, allowMx);
		if (reason || !row.recipient_email) {
			excluded.push({
				candidate_id: row.id,
				reason: reason ?? "email_missing",
			});
			continue;
		}
		eligible.push({ ...row, recipient_email: row.recipient_email });
		seen.add(row.recipient_email);
		if (eligible.length === 50) break;
	}
	return { eligible, excluded };
}

export async function enrollCampaign(
	tx: Transaction<DB>,
	owner: string,
	input: z.infer<typeof enrollmentSchema>,
) {
	const [available, control, partner] = await Promise.all([
		sequences(tx, input.sequence_id),
		outreachControl(tx, owner),
		partnerName(tx, owner),
	]);
	const sequence = available[0];
	if (!sequence?.active || !sequence.steps.length)
		throw new LeadManagementError(404, "sequence_not_found");
	const prospects = await loadProspects(tx, input);
	const emails = [
		...new Set(
			prospects.flatMap(({ recipient_email }) =>
				recipient_email ? [recipient_email] : [],
			),
		),
	];
	const checks = await eligibility(tx, emails);
	const { eligible, excluded } = partitionProspects(
		prospects,
		checks,
		input.allow_mx_only ?? control.allow_mx_only,
	);
	const batch_id = crypto.randomUUID();
	await sql`
		insert into lead_sequence_enrollment (sequence_id, candidate_id, party_id, owner_user_id, recipient_email, batch_id)
		select ${sequence.id}, i.candidate_id, i.promoted_party_id, ${owner}, i.recipient_email, ${batch_id}
		from jsonb_to_recordset(${JSON.stringify(
			eligible.map(({ candidate_id, promoted_party_id, recipient_email }) => ({
				candidate_id,
				promoted_party_id,
				recipient_email,
			})),
		)}::jsonb) as i(candidate_id uuid, promoted_party_id uuid, recipient_email text)
	`.execute(tx);
	return {
		batch_id,
		excluded,
		previews: eligible.flatMap((row) => personalize(sequence, row, partner)),
	};
}

type EnrollmentTransition = {
	enrollment_id: string;
	status:
		| "active"
		| "completed"
		| "stopped_reply"
		| "stopped_bounce"
		| "stopped_dnc"
		| "stopped_manual";
	stop_reason?: string | null;
	approved_by_user_id?: string | null;
};

async function transitionEnrollments(
	tx: Transaction<DB>,
	transitions: EnrollmentTransition[],
	allowedFrom: readonly string[],
) {
	if (!transitions.length) return [] as string[];
	const { rows } = await sql<{ id: string }>`
		update lead_sequence_enrollment e
		set status = i.status,
			stop_reason = coalesce(i.stop_reason, e.stop_reason),
			stopped_at = case when i.status like 'stopped_%' then now() else e.stopped_at end,
			approved_by_user_id = coalesce(i.approved_by_user_id, e.approved_by_user_id),
			approved_at = case when i.status = 'active' then now() else e.approved_at end
		from jsonb_to_recordset(${JSON.stringify(transitions)}::jsonb)
			as i(enrollment_id uuid, status text, stop_reason text, approved_by_user_id uuid)
		where e.id = i.enrollment_id and e.status = any(${allowedFrom}::text[])
		returning e.id
	`.execute(tx);
	return rows.map(({ id }) => id);
}

async function setOutreachSendStatus(
	tx: Transaction<DB>,
	{
		sendIds,
		status,
		sentAt = null,
		sentItemId = null,
		failureReason = null,
		allowedFrom,
	}: {
		sendIds: readonly string[];
		status: "sent" | "failed" | "cancelled" | "bounced";
		sentAt?: string | null;
		sentItemId?: string | null;
		failureReason?: string | null;
		allowedFrom: readonly string[];
	},
) {
	if (!sendIds.length) return [] as string[];
	const { rows } = await sql<{ id: string }>`
		update lead_outreach_send
		set status = ${status},
			sent_at = coalesce(${sentAt}::timestamptz, sent_at),
			sent_item_id = coalesce(${sentItemId}, sent_item_id),
			failure_reason = coalesce(${failureReason}, failure_reason)
		where id = any(${sendIds}::uuid[]) and status = any(${allowedFrom}::text[])
		returning id
	`.execute(tx);
	return rows.map(({ id }) => id);
}

export async function approveCampaign(
	tx: Transaction<DB>,
	owner: string,
	input: z.infer<typeof approveSchema>,
) {
	await ownerLock(tx, owner);
	const { rows } = await sql<
		Recipient & {
			enrollment_id: string;
			sequence_id: string;
			enrollment_status: string;
		}
	>`
		select e.id as enrollment_id, e.sequence_id, e.status as enrollment_status, e.recipient_email,
			coalesce(c.id, p.id) as id, c.id as candidate_id, coalesce(c.name, p.name) as name,
			coalesce(c.status, 'promoted') as status,
			coalesce(c.source_row, jsonb_build_object('city', p.city, 'segment', r.segment)) as source_row,
			coalesce(c.estimated_lease_on, r.estimated_lease_on)::text as estimated_lease_on,
			coalesce(c.promoted_party_id, e.party_id) as promoted_party_id
		from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
		left join party p on p.id = e.party_id
		left join party_role r on r.party_id = p.id and r.role = 'lead'
		where e.batch_id = ${input.batch_id} and e.owner_user_id = ${owner} order by e.recipient_email
	`.execute(tx);
	if (!rows.length) throw new LeadManagementError(404, "batch_not_found");
	const draft = rows.filter((row) => row.enrollment_status === "draft_batch");
	if (!draft.length) return { batch_id: input.batch_id, replayed: true };
	// The active email uniqueness constraint spans partners. Lock shared recipients in the same order.
	await sql`
		select pg_advisory_xact_lock(hashtextextended('lead outreach email ' || email, 0))
		from (select email from unnest(${draft.map(({ recipient_email }) => recipient_email)}::text[]) e(email) order by email limit 50) recipients
		limit 50
	`.execute(tx);
	const [control, partner, available, checks, occupied] = await Promise.all([
		outreachControl(tx, owner),
		partnerName(tx, owner),
		sequences(tx, draft[0]?.sequence_id),
		eligibility(
			tx,
			draft.map(({ recipient_email }) => recipient_email),
			input.batch_id,
		),
		sql<{ at: string }>`
			select coalesce(sent_at, scheduled_for) as at from lead_outreach_send
			where owner_user_id = ${owner} and status in ('queued', 'dispatched', 'sent', 'bounced')
				and scheduled_for >= date_trunc('day', now(), 'America/Chicago') - interval '1 day'
				and coalesce(sent_at, scheduled_for) >= date_trunc('day', now(), 'America/Chicago')
			limit 5000
		`.execute(tx),
	]);
	if (!control.daily_cap)
		throw new LeadManagementError(409, "outreach_cap_zero");
	const sequence = available[0];
	if (!sequence?.active || !sequence.steps.length)
		throw new LeadManagementError(409, "sequence_unavailable");
	const allowed: typeof draft = [];
	const excluded: { enrollment_id: string; reason: string }[] = [];
	for (const row of draft) {
		const reason =
			row.status !== "unreviewed" && row.status !== "promoted"
				? "candidate_already_reviewed"
				: ineligible(
						checks.get(row.recipient_email),
						input.allow_mx_only ?? control.allow_mx_only,
					);
		if (reason) excluded.push({ enrollment_id: row.enrollment_id, reason });
		else allowed.push(row);
	}
	const sends = scheduleStaggeredSends({
		sends: allowed.flatMap((row) =>
			personalize(sequence, row, partner).map((touch) => ({
				...touch,
				enrollment_id: row.enrollment_id,
			})),
		),
		dailyCap: control.daily_cap,
		startAt: new Date(),
		occupied: occupied.rows.map(({ at }) => radarTimestamp(at)),
	}).map((send) => ({
		...send,
		body_sha256: createHash("sha256").update(send.body).digest("hex"),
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
	`.execute(tx);
	return {
		batch_id: input.batch_id,
		approved: activated.length,
		sends_queued: queued.length,
		excluded,
	};
}

const today = sql`date_trunc('day', now(), 'America/Chicago')`;
const tomorrow = sql`(((now() at time zone 'America/Chicago')::date + 1)::timestamp at time zone 'America/Chicago')`;

export async function outreachQueue(tx: Transaction<DB>, owner: string) {
	const [queue, sends, stops] = await Promise.all([
		sql<LeadCampaigns["queue"][number]>`
			select id, enrollment_id, step_order, owner_user_id, recipient_email, subject, scheduled_for, status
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
	const control = await outreachControl(tx, owner);
	const empty = {
		schema_version: LEAD_OUTREACH_DUE_VERSION,
		sends: [],
	} satisfies LeadOutreachDue;
	if (control.paused || !control.daily_cap) return empty;
	const { rows } = await sql<LeadOutreachDue["sends"][number]>`
		with capacity as (
			select greatest(0, ${control.daily_cap} - count(*)) as available
			from lead_outreach_send where owner_user_id = ${owner} and sent_at >= ${today} and sent_at < ${tomorrow}
		)
		select s.id, s.enrollment_id, s.step_order, s.owner_user_id, s.recipient_email,
			s.subject, s.body, s.scheduled_for, s.body_sha256
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		join candidate_email_check ch on ch.email = s.recipient_email
		where s.owner_user_id = ${owner} and s.scheduled_for <= now() and s.status in ('queued', 'dispatched')
			and e.status = 'active' and ch.status in ('verified', 'mx_ok')
			and not exists (select from candidate c where c.id = e.candidate_id and c.status in ('declined', 'suppressed'))
			and not exists (
				select from lead_outreach_send p where p.enrollment_id = s.enrollment_id
				and p.step_order < s.step_order and p.status in ('queued', 'dispatched')
			)
			and not exists (select from lead_sequence_enrollment optout where optout.recipient_email = s.recipient_email
				and optout.status = 'stopped_dnc')
			and not exists (select from party_email p join active_do_not_contact d on d.party_id = p.party_id
				where p.address = s.recipient_email)
			and not exists (select from candidate c where ${sourceEmail} = s.recipient_email
				and c.status = 'suppressed' and c.reason = 'do_not_contact')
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

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const receiptSchema = z.discriminatedUnion("status", [
	z.strictObject({
		status: z.literal("sent"),
		sent_item_id: storedText,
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

export async function recordOutreachReceipt(
	tx: Transaction<DB>,
	owner: string,
	id: string,
	receipt: z.infer<typeof receiptSchema>,
) {
	await ownerLock(tx, owner);
	const existing = (
		await sql<{
			status: string;
			sent_item_id: string | null;
			body_sha256: string;
			enrollment_id: string;
			party_id: string | null;
			subject: string;
		}>`
		select s.status, s.sent_item_id, s.body_sha256, s.enrollment_id, s.subject,
			coalesce(e.party_id, c.promoted_party_id) as party_id
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		left join candidate c on c.id = e.candidate_id
		where s.id = ${id} and s.owner_user_id = ${owner}
	`.execute(tx)
	).rows[0];
	if (!existing) throw new LeadManagementError(404, "not_found");
	if (receipt.body_sha256 && receipt.body_sha256 !== existing.body_sha256)
		throw new LeadManagementError(409, "send_body_changed");
	if (
		existing.status === receipt.status &&
		(receipt.status !== "sent" ||
			existing.sent_item_id === receipt.sent_item_id)
	)
		return { id, status: existing.status, replayed: true };
	if (existing.status !== "queued" && existing.status !== "dispatched")
		throw new LeadManagementError(409, "send_already_decided");

	const sent = receipt.status === "sent";
	const reason = sent
		? null
		: (receipt.reason ?? receipt.failure_reason ?? null);
	const updated = await setOutreachSendStatus(tx, {
		sendIds: [id],
		status: receipt.status,
		sentAt: sent ? receipt.sent_at : null,
		sentItemId: sent ? receipt.sent_item_id : null,
		failureReason: reason,
		allowedFrom: ["queued", "dispatched"],
	});
	if (!updated.length)
		throw new LeadManagementError(409, "send_already_decided");
	if (sent && existing.party_id) {
		await sql`
			with saved as (
				insert into activity (kind, happened_at, from_party_id, summary)
				select 'note', ${receipt.sent_at}, ${owner}, ${`Outreach email sent: ${existing.subject}`}
				from lead_outreach_send s where s.id = ${id} and s.status = 'sent'
				returning id
			)
			insert into activity_about (activity_id, party_id)
			select id, ${existing.party_id} from saved
			on conflict do nothing
		`.execute(tx);
	}
	if (reason === "do_not_contact") {
		await stopEnrollments(tx, [existing.enrollment_id], "stopped_dnc", reason);
	} else {
		const remaining = await sql<{ id: string }>`
			select id from lead_outreach_send
			where enrollment_id = ${existing.enrollment_id} and status in ('queued', 'dispatched')
			limit 1
		`.execute(tx);
		if (!remaining.rows.length) {
			await transitionEnrollments(
				tx,
				[{ enrollment_id: existing.enrollment_id, status: "completed" }],
				["active"],
			);
		}
	}
	return { id, status: receipt.status, replayed: false };
}

type StopStatus = "stopped_reply" | "stopped_bounce" | "stopped_dnc";

async function stopEnrollments(
	tx: Transaction<DB>,
	enrollmentIds: readonly string[],
	status: StopStatus,
	reason: string,
) {
	if (!enrollmentIds.length) return;
	await transitionEnrollments(
		tx,
		enrollmentIds.map((enrollment_id) => ({
			enrollment_id,
			status,
			stop_reason: reason,
		})),
		["active", "completed"],
	);
	const { rows: queued } = await sql<{ id: string }>`
		select id from lead_outreach_send
		where enrollment_id = any(${enrollmentIds}::uuid[]) and status in ('queued', 'dispatched')
		limit 500
	`.execute(tx);
	await setOutreachSendStatus(tx, {
		sendIds: queued.map(({ id }) => id),
		status: "cancelled",
		failureReason: reason,
		allowedFrom: ["queued", "dispatched"],
	});
}

type Incoming = {
	sender: string;
	subject: string;
	authored: string;
	happened_at: string;
};

export function outreachResponse({ sender, subject, authored }: Incoming) {
	const isBounce =
		/^(?:mailer-daemon|postmaster)(?:[+._-][^@]*)?@/i.test(sender) ||
		/^(?:undeliverable|mail delivery (?:failed|subsystem)|delivery status notification|returned mail)\b/i.test(
			subject,
		) ||
		/^\s*(?:smtp\s+)?550\s+5\.1\.1\b/im.test(authored);
	if (isBounce) {
		const labeled = [
			...authored.matchAll(
				/(?:final-recipient:\s*(?:rfc822;\s*)?|original-recipient:\s*(?:rfc822;\s*)?|recipient address:\s*)<?([^\s<>;,]+@[^\s<>;,]+)/gi,
			),
		];
		const addresses = labeled.length
			? labeled.map((match) => match[1] ?? "")
			: [
					...authored.matchAll(
						/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,
					),
				].map((match) => match[0]);
		const recipients = [
			...new Set(addresses.map((email) => email.toLowerCase())),
		].slice(0, 50);
		return { kind: "stopped_bounce", recipients } as const;
	}
	if (
		/^(?:automatic reply|auto(?:matic)?[- ]reply|out of (?:the )?office)\b/i.test(
			subject,
		)
	)
		return null;
	const command =
		/(?:^|[\r\n])\s*(?:unsubscribe\b|stop(?:[.!?]|$|\s+(?:sending|emailing|contacting|all)\b)|remove me\b|not interested\b)|\b(?:please (?:unsubscribe|remove) me|stop (?:emailing|contacting) me|(?:am|i'm) not interested)\b/i;
	const optOut =
		command.test(authored) ||
		command.test(subject.replace(/^(?:re:\s*)+/i, ""));
	return {
		kind: optOut ? "stopped_dnc" : "stopped_reply",
		recipients: [sender.toLowerCase()],
	} as const;
}

async function recordBounces(
	tx: Transaction<DB>,
	owner: string,
	bounces: readonly { send_id: string; recipient_email: string }[],
	happened_at: string,
) {
	if (!bounces.length) return;
	await setOutreachSendStatus(tx, {
		sendIds: bounces.map(({ send_id }) => send_id),
		status: "bounced",
		failureReason: "delivery_failed",
		allowedFrom: ["sent"],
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

export async function stopOutreachOnReplyOrBounce(
	tx: Transaction<DB>,
	mail: Incoming,
) {
	const response = outreachResponse(mail);
	if (!response?.recipients.length) return null;
	const mailbox = (
		await sql<{ id: string }>`
		select id from app_user where id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner
	`.execute(tx)
	).rows[0];
	if (!mailbox) return null;

	const matching = () =>
		sql<{
			enrollment_id: string;
			candidate_id: string | null;
			party_id: string | null;
			recipient_email: string;
			send_id: string;
		}>`
		select distinct on (s.recipient_email) e.id as enrollment_id, e.candidate_id,
			coalesce(e.party_id, c.promoted_party_id) as party_id,
			s.recipient_email, s.id as send_id
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		left join candidate c on c.id = e.candidate_id
		where s.owner_user_id = ${mailbox.id} and s.recipient_email = any(${response.recipients}::text[])
			and s.status = 'sent' and s.sent_at <= ${mail.happened_at}::timestamptz
			and e.status in ('active', 'completed')
		order by s.recipient_email, s.sent_at desc, s.id
	`.execute(tx);
	if (!(await matching()).rows.length) return null;
	await ownerLock(tx, mailbox.id);
	const { rows } = await matching();
	if (!rows.length) return null;
	const stamp =
		(
			await sql<{ previous: string }>`
		select current_setting('engine.job', true) as previous
	`.execute(tx)
		).rows[0]?.previous ?? "";
	await sql`select set_config('engine.job', 'lead_outreach', true)`.execute(tx);
	await stopEnrollments(
		tx,
		rows.map(({ enrollment_id }) => enrollment_id),
		response.kind,
		response.kind,
	);
	let partyId: string | null =
		rows.find((row) => row.party_id)?.party_id ?? null;
	if (response.kind === "stopped_bounce") {
		await recordBounces(tx, mailbox.id, rows, mail.happened_at);
	} else if (response.kind === "stopped_reply") {
		const reply = rows[0];
		if (reply?.candidate_id && !reply.party_id) {
			const candidate = await candidateById(tx, reply.candidate_id, true);
			if (
				candidate &&
				(candidate.status === "unreviewed" || candidate.status === "promoted")
			) {
				const promoted = await promoteCandidate(tx, {
					id: candidate.id,
					owner: mailbox.id,
					stage: "engaged",
				});
				partyId = promoted.party_id;
				await sql`update lead_sequence_enrollment set party_id = ${partyId}
					where id = ${reply.enrollment_id}`.execute(tx);
			}
		}
	}
	await sql`select set_config('engine.job', ${stamp}, true)`.execute(tx);
	return { status: response.kind, party_id: partyId };
}
