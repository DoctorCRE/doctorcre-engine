import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import type {
	DocHandled,
	HandledDealContact,
	HandledDealFact,
	HandledEffect,
	HandledItem,
	HandledMail,
	HandledPlaybookStep,
	HandledReceipt,
	HandledVendorFacts,
	UndoHandled,
} from "../shared/doc-handled.ts";
import {
	handledVendorFacts,
	undoVendorFacts,
} from "./activity/handled-vendor-facts.ts";
import { lockEmail } from "./activity/next-record.ts";
import { isoMillis, Refusal, refuse } from "./answer.ts";
import { isCalendarDate } from "./calendar-date.ts";
import {
	callCaptureInstalled,
	handledCallRows,
	handledCalls,
	hasCallCapture,
	isCallEffectKey,
	undoEffect,
} from "./deals/call-capture.ts";
import { recordSignal } from "./doc-preference-learning.ts";
import {
	type HandledHomeNoteRow,
	handledHomeNoteRows,
	handledHomeNotes,
} from "./home-doc-notes.ts";
import { homeDayAt } from "./home-steps.ts";
import type { DB } from "./next-database.d.ts";
import {
	answerNextSave,
	answerStampedRead,
	type NextSaveEnv,
} from "./next-door.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { fit, fitting, isOneOf, isUuid } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

const visibleMail = sql`
	from doc_handled_mail h
	join email_mailbox m on m.activity_id = h.activity_id and m.user_id = h.owner_user_id
	join email e on e.activity_id = m.activity_id
	join change c on c.id = h.change_id
	join deal d on d.id = (c.new_value->>'deal_id')::uuid`;

const filing = sql`${visibleMail}
	left join activity_about a on a.activity_id = h.activity_id and a.deal_id = d.id
	cross join lateral (
		select count(*) as changes, bool_and(l.action = 'delete' and l.changed_by_user_id = h.owner_user_id
			and l.old_value = c.new_value) as removed
		from change l
		where l.table_name = 'activity_about' and l.id > c.id
			and l.record->>'deal_id' = d.id::text and l.record->>'activity_id' = h.activity_id::text
	) later`;

const state = sql<HandledMail["state"]>`case
	when exists (
		select from proposal p where p.activity_id = h.activity_id and (
			p.held_deal_id = d.id
			or (p.deal_id = d.id and p.status = 'pending' and p.mail_event is not null)
			or (p.kind in ('file_to_deal', 'possible_new_deal')
				and p.status in ('accepted', 'dismissed')))
	) or exists (
		select from deal_todo_mail_proof p where p.activity_id = h.activity_id and p.deal_id = d.id
	) or exists (
		select from deal_mail_change r where r.activity_id = h.activity_id and r.deal_id = d.id
	) or exists (
		select from doc_deal_decision b where b.activity_id = h.activity_id and b.deal_id = d.id
			and b.owner_user_id = h.owner_user_id and b.basis_hash is not null
	) then 'changed'
	when a.activity_id is null and later.changes = 1 and later.removed then 'undone'
	when a.created_at = (c.new_value->>'created_at')::timestamptz
		and a.changed_by_job = 'mail_capture' and a.changed_for_user_id = h.owner_user_id
		and later.changes = 0 then 'applied'
	else 'changed' end`;

type HandledDayRow = {
	day: string;
	since: string | null;
	start: string;
	end: string;
	mail: HandledMail[];
	vendor_facts: HandledVendorFacts[];
	playbook_steps: HandledPlaybookStep[];
	deal_facts: HandledDealFact[];
	deal_contacts: HandledDealContact[];
	home_notes: HandledHomeNoteRow[] | null;
	calls: boolean;
};

const handledSource = sql`jsonb_build_object(
	'activity_id', h.source_activity_id,
	'href', case
		when e.activity_id is not null then '/doc-chats?email=' || h.source_activity_id
		when h.source_activity_id is not null then '/deals?deal=' || d.id || '&tab=activity&activity=' || h.source_activity_id
		else '/deals?deal=' || d.id
	end
)`;

