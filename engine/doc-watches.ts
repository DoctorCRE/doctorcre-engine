import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	DecisionWatchChoice as Choice,
	DecisionWatchCommand,
	WatchChoice,
	WatchComparison,
	WatchItem,
} from "../shared/doc-watches.ts";
import { Refusal } from "./answer.ts";
import { nudgeReason, nudgeSources, shownLabel } from "./deals/nudge.ts";
import { readAgendaPreps } from "./home-today.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { activityDay, daysUntil, shortDay } from "./plain-activity.ts";
import { SaveRefusal } from "./save.ts";

type Tx = Transaction<DB>;
const text = z
	.string()
	.trim()
	.min(1)
	.refine((s) => !s.includes("\0"));
const create = z.strictObject({
	action: z.literal("create"),
	key: text.max(200),
	detail: text.max(160).optional(),
	due: z.iso.datetime().optional(),
	area: z.int().positive().max(10000000).optional(),
	target: z.int().nonnegative().max(100000000).optional(),
	docOnly: z.boolean().optional(),
});
type Settings = z.infer<typeof create>;
const update = z.strictObject({
	action: z.enum([
		"pause",
		"resume",
		"snooze",
		"show",
		"end",
		"save",
		"delivery",
	]),
	id: z.guid(),
	version: z.int().positive(),
	text: text.max(4000).optional(),
});
type Row = {
	id: string;
	owner: string;
	settings: Settings;
	version: number;
	paused: boolean;
	ended: boolean;
	snoozed: string | null;
	doc_only: boolean;
	note: string | null;
	note_revision: string | null;
	revision: string | null;
	checked: string | null;
	history: WatchItem["history"];
};
type Finding = Pick<WatchItem, "summary" | "draft" | "state"> & {
	comparison: WatchComparison | null;
};
type Item = Omit<WatchItem, "choice"> & { choice: Choice | null };
type Evidence = {
	choice: Choice;
	stamp: unknown;
	prepare: (s: Settings) => Finding;
};
const finding = (
	state: Finding["state"],
	summary: string,
	draft: string | null = null,
	comparison: WatchComparison | null = null,
): Finding => ({ state, summary, draft, comparison });
function dateComparison(
	label: Extract<WatchComparison, { kind: "date" }>["label"],
	previous: string,
	observed: string,
): WatchComparison | null {
	const deltaDays = daysUntil(previous, observed);
	return deltaDays
		? { kind: "date", label, previous, observed, deltaDays }
		: null;
}
const usd = new Intl.NumberFormat("en-US", {
	style: "currency",
	currency: "USD",
	minimumFractionDigits: 0,
});
export const allowance = (target: number, offer: number, area: number) =>
	(target - offer) * area;

const clockTime = new Intl.DateTimeFormat("en-US", {
	hour: "numeric",
	minute: "2-digit",
	timeZone: "America/Chicago",
});
const weekday = new Intl.DateTimeFormat("en-US", {
	weekday: "short",
	timeZone: "America/Chicago",
});
/** "Wed 8:00 AM" within the week, "Jan 20, 2027, 9:00 AM" beyond it. */
function checkTime(at: string, now: string) {
	const today = activityDay(now),
		day = activityDay(at),
		time = clockTime.format(new Date(at));
	return daysUntil(today, day) < 7
		? `${weekday.format(new Date(at))} ${time}`
		: `${shortDay(day, today)}, ${time}`;
}

