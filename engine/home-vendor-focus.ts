import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type { HomeDocNotice } from "../shared/home.ts";
import {
	type Choice,
	type FocusDraft,
	type Intro,
	type Meeting,
	type VendorFocusRead,
	vendorFocusChoice,
	vendorFocusTarget,
} from "../shared/vendor-focus.ts";
import { Refusal, refuse } from "./answer.ts";
import { focusDay } from "./calendar/scheduling.ts";
import { failureKind } from "./failure.ts";
import { homeNotes } from "./home-doc-notes.ts";
import { lockHomeDocSource } from "./home-doc-source.ts";
import { homeVendorParty } from "./home-inbox-review.ts";
import { DEFAULT_CADENCE } from "./leads/quiet-follow-ups.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import {
	introPairKey,
	parseIntroCursor,
	readFocusIntroductions,
	resolveFocusIntroduction,
} from "./vendors/focus-introductions.ts";
import {
	parseMeetingCursor,
	readFocusMeetings,
	resolveFocusMeeting,
} from "./vendors/focus-meetings.ts";
import {
	affiliationOn,
	focusVendorVisits,
	readFocusAgendas,
} from "./vendors/meetings-calendar.ts";

type Tx = Transaction<DB>;
type Target = Meeting | Intro;
type FocusEnv = NextSaveEnv & {
	Variables: Partial<Pick<PartnerSessionEnv["Variables"], "partnerSession">>;
};
type FocusEntry = {
	entry: "auto" | "manual";
	meetings_after?: string | undefined;
	intros_after?: string | undefined;
};
type ActiveRead = Extract<VendorFocusRead, { active: true }>;
type Clearance = Target | { kind: "quiet"; party_id: string };
type DocProjection = {
	cleared: Clearance[];
	directions: ActiveRead["directions"];
	notices: { kind: Target["kind"]; notice: HomeDocNotice }[];
};
type StoredChoice = {
	kind: "meeting" | "intro" | "quiet";
	first_id: string;
	second_id: string | null;
	choice: "skip" | "invited" | "not_fit" | "introduced" | "followed_up";
};

const centralHour = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Chicago",
	weekday: "short",
	hour: "2-digit",
	hourCycle: "h23",
});
const focusPath = "/home/vendor-focus";

function automaticWindow(now: Date) {
	const parts = centralHour.formatToParts(now);
	const weekday = parts.find((part) => part.type === "weekday")?.value;
	const hour = Number(parts.find((part) => part.type === "hour")?.value);
	return weekday === "Tue" && hour >= 8 && hour < 12;
}

function reject(status: 403 | 404 | 409 | 503, error: Refusal["error"]): never {
	throw new SaveRefusal(new Refusal(status, error));
}

async function focusOwner(tx: Tx) {
	const {
		rows: [partner],
	} = await sql<{ id: string | null }>`
		select knowledge_partner() as id, set_config('jit', 'off', true)
	`.execute(tx);
	if (!partner?.id) reject(403, "AUTHORIZATION_REFUSED");
	return partner.id;
}

const choiceDay = (day: string) => sql`
	select choice from home_vendor_focus
	where user_id = knowledge_partner() and day = ${day}::date and kind = 'day'
`;

function foldedChoices(day: string) {
	return sql<StoredChoice>`
		with stored as (
			select kind, first_id, second_id, choice from home_vendor_focus
			where user_id = knowledge_partner() and day = ${day}::date and kind <> 'day'
			union all
			select kind, first_id, second_id, choice from home_vendor_focus
			where user_id = knowledge_partner() and kind = 'intro'
				and choice in ('not_fit', 'introduced') and day <> ${day}::date
		)
		select distinct kind, least(a, coalesce(b, a)) as first_id,
			case when b is not null then greatest(a, b) end as second_id, choice
		from (
			select f.kind, coalesce(a.survivor_id, f.first_id) as a,
				coalesce(b.survivor_id, f.second_id) as b, f.choice
			from stored f
			left join merged_party a on a.id = f.first_id
			left join merged_party b on b.id = f.second_id
		) choices where b is distinct from a
	`;
}

function exclusions(choices: StoredChoice[]) {
	const meetings: string[] = [];
	const quiet: string[] = [];
	const intros = new Set<string>();
	for (const { kind, first_id, second_id } of choices) {
		if (kind === "meeting") meetings.push(first_id);
		if (kind === "quiet") quiet.push(first_id);
		if (kind === "intro" && second_id)
			intros.add(introPairKey(first_id, second_id));
	}
	return { meetings, quiet, intros };
}