const playbookSteps = (start: Expression<unknown>, end: Expression<unknown>) =>
	sql<HandledPlaybookStep[]>`(
		select coalesce(json_agg(item order by h.handled_at desc, h.id desc), '[]')
		from doc_handled_playbook_step h
		join deal d on d.id = h.deal_id
		left join deal_todo_progress p on (p.deal_id, p.todo_key) = (h.deal_id, h.todo_key)
		left join email e on e.activity_id = h.source_activity_id
		cross join lateral (
			select jsonb_build_object('kind', 'playbook_step', 'id', h.id) as effect,
				${isoMillis(sql.ref("h.handled_at"))} as time,
				h.result_summary as subject,
				jsonb_build_object('deal_id', d.id, 'name', d.name) as destination,
				h.todo_key,
				h.result_summary,
				'playbook_step' as reason,
				${handledSource} as source,
				case
					when h.undone_at is not null then 'undone'
					when p.completed_at = h.completed_at
						and p.skip_reason is null
						and p.result_summary is not distinct from h.result_summary
						and p.result_detail is not distinct from h.result_detail
						and p.changed_by_user_id is null
						and p.changed_by_job = 'doc_work' then 'applied'
					else 'changed'
				end as state
		) item
		where h.owner_user_id = knowledge_partner()
			and h.handled_at >= ${start} and h.handled_at < ${end}
	)`;

const dealFacts = (start: Expression<unknown>, end: Expression<unknown>) =>
	sql<HandledDealFact[]>`(
		select coalesce(json_agg(item order by h.handled_at desc, h.id desc), '[]')
		from doc_handled_deal_fact h
		join deal d on d.id = h.deal_id
		left join email e on e.activity_id = h.source_activity_id
		cross join lateral (
			select jsonb_build_object('kind', 'deal_fact', 'id', h.id) as effect,
				${isoMillis(sql.ref("h.handled_at"))} as time,
				case h.field_name
					when 'kind' then 'Set deal kind to '
					when 'reason' then 'Set deal reason to '
					when 'market_id' then 'Set market to '
					else 'Set closed value to '
				end || h.display_value as subject,
				jsonb_build_object('deal_id', d.id, 'name', d.name) as destination,
				h.field_name,
				h.display_value,
				h.evidence_summary,
				'deal_fact' as reason,
				${handledSource} as source,
				doc_handled_deal_fact_state(h) as state
		) item
		where h.owner_user_id = knowledge_partner()
			and h.handled_at >= ${start} and h.handled_at < ${end}
	)`;

const dealContacts = (start: Expression<unknown>, end: Expression<unknown>) =>
	sql<HandledDealContact[]>`(
		select coalesce(json_agg(item order by h.handled_at desc, h.id desc), '[]')
		from doc_handled_deal_contact h
		join deal d on d.id = h.deal_id
		join role r on r.slug = h.role
		cross join lateral (
			select jsonb_build_object('kind', 'deal_contact', 'id', h.id) as effect,
				${isoMillis(sql.ref("h.handled_at"))} as time,
				case when h.created_contact then 'Created and linked ' else 'Linked existing contact ' end
					|| h.party_name || ' as ' || lower(r.label) as subject,
				jsonb_build_object('deal_id', d.id, 'name', d.name) as destination,
				h.party_name as contact_name,
				h.role,
				h.created_contact as created,
				h.role_quote as evidence_summary,
				case when h.undone_at is null then '[]'::jsonb else to_jsonb(array_remove(array[
					case when h.party_id is not null then h.party_name end,
					case when h.created_company_id is not null then h.company_name end], null)) end as remains,
				'deal_contact' as reason,
				jsonb_build_object('activity_id', h.source_activity_id, 'href', '/doc-chats?email=' || h.source_activity_id) as source,
				doc_handled_deal_contact_state(h) as state
		) item
		where h.owner_user_id = knowledge_partner()
			and h.handled_at >= ${start} and h.handled_at < ${end}
	)`;

