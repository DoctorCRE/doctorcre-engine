import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { HomeDocBinding } from "../shared/home-doc-note.ts";
import { Refusal } from "./answer.ts";
import { nudgeSources } from "./deals/nudge.ts";
import { saveDocNote } from "./doc-record-save.ts";
import {
	changeDecisionWatch,
	changeWatch,
	homeWatchEvidence,
	lockHomeWatches,
} from "./doc-watches.ts";
import { lockHomeDocSource, readHomeDocSources } from "./home-doc-source.ts";
import { mailFilingKinds } from "./home-inbox-review.ts";
import { saveMark } from "./home-marks.ts";
import type { DB } from "./next-database.d.ts";
import { changeStep } from "./next-steps.ts";
import { activityDay, daysUntil } from "./plain-activity.ts";
import { dismissHomeProposal } from "./proposals.ts";
import { SaveRefusal, sortedHash } from "./save.ts";

type Tx = Transaction<DB>;
type Source = Awaited<ReturnType<typeof lockHomeDocSource>>;
const passage = z
	.string()
	.min(1)
	.refine((s) => s === s.trim() && !s.includes("\0"));
const instant = z.iso.datetime({ offset: true });
const homeDocAction = z.discriminatedUnion("kind", [
	z
		.strictObject({
			kind: z.literal("step"),
			what: passage.optional(),
			due_on: z.iso.date().optional(),
			hold_until: z.iso.date().optional(),
		})
		.refine((a) => a.what || a.due_on || a.hold_until),
	z.strictObject({ kind: z.literal("reframe"), what: passage }),
	z.strictObject({ kind: z.literal("dismiss") }),
	z.strictObject({ kind: z.literal("defer"), until: instant }),
	z.strictObject({
		kind: z.literal("watch"),
		detail: passage.max(160),
		due: instant,
	}),
	z.strictObject({ kind: z.literal("pause") }),
	z.strictObject({ kind: z.literal("note"), text: passage }),
	z.strictObject({ kind: z.literal("context"), text: passage }),
]);
type Action = z.infer<typeof homeDocAction>;
function refuse(): never {
	throw new SaveRefusal(new Refusal(422, "invalid_field_value"));
}
function changed(): never {
	throw new SaveRefusal(new Refusal(409, "version_conflict"));
}