async function progress(tx: Tx, owner: string, day: string) {
	const date = sql`${day}::date`;
	const start = sql`(${date}::timestamp at time zone 'America/Chicago')`;
	const end = sql`((${date} + 1)::timestamp at time zone 'America/Chicago')`;
	const party = sql.ref("outcomes.party_id");
	return sql<ActiveRead["progress"]>`
		with today as (
			select f.kind, f.choice, coalesce(a.survivor_id, f.first_id) as a,
				coalesce(b.survivor_id, f.second_id) as b
			from home_vendor_focus f
			left join merged_party a on a.id = f.first_id
			left join merged_party b on b.id = f.second_id
			where f.user_id = ${owner}::uuid and f.day = ${date}
		), outcomes as (
			select s.party_id from next_step s
			where s.owner_party_id = ${owner}::uuid and s.deal_id is null
				and s.party_id is not null and s.status = 'done' and s.done_at >= ${start} and s.done_at < ${end}
			union
			select recipient.party_id
			from reply_draft d join reply_draft_release r
				on r.draft_id = d.id and r.approved_revision = d.revision
			join email_mailbox m on m.activity_id = d.email_activity_id and m.user_id = d.owner_user_id
			join lateral (
				select min(e.party_id::text)::uuid as party_id from party_email e
				where e.address = d.to_address having count(distinct e.party_id) = 1
			) recipient on true
			where d.owner_user_id = ${owner}::uuid and d.status in ('approved', 'sent') and r.outcome = 'confirmed_sent'
				and r.confirmed_at >= ${start} and r.confirmed_at < ${end}
				and not exists (select from activity_about a where a.activity_id = d.email_activity_id and a.deal_id is not null)
		), follow_ups as (
			select ${homeVendorParty(party, date)} as id from outcomes
			union
			select coalesce(${homeVendorParty(sql.ref("today.a"), date)}, a) from today where kind = 'quiet'
		)
		select (select count(distinct a)::int from today where kind = 'meeting' and choice = 'invited') as meetings,
			(select count(distinct (least(a,b), greatest(a,b)))::int from today
				where kind = 'intro' and choice = 'introduced' and a <> b) as intros,
			(select count(id)::int from follow_ups) as follow_ups
	`
		.execute(tx)
		.then(({ rows: [counts] }) => {
			if (!counts) throw new Error("Vendor focus progress missing");
			return counts;
		});
}

async function docProjection(tx: Tx, now: string): Promise<DocProjection> {
	const { notes, notices } = await homeNotes(tx, now);
	const cleared = notes.cleared.flatMap<Clearance>((reference) => {
		if (reference.kind === "quiet" && reference.subject_type === "vendor")
			return [{ kind: "quiet", party_id: reference.party_id }];
		const target = vendorFocusTarget.safeParse(reference).data;
		return target ? [target] : [];
	});
	const directions = notes.directions.flatMap((direction) => {
		const target = vendorFocusTarget.safeParse(direction.target).data;
		return target ? [{ ...direction, target }] : [];
	});
	if (!notices.length) return { cleared, directions, notices: [] };
	const { rows } = await sql<{ id: string; target: unknown }>`
		select id, context #> '{home_note,target}' as target
		from doc_turn where owner_user_id = knowledge_partner()
			and id = any(${notices.map(({ doc_note }) => doc_note.turn_id)}::uuid[])
	`.execute(tx);
	const targets = new Map(rows.map(({ id, target }) => [id, target]));
	return {
		cleared,
		directions,
		notices: notices.flatMap(({ doc_note }) => {
			const target = vendorFocusTarget.safeParse(
				targets.get(doc_note.turn_id),
			).data;
			return target ? [{ kind: target.kind, notice: doc_note }] : [];
		}),
	};
}

async function meetingExclusions(
	tx: Tx,
	day: string,
	choices: string[],
	cleared: Clearance[],
) {
	const quiet = cleared.flatMap((target) =>
		target.kind === "quiet" ? [target.party_id] : [],
	);
	if (!quiet.length) return choices;
	const { rows } = await sql<{ id: string }>`
		with cleared as (
			select distinct coalesce(m.survivor_id, q.id) as id
			from unnest(${quiet}::uuid[]) q(id) left join merged_party m on m.id = q.id
		)
		select id from cleared
		union
		select min(pc.company_id::text)::uuid from cleared c
		join party_company pc on pc.person_id = c.id and ${affiliationOn(sql`${day}::date`)}
		group by c.id having count(distinct pc.company_id) = 1
	`.execute(tx);
	return [...choices, ...rows.map(({ id }) => id)];
}