const mailItems = (start: Expression<unknown>, end: Expression<unknown>) =>
	sql<HandledMail[]>`(
		select coalesce(json_agg(item order by c.changed_at desc, c.id desc), '[]')
		${filing}
		cross join lateral (
			select jsonb_build_object('kind', 'mail_link', 'change_id', c.id::text) as effect,
				${isoMillis(sql.ref("c.changed_at"))} as time, coalesce(nullif(btrim(e.subject), ''), 'Email') as subject,
				jsonb_build_object('deal_id', d.id, 'name', d.name) as destination, h.reason,
				jsonb_build_object('activity_id', h.activity_id, 'href', '/doc-chats?email=' || h.activity_id) as source,
				${state} as state
		) item
		where h.owner_user_id = knowledge_partner()
			and c.changed_at >= ${start} and c.changed_at < ${end}
	)`;

const applied = (items: { state: HandledItem["state"] }[]) =>
	items.filter((item) => item.state === "applied").length;

// A window is the Central days ending `back` days before the requested day; Home reads today and the last week.
export type HandledWindow = { back: number; days: number };
export const handledToday: HandledWindow = { back: 0, days: 1 };
export const handledWeek: HandledWindow = { back: 0, days: 7 };

// App tabs before #3868 cannot key or undo a deal fact row, nor tabs before #4449 a deal contact row.
type RecordActs = { dealFacts?: boolean; dealContacts?: boolean };
export const allRecordActs: RecordActs = {
	dealFacts: true,
	dealContacts: true,
};

// Each window's bounds stay plain expressions so the planner can range-scan by time.
function handledWindow(
	first: Expression<unknown>,
	{ back, days }: HandledWindow,
	position: number,
	includeUpdates: boolean,
	privateNotes: boolean,
	{ dealFacts: facts, dealContacts: contacts }: RecordActs,
) {
	const day = sql`(${first} - ${sql.lit(back)})`;
	const since = sql`(${day} - ${sql.lit(days - 1)})`;
	const start = sql`(${since}::timestamp at time zone 'America/Chicago')`;
	const end = sql`((${day} + 1)::timestamp at time zone 'America/Chicago')`;
	return sql`
		select ${sql.lit(position)} as position, ${day}::text as day,
			${days > 1 ? sql`${since}::text` : sql`null`} as since,
			${isoMillis(start)} as start, ${isoMillis(end)} as "end",
			${mailItems(start, end)} as mail,
			${includeUpdates ? handledVendorFacts(start, end) : sql`'[]'::json`} as vendor_facts,
			${includeUpdates ? playbookSteps(start, end) : sql`'[]'::json`} as playbook_steps,
			${includeUpdates && facts ? dealFacts(start, end) : sql`'[]'::json`} as deal_facts,
			${includeUpdates && contacts ? dealContacts(start, end) : sql`'[]'::json`} as deal_contacts,
			${includeUpdates && privateNotes ? handledHomeNoteRows(start, end) : sql`null`} as home_notes,
			${includeUpdates ? callCaptureInstalled : sql`false`} as calls`;
}

// One statement reads every window; each window's follow-up reads wait until it is shown.
export async function handledDays(
	tx: Transaction<DB>,
	requested: string | undefined,
	windows: readonly HandledWindow[],
	includeUpdates: boolean,
	privateNotes: boolean,
	recordActs: RecordActs = {},
) {
	const first = requested === undefined ? homeDayAt() : sql`${requested}::date`;
	const { rows } = await sql<HandledDayRow>`${sql.join(
		windows.map((window, position) =>
			handledWindow(
				first,
				window,
				position,
				includeUpdates,
				privateNotes,
				recordActs,
			),
		),
		sql` union all `,
	)} order by position`.execute(tx);
	const from = rows.map(({ start }) => start).sort()[0];
	const to = rows
		.map(({ end }) => end)
		.sort()
		.at(-1);
	const calls =
		rows[0]?.calls && from && to ? await handledCallRows(tx, from, to) : [];
	return rows.map(
		({
			day,
			since,
			start,
			end,
			mail,
			vendor_facts,
			playbook_steps,
			deal_facts,
			deal_contacts,
			home_notes,
		}) => ({
			day,
			read: async (): Promise<DocHandled> => {
				const span = since ? { day, since } : { day };
				if (!includeUpdates)
					return { ...span, count: applied(mail), items: mail };
				const items = [
					...mail,
					...vendor_facts,
					...playbook_steps,
					...deal_facts,
					...deal_contacts,
					...(await handledCalls(
						tx,
						calls.filter(({ time }) => time >= start && time < end),
					)),
				].sort((a, b) => b.time.localeCompare(a.time));
				return {
					...span,
					...(home_notes && {
						home_notes: await handledHomeNotes(tx, home_notes),
					}),
					count: applied(items),
					items,
				};
			},
		}),
	);
}