function statedDay(words: string, day: string, now: string) {
	if (words.includes(day)) return true;
	const delta = daysUntil(activityDay(now), day);
	if (
		(delta === 0 && /\btoday\b/i.test(words)) ||
		(delta === 1 && /\btomorrow\b/i.test(words))
	)
		return true;
	const weekday = new Intl.DateTimeFormat("en-US", {
		weekday: "long",
		timeZone: "UTC",
	}).format(new Date(day));
	return (
		delta > 0 &&
		delta <= 7 &&
		words.toLowerCase().includes(weekday.toLowerCase())
	);
}
function statedTime(words: string, stamp: string, now: string) {
	if (Date.parse(stamp) <= Date.parse(now)) return false;
	if (words.includes(stamp)) return true;
	const date = new Date(stamp);
	const time = new Intl.DateTimeFormat("en-US", {
		timeZone: "America/Chicago",
		hour: "numeric",
		minute: "2-digit",
	})
		.format(date)
		.toLowerCase()
		.replace(/\s/g, "");
	return (
		date.getUTCSeconds() === 0 &&
		date.getUTCMilliseconds() === 0 &&
		statedDay(words, activityDay(stamp), now) &&
		words
			.toLowerCase()
			.match(/\b(?:1[0-2]|[1-9])(?::[0-5]\d)?\s*[ap]m\b/g)
			?.some(
				(t) =>
					t.replace(/\s/g, "").replace(":00", "") === time.replace(":00", ""),
			)
	);
}
function statedNote(
	words: string,
	text: string,
	subject: HomeDocBinding["subject"],
) {
	const request =
		/^(?:add|save|record|log|write|post)\s+(?:(?:this|a|the)\s+)?(?:(deal|client|lead)\s+)?note(?: to (?:this |the )?(deal|client|lead))?\s*[:,-]?\s+/i.exec(
			words,
		);
	if (!request || !subject) return false;
	const kind = request[1] ?? request[2];
	if (kind && kind.toLowerCase() !== subject.kind) return false;
	const passage = words
		.slice(request[0].length)
		.trim()
		.replace(
			/(?<=[.!?"”])\s+keep (?:my|the) (?:reasoning|rationale|context) private[.!]?$/i,
			"",
		);
	const quoted = /^(?:"([^"]+)"|“([^”]+)”)[.!]?$/.exec(passage);
	const shared = quoted ? (quoted[1] ?? quoted[2]) : passage;
	if (shared !== text) return false;
	if (
		!quoted &&
		/["“”\n,;:()—]|[.!?]\s|\b(?:and|but|then|while|yet)\b/i.test(shared)
	)
		return false;
	const normalized = shared.replace(/\s+/g, " ");
	return !(
		/\b(?:to yourself|between us|for (?:you|me|your eyes only|doc)|doc[- ]only|off the record|internal only)\b/i.test(
			normalized,
		) ||
		/\b(?:keep\b.*\bprivate|private (?:note|to|context)|privately|confidential)\b/i.test(
			normalized,
		)
	);
}
function statedWording(direct: string, what: string) {
	const request =
		/^(?:change|edit|rename|rewrite|set|update|reframe|revise)\s*(?:(?:(?:the|my|this)\s+)?(?:next\s+)?(?:step|task|suggestion|wording|title)\s*)?(?:to\s+|as\s+|:\s*)["“]?/i.exec(
			direct,
		);
	if (!request) return false;
	const wording = direct.slice(request[0].length);
	return (
		wording.startsWith(what) &&
		/^(?:$|["”.,;!]|\s+(?:and\s+)?(?:hold|park|pause|wait|snooze|due|deadline|by)\b)/i.test(
			wording.slice(what.length),
		)
	);
}
function instructed(
	a: Action,
	lines: string[],
	now: string,
	subject: HomeDocBinding["subject"],
) {
	const words = lines.map((s) => s.trim()).join("\n");
	if (
		!words ||
		/^\s*(?:>|["“']|from:|on .*wrote:|.*\bwrote:|--+)|\b(?:send|email|text|(?:hold|park|pause) (?:this |the )?deal|message|publish|approve|accept|delete|complete|assign|forward|maybe|perhaps|or|unless|if|not|don['’]t|never|cancel)\b|\?/im.test(
			words,
		)
	)
		return false;
	const direct = words.replace(/^(?:please\s+)?(?:doc,?\s+)?/i, "");
	switch (a.kind) {
		case "step": {
			const edit =
				/^(?:set|make|change|edit|update|move|reschedule) (?:(?:the|this) )?(?:(?:step|task|it) )?/i;
			const clauses = direct
				.replace(/"[^"]*"|“[^”]*”/g, '""')
				.split(/[.,;!\n]|\b(?:and|but|then)\b/i)
				.map((clause) => clause.trim().replace(/\s+/g, " "));
			const due =
				/^(?:due(?: date)?|deadline|by):? (?:(?:to|for|on|by|is) )?([\w-]+)$/i;
			const hold =
				/^(?:hold|park|pause|wait|snooze) (?:(?:it|this|the step) )?(?:until )?([\w-]+)$/i;
			const matchesDay = (marker: RegExp, day: string) => {
				const first = clauses[0] ?? "";
				if (!edit.test(first) && !due.test(first) && !hold.test(first))
					return false;
				const dates = clauses.flatMap(
					(clause) => marker.exec(clause.replace(edit, ""))?.[1] ?? [],
				);
				return dates.length === 1 && statedDay(dates[0] ?? "", day, now);
			};
			return (
				(!a.what || statedWording(direct, a.what)) &&
				(!a.due_on || matchesDay(due, a.due_on)) &&
				(!a.hold_until ||
					(a.hold_until > activityDay(now) && matchesDay(hold, a.hold_until)))
			);
		}
		case "reframe":
			return statedWording(direct, a.what);
		case "dismiss":
			return /^(?:dismiss|decline|drop|reject)\b/i.test(direct);
		case "pause":
			return /^(?:pause|stop)\b/i.test(direct);
		case "watch":
			return (
				/^watch\b/i.test(direct) &&
				words.includes(a.detail) &&
				statedTime(words, a.due, now)
			);
		case "defer":
			return (
				/^(?:snooze|defer|remind|hold|wait|postpone)\b/i.test(direct) &&
				statedTime(words, a.until, now)
			);
		case "note":
			return statedNote(direct, a.text, subject);
		case "context":
			return (
				/^(?:remember|context|keep|use|consider|note)\b/i.test(direct) &&
				words.includes(a.text)
			);
	}
}

async function checkDecisionWatch(
	tx: Tx,
	decision: NonNullable<Source["decision"]>,
	owner: string,
	a: Extract<Action, { kind: "watch" }>,
	now: string,
) {
	const source = (await nudgeSources(tx, owner, now, decision.deal_id)).find(
		(n) => n.target === decision.target,
	);
	if (!source) return changed();
	const detail =
		source.source.kind === "thread"
			? (source.source.request.trim() || source.label || "the request").slice(
					0,
					160,
				)
			: source.label;
	if (a.detail !== detail || Date.parse(a.due) !== Date.parse(source.due_at))
		return refuse();
}
async function saveDecisionWatch(
	tx: Tx,
	s: Source,
	a: Extract<Action, { kind: "watch" | "pause" }>,
	turn: string,
	now: string,
) {
	const { decision, watch } = s;
	if (!decision) return refuse();
	if (a.kind === "watch")
		await checkDecisionWatch(tx, decision, s.owner, a, now);
	if (
		!(await changeDecisionWatch(
			tx,
			{
				action: a.kind === "pause" ? "pause" : "create",
				idempotency_key: turn,
				target: decision.target,
				basis: decision.digest,
				watch: watch ? { id: watch.id, version: watch.version } : null,
			},
			now,
		))
	)
		return changed();

	return decision.target;
}
async function watchAction(
	tx: Tx,
	s: Source,
	a: Extract<Action, { kind: "watch" | "pause" }>,
	turn: string,
	now: string,
) {
	const { decision, watch, binding } = s;
	if (a.kind === "pause" && (!watch || watch.state === "paused"))
		return refuse();

	let key: string;
	if (decision) {
		key = await saveDecisionWatch(tx, s, a, turn, now);
	} else if (a.kind === "pause" && watch) {
		key = watch.key;
		if (
			!(await changeWatch(
				tx,
				{ action: "pause", id: watch.id, version: watch.version },
				now,
			))
		)
			return changed();
	} else if (
		a.kind === "watch" &&
		binding.activity_id &&
		binding.thread_id &&
		binding.target.kind !== "watch"
	) {
		key = `thread:${binding.activity_id}`;
		await lockHomeWatches(tx);
		if (
			!(await changeWatch(
				tx,
				{
					action: "create",
					key,
					detail: a.detail,
					due: new Date(a.due).toISOString(),
				},
				now,
			))
		)
			return changed();
	} else return refuse();
	const [result] = await homeWatchEvidence(tx, now, [], [key]);
	if (!result) return changed();
	return result;
}

async function editStep(
	tx: Tx,
	s: Source,
	action: Extract<Action, { kind: "step" }>,
	turn_id: string,
	now: string,
) {
	const { target, version } = s.binding;
	if (target.kind !== "step") return refuse();
	const { what, due_on, hold_until } = action;
	await changeStep(
		tx,
		{
			...(what && { what }),
			...(due_on && { due_on }),
			...(hold_until && { hold_until }),
			idempotency_key: turn_id,
			next_step_id: s.id,
			strict_version: true,
			require_open: true,
			seen_change_id: Number(target.base_version.split(":")[0]),
		},
		{ user: s.slug },
	);
	const [post] = await readHomeDocSources(tx, [target], now, true);
	if (!post || post.binding.version === version) return changed();
	let returns_at: string | null = null;
	if (action.hold_until) {
		const {
			rows: [r],
		} = await sql<{
			at: string;
		}>`select to_jsonb(${action.hold_until}::timestamp at time zone 'America/Chicago')#>>'{}' as at`.execute(
			tx,
		);
		returns_at = r?.at ?? null;
	}

	return {
		target: post.binding.target,
		version: post.binding.version,
		returns_at,
	};
}

async function defer(
	tx: Tx,
	s: Source,
	action: Extract<Action, { kind: "defer" }>,
	turn_id: string,
	now: string,
) {
	const { target, version } = s.binding;
	if (target.kind === "watch" || target.kind === "reply_draft") return refuse();
	const returns_at = action.until;
	if (s.mark && "item_id" in target) {
		const result = await saveMark(tx, {
			idempotency_key: turn_id,
			item_id: target.item_id,
			base_version: target.base_version,
			item_kind: s.mark,
			id: s.id,
			change: {
				kind: "mark",
				mark: { disposition: "snoozed", snoozed_until: action.until },
			},
		});
		if (!result.base_version) return changed();
		const saved = { ...target, base_version: result.base_version };
		const [post] = await readHomeDocSources(tx, [saved], now, true);
		if (!post) return changed();
		return { target: saved, version: post.binding.version, returns_at };
	}

	return { target, version, returns_at };
}

async function dismiss(tx: Tx, s: Source, turn_id: string) {
	const { target, version } = s.binding;

	if (target.kind !== "proposal" || !s.proposal) return refuse();
	const filing = mailFilingKinds.includes(s.proposal);
	if (filing && !target.activity_id) return refuse();
	const result = await dismissHomeProposal(
		tx,
		s.id,
		turn_id,
		filing ? (target.activity_id ?? undefined) : undefined,
	);
	if (result.status !== "dismissed") return changed();
	return sortedHash({
		version,
		status: result.status,
		decided_at: result.decided_at,
	});
}
export async function applyHomeDocAction(
	tx: Tx,
	binding: HomeDocBinding,
	input: {
		turn_id: string;
		instructions: string[];
		action: unknown;
		now: string;
	},
) {
	const { turn_id, instructions, now } = input;
	const parsed = homeDocAction.safeParse(input.action);
	if (
		!parsed.success ||
		!instructed(parsed.data, instructions, now, binding.subject)
	)
		return refuse();
	const action = parsed.data;
	const s = await lockHomeDocSource(tx, binding, now);
	const { target, subject } = s.binding;
	let result_id = s.id,
		version = s.binding.version,
		saved = target;

	switch (action.kind) {
		case "step":
			return {
				action,
				result_id,
				...(await editStep(tx, s, action, turn_id, now)),
			};
		case "reframe":
			if (s.proposal !== "next_step") return refuse();
			break;
		case "defer":
			return {
				action,
				result_id,
				...(await defer(tx, s, action, turn_id, now)),
			};
		case "dismiss":
			version = await dismiss(tx, s, turn_id);
			break;
		case "watch":
		case "pause": {
			const w = await watchAction(tx, s, action, turn_id, now);
			result_id = w.id;
			if (target.kind === "watch") saved = { ...target, version: w.version };
			const [post] = await readHomeDocSources(tx, [saved], now);
			saved = post?.binding.target ?? saved;
			version =
				post?.binding.version ??
				sortedHash({
					version,
					watch: w.id,
					revision: w.revision,
					watch_version: w.version,
				});
			break;
		}
		case "note": {
			if (
				!subject ||
				!(
					subject.kind === "deal" ||
					subject.kind === "lead" ||
					subject.kind === "client"
				)
			)
				return refuse();
			result_id = await saveDocNote(
				tx,
				{ kind: subject.kind, id: subject.id },
				action.text,
				turn_id,
			);
			break;
		}
		case "context":
			break;
	}
	return { action, target: saved, result_id, version, returns_at: null };
}