async function meetings(
	tx: Tx,
	now: string,
	keys?: string[],
): Promise<Evidence[]> {
	const {
		rows: [agenda],
	} = await sql<{
		owner: string;
		snapshot: unknown;
	}>`select user_id as owner,snapshot from calendar_agenda
 where user_id=${ACTING_USER} and observed_at between ${now}::timestamptz - interval '18 hours' and ${now}::timestamptz`.execute(
		tx,
	);
	if (!agenda) return [];
	const { briefs } = await readAgendaPreps(
		tx,
		agenda.owner,
		agenda.snapshot,
		now,
		keys &&
			new Set(
				keys.flatMap((key) =>
					key.startsWith("meeting:") ? [key.split(":")[1] ?? ""] : [],
				),
			),
	);
	const { rows } = await sql<{
		deal_id: string;
		property_id: string;
		round: number;
		cents: number | null;
		status: string;
		from_role: string;
		expired: boolean;
	}>`
 select distinct on (deal_id,property_id) deal_id,property_id,round,(ti_per_sf * 100)::float8 cents,status,from_role,
 coalesce(expires_on < (${now}::timestamptz at time zone 'America/Chicago')::date,false) expired
 from offer where deal_id=any(${briefs.map((b) => b.deal_id)}::uuid[]) order by deal_id,property_id,round desc`.execute(
		tx,
	);
	const results: Evidence[] = [];
	for (const b of briefs) {
		if (
			!/^[a-f0-9]{16}$/.test(b.meeting_id) ||
			(!keys && Date.parse(b.start_at) <= Date.parse(now))
		)
			continue;
		const properties = b.properties.length ? b.properties : [null];
		for (const p of properties) {
			const offer = rows.find(
				(o) => o.deal_id === b.deal_id && o.property_id === p?.property_id,
			);
			const source = [
				b.day_label,
				clockTime.format(new Date(b.start_at)),
				p?.address,
				offer && `Round ${offer.round} · ${offer.from_role} · ${offer.status}`,
			]
				.filter(Boolean)
				.join(" · ");
			const choice: WatchChoice = {
				kind: "meeting",
				title: b.deal_name + " · " + b.subject,
				key: `meeting:${b.meeting_id}:${b.deal_id}:${p?.property_id ?? "none"}`,
				source,
				scope: [b.deal_id, b.meeting_id],
				href: "/deals?deal=" + b.deal_id,
			};
			if (Date.parse(b.start_at) <= Date.parse(now)) {
				const over = Date.parse(b.end_at) <= Date.parse(now);
				results.push({
					choice,
					stamp: [b.meeting_id, b.start_at, b.end_at],
					prepare: () =>
						over
							? finding(
									"outcome",
									"The scheduled time has passed. If you met, confirm the outcome to prepare a private recap.",
								)
							: finding(
									"waiting",
									"The scheduled meeting is in progress. Check back afterwards to record the outcome.",
								),
				});
				continue;
			}
			results.push({
				choice,
				stamp: [
					b.start_at,
					b.summary,
					b.recent_emails,
					b.talking_points,
					offer,
				],
				prepare: (s) => {
					const topic = b.talking_points[0]?.what ?? b.summary;
					const latest = b.recent_emails[0];
					const context = latest ? " Latest email · " + latest.subject : "";
					if (!s.area || s.target === undefined)
						return finding(
							"ready",
							topic + context,
							"Confirm on the call · " + topic,
						);
					if (
						!offer ||
						offer.cents === null ||
						offer.status !== "open" ||
						offer.expired ||
						![
							"landlord",
							"property_owner",
							"listing_broker",
							"landlord_broker",
						].includes(offer.from_role)
					)
						return finding(
							"verify",
							"Check the latest round and premises before comparing allowances. " +
								topic,
						);
					const gap = allowance(s.target, offer.cents, s.area);
					const line = `${usd.format(Math.abs(gap) / 100)} ${gap > 0 ? "below" : gap < 0 ? "above" : "away from"} your target. ${usd.format(offer.cents / 100)}/sf offered · ${usd.format(s.target / 100)}/sf target · ${s.area.toLocaleString("en-US")} sf.`;
					return finding(
						"ready",
						line + context,
						line +
							"\n\n" +
							(gap > 0
								? "Can the difference be covered by an allowance or rent relief?"
								: "Confirm the allowance and payment schedule.") +
							"\n" +
							topic,
						{
							kind: "amount",
							label: "Allowance gap",
							expectedCents: s.target,
							observedCents: offer.cents,
							areaSqft: s.area,
							deltaCents: gap,
						},
					);
				},
			});
		}
	}
	return results;
}