export async function handled(
	tx: Transaction<DB>,
	requested: string | undefined,
	includeUpdates: boolean,
	privateNotes: boolean,
	recordActs: RecordActs,
	window = handledToday,
) {
	const [day] = await handledDays(
		tx,
		requested,
		[window],
		includeUpdates,
		privateNotes,
		recordActs,
	);
	if (!day) throw new Error("A requested window reads one row");
	return day.read();
}

const mailLink = fitting({
	kind: (value: unknown): value is "mail_link" => value === "mail_link",
	change_id: (value: unknown): value is string =>
		typeof value === "string" &&
		/^[1-9]\d{0,18}$/.test(value) &&
		BigInt(value) <= 9223372036854775807n,
});
const vendorFacts = fitting({
	kind: (value: unknown): value is "vendor_facts" => value === "vendor_facts",
	source_activity_id: isUuid,
});
const callEffect = fitting({
	kind: (value: unknown): value is "call_effect" => value === "call_effect",
	source_session_id: isUuid,
	effect_key: isCallEffectKey,
});
const playbookStep = fitting({
	kind: (value: unknown): value is "playbook_step" => value === "playbook_step",
	id: isUuid,
});
const dealFact = fitting({
	kind: (value: unknown): value is "deal_fact" => value === "deal_fact",
	id: isUuid,
});
const dealContact = fitting({
	kind: (value: unknown): value is "deal_contact" => value === "deal_contact",
	id: isUuid,
});
const undoShape = {
	idempotency_key: isUuid,
	effect: (value: unknown): value is HandledEffect =>
		mailLink(value) ||
		vendorFacts(value) ||
		callEffect(value) ||
		playbookStep(value) ||
		dealFact(value) ||
		dealContact(value),
};

function parseUndo(body: Parameters<typeof fit>[0]): Refusal | UndoHandled {
	const parsed = fit(body, undoShape, ["idempotency_key", "effect"]);
	if (parsed instanceof Refusal) return parsed;
	const { effect } = parsed;
	if (effect.kind === "vendor_facts")
		effect.source_activity_id = effect.source_activity_id.toLowerCase();
	if (effect.kind === "call_effect")
		effect.source_session_id = effect.source_session_id.toLowerCase();
	if (
		effect.kind === "playbook_step" ||
		effect.kind === "deal_fact" ||
		effect.kind === "deal_contact"
	)
		effect.id = effect.id.toLowerCase();
	return parsed;
}

async function undoMailLink(
	tx: Transaction<DB>,
	effect: HandledMail["effect"],
) {
	const target = sql`where h.change_id = ${effect.change_id} and h.owner_user_id = knowledge_partner()`;
	const {
		rows: [source],
	} = await sql<{ message: string }>`
		select coalesce(e.message_id, e.activity_id::text) as message ${visibleMail} ${target}
	`.execute(tx);
	if (!source) throw new SaveRefusal(new Refusal(404, "not_found"));
	await lockEmail(tx, source.message);
	// Workflow proofs and offer/tour reports lock the deal before checking the source link.
	await sql`select d.id ${visibleMail} ${target} for update of d`.execute(tx);
	const {
		rows: [current],
	} = await sql<{ state: HandledMail["state"]; removed: boolean }>`
		with original as (
			select a.activity_id, a.deal_id, a.created_at, ${state} as state
			${filing} ${target}
		), removed as (
			delete from activity_about a using original o
			where o.state = 'applied' and a.activity_id = o.activity_id
				and a.deal_id = o.deal_id and a.created_at = o.created_at
			returning a.activity_id
		)
		select state, exists (select from removed) as removed from original
	`.execute(tx);
	if (!current) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (current.removed)
		await recordSignal(
			tx,
			"undo_mail_link",
			`undo_mail_link/${effect.change_id}`,
		);
	if (!current.removed && current.state !== "undone")
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
}