export async function readVendorFocus(
	tx: Tx,
	owner: string,
	now: Date,
	input: FocusEntry,
	project = docProjection,
): Promise<VendorFocusRead> {
	const day = focusDay(now);
	const clock = now.toISOString();
	const {
		rows: [saved],
	} = await sql<{ choice: "exit" | "wrap" }>`${choiceDay(day)}`.execute(tx);
	const common = { day, now: clock, disposition: saved?.choice ?? null };
	if (input.entry === "auto" && (common.disposition || !automaticWindow(now)))
		return { ...common, active: false };
	const { rows } = await foldedChoices(day).execute(tx);
	const excluded = exclusions(rows);
	const notes = await project(tx, clock);
	const meetings =
		input.intros_after && !input.meetings_after
			? { items: [], next: null }
			: await readFocusMeetings(tx, owner, now, {
					...(input.meetings_after !== undefined && {
						after: input.meetings_after,
					}),
					excludedVendorIds: await meetingExclusions(
						tx,
						day,
						excluded.meetings,
						notes.cleared,
					),
					cleared: notes.cleared.filter(
						(target) => target.kind === "vendor_meeting",
					),
				});
	const intros =
		input.meetings_after && !input.intros_after
			? { items: [], next: null }
			: await readFocusIntroductions(tx, owner, now, {
					...(input.intros_after !== undefined && {
						after: input.intros_after,
					}),
					excludedPairs: excluded.intros,
					cleared: notes.cleared.filter(
						(target) => target.kind === "vendor_intro",
					),
				});
	return {
		...common,
		active: true,
		progress: await progress(tx, owner, day),
		meetings,
		intros,
		quiet_excluded: [
			...new Set([...excluded.quiet, ...excluded.meetings]),
		].sort(),
		directions: notes.directions,
		notifications: {
			meetings: notes.notices
				.filter(({ kind }) => kind === "vendor_meeting")
				.map(({ notice }) => notice),
			intros: notes.notices
				.filter(({ kind }) => kind === "vendor_intro")
				.map(({ notice }) => notice),
		},
	};
}

function contactOf(vendor: string, contact: string, day: string) {
	return sql`(${vendor}::uuid = ${contact}::uuid and exists (
		select from party where id = ${contact}::uuid and kind = 'person'
	) or exists (
		select from party_company pc where pc.company_id = ${vendor}::uuid
			and pc.person_id = ${contact}::uuid and ${affiliationOn(sql`${day}::date`)}
	))`;
}

async function accessible(tx: Tx, owner: string, target: Target, day: string) {
	const {
		rows: [access],
	} = await sql<{ available: boolean; active: boolean }>`
		select ${contactOf(target.vendor_id, target.contact_id, day)} and (
			${
				target.kind !== "vendor_intro"
					? sql`true`
					: sql`
				${contactOf(target.peer.id, target.peer.contact_id, day)} and (${
					target.peer.kind === "vendor"
						? sql`exists (
						select from party_role where party_id = ${target.peer.id}::uuid
							and role = 'vendor' and owner_user_id = ${owner}::uuid
					)`
						: sql`exists (
						select from deal d join deal_party dp on dp.deal_id = d.id
						where d.id = ${target.peer.deal_id}::uuid and d.owner_user_id = ${owner}::uuid
							and dp.party_id = ${target.peer.id}::uuid and (
								dp.role = 'client' or (dp.role = 'client_contact' and exists (
									select from party p join client cl on cl.party_id = p.id
									join party_role pr on pr.party_id = p.id and pr.role = 'client'
									where p.id = dp.party_id and p.kind = 'person' and cl.status <> 'paused'
										and (cl.owner_user_id is null or cl.owner_user_id = ${owner}::uuid)
								))
							)
					)`
				})`
			}
		) as available, r.disposition is null as active
		from party_role r where r.party_id = ${target.vendor_id}::uuid and r.role = 'vendor'
			and r.owner_user_id = ${owner}::uuid
	`.execute(tx);
	if (!access?.available) reject(404, "not_found");
	if (!access.active) reject(409, "version_conflict");
}