async function threads(
	tx: Tx,
	now: string,
	keys: string[],
	pick: boolean,
): Promise<Evidence[]> {
	const ids = keys
		.filter((k) => k.startsWith("thread:"))
		.map((k) => k.slice(7));
	const { rows } = await sql<{
		id: string;
		subject: string;
		sender: string;
		at: string;
		later: string | null;
		blocked: boolean;
		pending: boolean;
	}>`
 with picked as (select e.activity_id as id,e.subject,e.sender,e.conversation_id,a.happened_at
 from email_mailbox m join email e using(activity_id) join activity a on a.id=e.activity_id
 where m.user_id=${ACTING_USER} and e.conversation_id is not null
 and ${pick ? sql`a.happened_at <= ${now}::timestamptz` : sql`e.activity_id=any(${ids}::uuid[])`}
 order by a.happened_at desc,e.activity_id limit 60)
 select p.id,p.subject,p.sender,p.happened_at::text as at,
 (select e.activity_id from email e join activity a on a.id=e.activity_id join email_mailbox m using(activity_id)
 where m.user_id=${ACTING_USER} and e.conversation_id=p.conversation_id and a.happened_at>p.happened_at
 order by a.happened_at desc,e.activity_id limit 1) as later,
 exists(select from active_do_not_contact d join party_email pe on pe.party_id=d.party_id
 where pe.address=p.sender or pe.address in (select address from email_recipient where activity_id=p.id)) as blocked,
 exists(select from reply_draft r join email e on e.activity_id=r.email_activity_id
 where e.conversation_id=p.conversation_id and r.owner_user_id=${ACTING_USER} and r.status in ('pending','approved')) as pending
 from picked p order by p.happened_at desc`.execute(tx);
	return rows
		.filter((r) => !pick || !r.later)
		.map((r) => ({
			choice: {
				kind: "thread",
				key: "thread:" + r.id,
				title: r.subject || "Untitled email",
				source:
					r.sender + " · " + shortDay(activityDay(r.at), activityDay(now)),
				scope: [r.id],
				href: "/doc-chats?email=" + (r.later ?? r.id),
			},
			stamp: r,
			prepare: (s) => {
				if (r.later)
					return finding(
						"withdrawn",
						"A newer message arrived. Check what was delivered before following up.",
					);
				if (r.blocked)
					return finding(
						"verify",
						"A contact restriction applies. Review it before any outreach.",
					);
				if (r.pending)
					return finding(
						"verify",
						"A reply already exists. Review that draft first.",
					);
				if (!s.due || Date.parse(s.due) > Date.parse(now))
					return finding(
						"waiting",
						`Waiting for ${s.detail}. Next check ${checkTime(s.due ?? now, now)}.`,
					);
				return finding(
					"ready",
					"No newer message in this mailbox thread. Review before following up.",
					"Hi,\n\nCould you share an update on " +
						s.detail +
						" and let me know when to expect it?\n\nThank you.",
					dateComparison("Follow-up due", activityDay(s.due), activityDay(now)),
				);
			},
		}));
}