const recordUndos = {
	playbook_step: {
		run: (id: string) => sql<{ outcome: string }>`
			select undo_doc_handled_playbook_step(${id}::uuid) as outcome`,
		signal: "undo_playbook_step",
	},
	deal_fact: {
		run: (id: string) => sql<{ outcome: string }>`
			select undo_doc_handled_deal_fact(${id}::uuid) as outcome`,
		signal: "undo_deal_fact",
	},
	deal_contact: {
		run: (id: string) => sql<{ outcome: string }>`
			select undo_doc_handled_deal_contact(${id}::uuid) as outcome`,
		signal: "undo_deal_contact",
	},
} as const;

// Doc's own record acts undo through one database function each.
async function undoRecordAct(
	tx: Transaction<DB>,
	effect: (
		| HandledPlaybookStep
		| HandledDealFact
		| HandledDealContact
	)["effect"],
) {
	const { run, signal } = recordUndos[effect.kind];
	const {
		rows: [result],
	} = await run(effect.id).execute(tx);
	switch (result?.outcome) {
		case "not_found":
			throw new SaveRefusal(new Refusal(404, "not_found"));
		case "version_conflict":
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
		case "undone":
			await recordSignal(tx, signal, `${signal}/${effect.id}`);
			return;
		case "already_undone":
			return;
		default:
			throw new Error(
				`Unexpected ${effect.kind} undo outcome: ${result?.outcome}`,
			);
	}
}

async function undo(
	tx: Transaction<DB>,
	{ effect }: UndoHandled,
): Promise<HandledReceipt> {
	switch (effect.kind) {
		case "mail_link":
			await undoMailLink(tx, effect);
			break;
		case "vendor_facts":
			await undoVendorFacts(tx, effect.source_activity_id);
			break;
		case "call_effect":
			if (!(await hasCallCapture(tx)))
				throw new SaveRefusal(new Refusal(404, "not_found"));
			await undoEffect(tx, effect.source_session_id, effect.effect_key);
			break;
		case "playbook_step":
		case "deal_fact":
		case "deal_contact":
			await undoRecordAct(tx, effect);
			break;
	}
	return { effect, state: "undone" };
}

export const docHandledRoutes = new Hono<
	NextSaveEnv & { Variables: Partial<PartnerSessionEnv["Variables"]> }
>()
	.get("/handled", async (c) => {
		const day = c.req.query("day");
		// The preceding App expects every row to be an email filing.
		const view = c.req.query("view");
		if (view !== undefined && !isOneOf(["updates"], view))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["view"] }),
			);
		if (day !== undefined && (!isCalendarDate(day) || day.startsWith("0000")))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["day"] }),
			);
		const dealFacts = c.req.query("deal_facts");
		if (dealFacts !== undefined && !isOneOf(["1"], dealFacts))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["deal_facts"] }),
			);
		const dealContacts = c.req.query("deal_contacts");
		if (dealContacts !== undefined && !isOneOf(["1"], dealContacts))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["deal_contacts"] }),
			);
		const days = c.req.query("days");
		if (days !== undefined && (view !== "updates" || !isOneOf(["7"], days)))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["days"] }),
			);
		return answerStampedRead(c, (tx) =>
			handled(
				tx,
				day,
				view === "updates",
				!c.get("partnerSession")?.readOnly &&
					!c.get("stamp").job &&
					!c.req.queries("cover"),
				{ dealFacts: dealFacts === "1", dealContacts: dealContacts === "1" },
				days ? handledWeek : handledToday,
			),
		);
	})
	.post("/handled/undo", (c) =>
		answerNextSave(c, "undo-handled-mail", parseUndo, undo, 200, undefined, {
			partnerReceipt: true,
		}),
	);