async function currentDraft(
	tx: Tx,
	owner: string,
	target: Target,
	now: Date,
	excluded: ReturnType<typeof exclusions>,
): Promise<FocusDraft> {
	const day = focusDay(now);
	await accessible(tx, owner, target, day);
	const { cleared } = await docProjection(tx, now.toISOString());
	const result =
		target.kind === "vendor_meeting"
			? await resolveFocusMeeting(
					tx,
					owner,
					now,
					target,
					await meetingExclusions(tx, day, excluded.meetings, cleared),
				)
			: await resolveFocusIntroduction(tx, owner, now, target, excluded.intros);
	if (result.state === "unavailable") reject(503, "database_unavailable");
	if (result.state !== "ready") reject(409, "version_conflict");
	const hash = sortedHash(result.item.target);
	if (cleared.some((item) => sortedHash(item) === hash))
		reject(409, "version_conflict");
	return result.draft;
}

async function validateInvitation(
	tx: Tx,
	owner: string,
	target: Meeting,
	now: Date,
) {
	const day = focusDay(now);
	await accessible(tx, owner, target, day);
	const { rows: agendas } = await readFocusAgendas(tx, owner, now);
	const viewers = agendas.map(({ user_id }) => user_id);
	const {
		rows: [result],
	} = await sql<{ booked: boolean }>`
		with provider as (
			select ${target.vendor_id}::uuid as id
			union select ${target.contact_id}::uuid
			union select pc.company_id from party_company pc
				where pc.person_id = ${target.contact_id}::uuid and ${affiliationOn(sql`${day}::date`)}
		), members as (
			select id from provider union
			select pc.person_id from party_company pc
				where pc.company_id in (select id from provider) and ${affiliationOn(sql`${day}::date`)}
		)
		select exists (
			select from (${focusVendorVisits(viewers, now, day, owner)}) v
			where (v.user_id = ${owner}::uuid or v.joint) and v.vendor_id in (select id from members)
		) or exists (
			select from activity a join activity_about link on link.activity_id = a.id
			where a.kind = 'meeting' and link.party_id in (select id from members)
				and a.happened_at <= ${now}::timestamptz
				and (a.happened_at at time zone 'America/Chicago')::date > ${day}::date - ${DEFAULT_CADENCE.vendor_days}::int
				and coalesce(a.calendar_review_user_id, a.changed_by_user_id) = ${owner}::uuid
		) as booked
	`.execute(tx);
	if (result?.booked) reject(409, "version_conflict");
}

async function lockParties(tx: Tx, ids: string[], day: string) {
	await sql`
		select from party where id = any(${ids}::uuid[]) or id in (
			select pc.company_id from party_company pc
			where pc.person_id = any(${ids}::uuid[]) and ${affiliationOn(sql`${day}::date`)}
		) order by id for no key update
	`.execute(tx);
}

async function saveChoice(tx: Tx, choice: Choice, now: Date) {
	const owner = await focusOwner(tx);
	const { day, action } = choice;
	if (day !== focusDay(now)) reject(409, "version_conflict");
	if (!("target" in choice)) {
		await sql`insert into home_vendor_focus (user_id, day, kind, choice)
			values (${owner}, ${day}::date, 'day', ${action}) on conflict do nothing`.execute(
			tx,
		);
		if (action === "wrap") {
			await sql`update home_vendor_focus set choice = 'wrap'
				where user_id = ${owner}::uuid and day = ${day}::date and kind = 'day' and choice = 'exit'`.execute(
				tx,
			);
		}
		return { day, action };
	}
	const { target } = choice;
	const ids =
		target.kind === "quiet"
			? [target.party_id, target.subject_id]
			: target.kind === "vendor_meeting"
				? [target.vendor_id, target.contact_id]
				: [
						target.vendor_id,
						target.contact_id,
						target.peer.id,
						target.peer.contact_id,
					];
	await lockParties(tx, ids, day);
	const { rows } = await foldedChoices(day).execute(tx);
	const excluded = exclusions(rows);
	let kind: StoredChoice["kind"];
	let first: string;
	let second: string | null = null;
	if (target.kind === "quiet") {
		const source = await lockHomeDocSource(tx, target, now.toISOString());
		if (
			source.binding.target.kind !== "quiet" ||
			excluded.quiet.includes(target.party_id) ||
			excluded.meetings.includes(target.party_id)
		)
			reject(409, "version_conflict");
		kind = "quiet";
		first = target.party_id;
	} else if (target.kind === "vendor_meeting") {
		if (excluded.meetings.includes(target.vendor_id.toLowerCase()))
			reject(409, "version_conflict");
		if (action === "invited") await validateInvitation(tx, owner, target, now);
		else await currentDraft(tx, owner, target, now, excluded);
		kind = "meeting";
		first = target.vendor_id;
	} else {
		await currentDraft(tx, owner, target, now, excluded);
		kind = "intro";
		const vendor = target.vendor_id.toLowerCase();
		const peer = target.peer.id.toLowerCase();
		[first, second] = vendor < peer ? [vendor, peer] : [peer, vendor];
	}
	const inserted =
		await sql`insert into home_vendor_focus (user_id, day, kind, first_id, second_id, choice)
		values (${owner}, ${day}::date, ${kind}, ${first}, ${second}, ${action}) on conflict do nothing`.execute(
			tx,
		);
	if (!inserted.numAffectedRows) reject(409, "version_conflict");
	return { day, action };
}