async function leases(
	tx: Tx,
	now: string,
	keys: string[],
	pick: boolean,
): Promise<Evidence[]> {
	const ids = keys
		.filter((k) => k.startsWith("lease:"))
		.map((k) => k.split(":")[1]);
	const { rows } = await sql<{
		id: string;
		party_id: string;
		deal_id: string | null;
		renewals: string[];
		address: string;
		version: number;
		number: number;
		kind: string;
		notice: string;
		terms: string;
		previous: string | null;
		prior_kind: string | null;
	}>`
 select v.lease_id id,v.party_id,v.deal_id,p.address,v.version,o.number,o.kind,o.notice_on::text notice,o.terms,
 prior.notice_on::text as previous,prior.kind as prior_kind,
 array(select d.id from deal d where d.renews_lease_id=v.lease_id order by d.id) as renewals
 from current_lease v join property p on p.id=v.property_id join lease_option o on o.lease_version_id=v.id
 left join lease_version old on old.lease_id=v.lease_id and old.version=v.version-1
 left join lease_option prior on prior.lease_version_id=old.id and prior.number=o.number
 where ${pick ? sql`v.expiration_on >= (${now}::timestamptz at time zone 'America/Chicago')::date` : sql`v.lease_id=any(${ids}::uuid[])`}
 order by o.notice_on,v.lease_id,o.number ${pick ? sql`limit 80` : sql``}`.execute(
		tx,
	);
	const day = (on: string) => shortDay(on, activityDay(now));
	return rows.map((r) => ({
		choice: {
			kind: "lease",
			key: `lease:${r.id}:${r.number}:${r.kind}`,
			title: r.address,
			source: `Version ${r.version} · ${r.kind.replace("_", " ")} option ${r.number}`,
			scope: [
				r.party_id,
				r.id,
				...(r.deal_id ? [r.deal_id] : []),
				...r.renewals,
			],
			href: "/clients?record=" + r.party_id,
		},
		stamp: r,
		prepare: () => {
			const previous =
				r.prior_kind === r.kind && r.previous !== r.notice ? r.previous : null;
			const caution = r.renewals.length
				? " A renewal deal exists. Check its status."
				: r.version > 1 && !r.previous
					? " Check the option against earlier versions."
					: "";
			return finding(
				"verify",
				"Possible notice date · " +
					day(r.notice) +
					"." +
					(previous ? " Previous version · " + day(previous) + "." : "") +
					caution +
					" Verify the signed clause and amendments. " +
					r.terms.slice(0, 360),
				"Please confirm the controlling notice clause for option " +
					r.number +
					" and share any amendments.",
				previous ? dateComparison("Notice date", previous, r.notice) : null,
			);
		},
	}));
}

async function decisionSources(tx: Tx, now: string, owner?: string) {
	const id =
		owner ??
		(await tx.selectNoFrom(ACTING_USER.as("id")).executeTakeFirstOrThrow()).id;
	return id ? nudgeSources(tx, id, now) : [];
}

function decisionEvidence(
	sources: Awaited<ReturnType<typeof nudgeSources>>,
	now: string,
	keys?: string[],
): Evidence[] {
	return sources.flatMap((s) => {
		if (s.source.kind === "thread" || (keys && !keys.includes(s.target)))
			return [];
		const proposed =
			s.source.kind === "deadline" && s.source.status === "proposed";
		const summary = [
			nudgeReason(s),
			shownLabel(s),
			shortDay(s.due_on, activityDay(now)),
		]
			.filter(Boolean)
			.join(" · ");
		return [
			{
				choice: {
					kind: s.source.kind,
					key: s.target,
					basis: s.digest,
					title: s.name,
					source: summary,
					scope:
						s.source.kind === "deadline"
							? [s.deal_id, s.source.date_id]
							: [s.deal_id],
					href: "/deals?deal=" + s.deal_id,
				},
				stamp: s.digest,
				prepare: () =>
					proposed || s.blocked || s.newer_file || s.competing
						? finding("verify", summary)
						: s.deferred
							? finding("waiting", summary)
							: finding(
									"ready",
									summary,
									"Review the next step for " + s.name + ".",
								),
			},
		];
	});
}

async function evidence(
	tx: Tx,
	now: string,
	keys?: string[],
	decisions = false,
	owner?: string,
	retired: ReadonlySet<string> = new Set(),
) {
	const wants = (kind: string, among = keys) =>
		!among || among.some((key) => key.startsWith(`${kind}:`));
	const needsDecisions = keys
		? wants("stalled") || wants("deadline") || (decisions && wants("thread"))
		: decisions;
	const sources = needsDecisions ? await decisionSources(tx, now, owner) : [];
	const live = keys?.filter(
		(key) =>
			!retired.has(key) ||
			sources.some((s) => s.target === key && s.conversation),
	);
	const mail = wants("thread", live)
		? await threads(tx, now, live ?? [], !keys)
		: [];
	if (decisions) {
		for (const { choice } of mail) {
			const source = sources.find((s) => s.target === choice.key);
			if (source?.conversation) choice.basis = source.digest;
		}
	}
	return [
		...decisionEvidence(sources, now, keys),
		...(wants("meeting") ? await meetings(tx, now, keys) : []),
		...mail,
		...(wants("lease") ? await leases(tx, now, keys ?? [], !keys) : []),
	];
}
export async function watchChoices(tx: Tx, now: string, decisions = false) {
	return (await evidence(tx, now, undefined, decisions)).map(
		(item) => item.choice,
	);
}

async function lockRows(
	tx: Tx,
	sweep: boolean,
	decisions = false,
	readOnly = false,
) {
	const latest = decisions
		? sql`or id in (
		select distinct on (target) id from doc_watch
		where owner_user_id=${ACTING_USER} and target ~ '^(stalled|deadline|thread):'
		order by target,ended,checked_at desc nulls last,id desc
	)`
		: sql``;
	const { rows } =
		await sql<Row>`select id,owner_user_id owner,settings,version,paused,ended,doc_only,
 case when target like 'stalled:%' or target like 'deadline:%' then
 case when exists(select from deal d where d.id::text=split_part(target,':',2) and d.owner_user_id=doc_watch.owner_user_id) then note end
 when target like 'thread:%' then
 case when exists(select from email_mailbox m where m.user_id=doc_watch.owner_user_id and m.activity_id::text=substr(target,8)) then note end
 else note end note,
 note_revision,revision,history,
 to_jsonb(checked_at)#>>'{}' checked,to_jsonb(snoozed_until)#>>'{}' snoozed
 from doc_watch where doc_watch.is_account_partner and owner_user_id=${ACTING_USER} and
 ${sweep ? sql`not paused and not ended` : sql`(not ended or note is not null ${latest})`}
 order by ended,id ${readOnly ? sql`` : sql`for update`}`.execute(tx);
	return rows;
}

type EvidenceRow = Pick<
	Row,
	| "id"
	| "settings"
	| "version"
	| "paused"
	| "ended"
	| "doc_only"
	| "revision"
	| "snoozed"
>;
function watchFinding(r: EvidenceRow, e: Evidence | undefined) {
	const result = r.ended
		? finding("ended", "Watch ended. Private notes are kept.")
		: r.paused
			? finding("paused", "Checking is paused.")
			: (e?.prepare(r.settings) ??
				finding(
					"unavailable",
					"Source unavailable or outside the watch window. Recheck the record.",
				));
	const revision = createHash("sha256")
		.update(JSON.stringify([result.state, e?.stamp]))
		.digest("hex");
	return { result, revision };
}

export async function lockHomeWatches(tx: Tx) {
	await lockOwner(tx);
	await lockRows(tx, false);
}

export async function homeWatchEvidence(
	tx: Tx,
	now: string,
	ids: string[],
	keys: string[],
) {
	const { rows } =
		await sql<EvidenceRow>`select id,settings,version,paused,ended,doc_only,revision,
 to_jsonb(snoozed_until)#>>'{}' snoozed
 from doc_watch where owner_user_id=${ACTING_USER} and is_account_partner and not ended
 and (id=any(${ids}::uuid[]) or target=any(${keys}::text[]))
 order by id limit ${ids.length + keys.length}`.execute(tx);
	const sources = await evidence(
		tx,
		now,
		rows.filter((r) => !r.paused).map((r) => r.settings.key),
		true,
	);
	const byKey = new Map(sources.map((e) => [e.choice.key, e]));
	return rows.map((r) => {
		const key = r.settings.key;
		const source = r.paused ? undefined : byKey.get(key);
		const { result, revision } = watchFinding(r, source);
		return {
			id: r.id,
			key,
			version: r.version,
			revision,
			stored: r.revision,
			state: result.state,
			summary: result.summary,
			choice: source?.choice ?? null,
			docOnly: r.doc_only,
			snoozed:
				r.snoozed && Date.parse(r.snoozed) > Date.parse(now) ? r.snoozed : null,
		};
	});
}