function parseEntry(
	params: URLSearchParams,
	now: Date,
): FocusEntry | undefined {
	const entry = params.get("entry");
	const meetings_after = params.get("meetings_after") ?? undefined;
	const intros_after = params.get("intros_after") ?? undefined;
	const day = focusDay(now);
	if (
		(entry !== "auto" && entry !== "manual") ||
		!parseMeetingCursor(meetings_after, day) ||
		(intros_after !== undefined && !parseIntroCursor(intros_after, day))
	)
		return;
	return { entry, meetings_after, intros_after };
}

function parseTarget(value: string | null) {
	if (!value) return;
	try {
		return vendorFocusTarget.safeParse(JSON.parse(value)).data;
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
	}
}

function readAnswer<T>(
	c: Context<FocusEnv>,
	run: (tx: Tx, owner: string) => Promise<T>,
) {
	const database = c.env.DATABASE_WRITER;
	if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
	return nextTransaction(database.connectionString, "job", async (tx) => {
		await stampNextSave(tx, c.get("stamp"));
		return run(tx, await focusOwner(tx));
	})
		.then((result) => c.json(result))
		.catch((error: unknown) => {
			if (!(error instanceof SaveRefusal))
				console.warn("vendor focus read failed:", failureKind(error));
			const refusal =
				error instanceof SaveRefusal
					? error.refusal
					: new Refusal(503, "database_unavailable");
			return refuse(
				c,
				refusal.status === 422
					? new Refusal(403, "AUTHORIZATION_REFUSED")
					: refusal,
			);
		});
}

function fields(params: URLSearchParams, allowed: string[]) {
	return [...params.keys()].every(
		(name) => allowed.includes(name) && params.getAll(name).length === 1,
	);
}

export const homeVendorFocus = new Hono<FocusEnv>()
	.use(focusPath, focusAccess)
	.use(`${focusPath}/draft`, focusAccess)
	.get(focusPath, async (c) => {
		const now = new Date();
		const params = new URL(c.req.url).searchParams;
		const input = parseEntry(params, now);
		if (!input || !fields(params, ["entry", "meetings_after", "intros_after"]))
			return refuse(c, new Refusal(400, "invalid_field_value"));
		return readAnswer(c, (tx, owner) => readVendorFocus(tx, owner, now, input));
	})
	.get(`${focusPath}/draft`, async (c) => {
		const now = new Date();
		const params = new URL(c.req.url).searchParams;
		const target = parseTarget(params.get("target"));
		if (!target || !fields(params, ["target"]))
			return refuse(c, new Refusal(400, "invalid_field_value"));
		return readAnswer(c, async (tx, owner) => {
			const { rows } = await foldedChoices(focusDay(now)).execute(tx);
			return currentDraft(tx, owner, target, now, exclusions(rows));
		});
	})
	.post(focusPath, async (c) => {
		const now = new Date();
		if (new URL(c.req.url).searchParams.size)
			return refuse(c, new Refusal(400, "invalid_field_value"));
		return answerNextSave<Choice>(
			c,
			"save-home-vendor-focus",
			(body) =>
				vendorFocusChoice.safeParse(body).data ??
				new Refusal(400, "invalid_field_value"),
			(tx, choice) => saveChoice(tx, choice, now),
			200,
			undefined,
			{ partnerReceipt: true },
		);
	});

async function focusAccess(c: Context<FocusEnv>, next: () => Promise<void>) {
	c.header("Cache-Control", "private, no-store");
	const stamp = c.get("stamp");
	if (
		!stamp?.user ||
		stamp.job ||
		c.get("partnerSession")?.readOnly ||
		new URL(c.req.url).searchParams.has("cover")
	)
		return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
	await next();
}