async function refresh(
	tx: Tx,
	r: Row,
	e: Evidence | undefined,
	now: string,
	readOnly = false,
): Promise<Item> {
	const { result, revision } = watchFinding(r, e);
	const changed = revision !== r.revision;
	const history = changed
		? [{ at: now, state: result.state }, ...r.history].slice(0, 12)
		: r.history;
	if (
		changed ||
		(!r.paused &&
			!r.ended &&
			(!r.checked || Date.parse(now) - Date.parse(r.checked) >= 60000))
	) {
		if (!readOnly) {
			await sql`update doc_watch set checked_at=${now},revision=${revision},history=${JSON.stringify(history)}::jsonb,
 version=version+${changed ? 1 : 0} where id=${r.id} and owner_user_id=${ACTING_USER}`.execute(
				tx,
			);
		}
		r.checked = now;
	}
	return {
		...result,
		id: r.id,
		choice: e?.choice ?? null,
		version: r.version + Number(changed),
		history,
		checked: r.checked,
		docOnly: r.doc_only,
		snoozed:
			r.snoozed && Date.parse(r.snoozed) > Date.parse(now) ? r.snoozed : null,
		note: r.note,
		stale: !r.ended && !!r.note && r.note_revision !== revision,
	};
}

export async function readWatches(
	tx: Tx,
	now: string,
	sweep = false,
	decisions = false,
	readOnly = false,
) {
	const rows = (await lockRows(tx, sweep, decisions, readOnly)).filter(
		(r) => sweep || decisions || !/^(stalled|deadline):/.test(r.settings.key),
	);
	const decision = (r: Row) =>
		decisions && /^(stalled|deadline|thread):/.test(r.settings.key);
	const checked = rows.filter((r) => (!r.paused && !r.ended) || decision(r));
	const keys = checked.map((r) => r.settings.key);
	// An ended decision watch without a note shows only while its nudge is live.
	const retired = new Set(
		keys.filter((key) =>
			checked.every((r) => r.settings.key !== key || (r.ended && !r.note)),
		),
	);
	const sources = await evidence(
		tx,
		now,
		keys,
		decisions,
		rows[0]?.owner,
		retired,
	);
	const items: Item[] = [];
	for (const r of rows) {
		const source = sources.find((e) => e.choice.key === r.settings.key);
		if (decisions && r.ended && !r.note && !source?.choice.basis) continue;
		// A paused or ended watch has the same revision in both views.
		const item = await refresh(
			tx,
			r,
			decision(r) && (r.paused || r.ended) ? undefined : source,
			now,
			readOnly,
		);
		if (decision(r) && !source) {
			items.push({
				...item,
				...finding("unavailable", "Source unavailable."),
				note: null,
				stale: false,
			});
			continue;
		}
		if (source?.choice.basis) item.choice = source.choice;
		items.push(item);
	}
	return items;
}

async function lockOwner(tx: Tx) {
	await sql`select pg_advisory_xact_lock(hashtextextended('doc_watch:'||${ACTING_USER}::text,0))`.execute(
		tx,
	);
}
async function createWatch(tx: Tx, c: Settings, now: string) {
	const candidate = (
		await watchChoices(tx, now, /^(stalled|deadline):/.test(c.key))
	).find((item) => item.key === c.key);
	if (!candidate) return false;
	if (candidate.kind === "thread" && (!c.detail || !c.due)) return false;
	if ((c.area === undefined) !== (c.target === undefined)) return false;
	return !!(await insertWatch(tx, c));
}
async function insertWatch(tx: Tx, c: Settings) {
	await lockOwner(tx);
	const { rows } = await sql<{
		id: string;
		version: number;
	}>`insert into doc_watch(owner_user_id,target,settings,doc_only)
 select ${ACTING_USER},${c.key},${JSON.stringify(c)}::jsonb,${c.docOnly ?? false}
 where (select count(*) from doc_watch where doc_watch.is_account_partner and owner_user_id=${ACTING_USER} and not ended)<30
 on conflict do nothing returning id,version`.execute(tx);
	return rows[0];
}
export async function changeWatch(tx: Tx, input: unknown, now: string) {
	const parsed = z.union([create, update]).safeParse(input);
	if (!parsed.success) return false;
	const c = parsed.data;
	if (c.action === "create") return createWatch(tx, c, now);
	const r = (await lockRows(tx, false)).find((row) => row.id === c.id);
	if (!r || r.ended || r.version !== c.version) return false;
	if (c.action === "save") {
		if (!c.text || r.paused) return false;
		const e = (await evidence(tx, now, [r.settings.key])).find(
			(item) => item.choice.key === r.settings.key,
		);
		const item = await refresh(tx, r, e, now);
		const recap = item.state === "outcome";
		if (item.version !== c.version || (!item.draft && !recap)) return false;
		await sql`update doc_watch set ended=${recap},note=${c.text},note_revision=revision,version=version+1 where id=${r.id} and owner_user_id=${ACTING_USER}`.execute(
			tx,
		);
		return true;
	}
	const paused = c.action === "pause" || (c.action !== "resume" && r.paused);
	const snooze =
		c.action === "snooze"
			? new Date(Date.parse(now) + 3600000).toISOString()
			: c.action === "delivery"
				? r.snoozed
				: null;
	await sql`update doc_watch set paused=${paused},ended=${c.action === "end"},snoozed_until=${snooze},
 doc_only=${c.action === "delivery" ? !r.doc_only : r.doc_only},version=version+1
 where id=${r.id} and owner_user_id=${ACTING_USER}`.execute(tx);
	return true;
}

export async function changeDecisionWatch(
	tx: Tx,
	command: DecisionWatchCommand,
	now: string,
) {
	await lockOwner(tx);
	const { target, action, watch } = command;
	const owner = await tx
		.selectNoFrom(ACTING_USER.as("id"))
		.executeTakeFirstOrThrow();
	await lockRows(tx, false);
	const {
		rows: [prior],
	} = await sql<{
		id: string;
		version: number;
		ended: boolean;
	}>`select id,version,ended from doc_watch
 where owner_user_id=${ACTING_USER} and target=${target} order by ended,checked_at desc nulls last,id desc limit 1 for update`.execute(
		tx,
	);
	const source = (await nudgeSources(tx, owner.id, now)).find(
		(s) => s.target === target,
	);
	if (!source) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (source.digest !== command.basis) return false;
	if (prior && !prior.ended) {
		if (
			prior.id !== watch?.id ||
			prior.version !== watch.version ||
			action === "create"
		)
			return false;
		return changeWatch(tx, { ...watch, action }, now);
	}
	if (watch || (prior && action !== "create")) return false;
	const settings: Settings = { action: "create", key: target };
	if (source.source.kind === "thread") {
		if (!source.conversation) return false;
		settings.detail = (
			source.source.request.trim() ||
			source.label ||
			"the request"
		).slice(0, 160);
		settings.due = new Date(source.due_at).toISOString();
	}
	const created = await insertWatch(tx, settings);
	if (!created) return false;
	if (
		action !== "create" &&
		!(await changeWatch(tx, { action, ...created }, now))
	)
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	return true;
}
