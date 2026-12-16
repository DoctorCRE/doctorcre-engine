import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type HomeDocBinding,
	isVendorFocusTarget,
} from "../shared/home-doc-note.ts";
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
import { activityDay } from "./plain-activity.ts";
import { dismissHomeProposal } from "./proposals.ts";
import { SaveRefusal, sortedHash } from "./save.ts";

type Tx = Transaction<DB>;
type Source = Awaited<ReturnType<typeof lockHomeDocSource>>;
const passage = z
	.string()
	.min(1)
	.refine((s) => s === s.trim() && !s.includes("\0"));
const instant = z.iso.datetime({ offset: true });
export const homeDocAction = z.discriminatedUnion("kind", [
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

const quotedMail = /^\s*(?:>|["“']|from:|.*\bwrote:|--+)/im;
const gatedAction =
	/\b(?:send|email|text|message|forward|schedule\s+(?:(?:the|this|that|a|an|my|our)\s+)?(?:reply|outreach|draft|call)|publish|approve|accept|delete|complete|assign|reassign|cancel|file\s+to|(?:close|hold|park|pause)\s+(?:(?:this|the)\s+)?deal)\b/i;
const dismissSuggestion =
	/\b(?:not a fit|dismiss|never show|permanently (?:remove|hide)|(?:remove|hide).*permanently)\b/i;
const delayRequest =
	/^(?:(?:actually|instead),?\s+)?(?:please\s+)?(?:defer|snooze|postpone|hold|wait|delay|put (?:it|this) off|push (?:back|(?:it|this) back)|remind me|bring (?:it|this) back|come back|later)\b(?:\s+(?:it|this|the)\b(?:\s+(?:suggestion|meeting|introduction|intro|pair|card)\b)?)?/i;
const delayTime = /^\s+(?:until|at|to)\s+(.+)$/i;
const delayWithdrawal =
	/\b(?:no|not|never|don['’]t|withdraw|skip|scratch that|forget (?:it|that)|leave (?:it|this) (?:alone|as is))\b/i;
const returnReply = /^(?:until|at)\s+/i;

function returnClauses(instruction: string) {
	return instruction
		.split(/(?<=[.!?])\s+|\n+/)
		.map((s) => s.trim().replace(/[.!?]$/, ""));
}

function requestedReturn(instructions: string[]) {
	const latest = instructions.at(-1);
	if (!latest || delayWithdrawal.test(latest)) return null;
	const clauses = returnClauses(latest);
	const delay = clauses.findLast((clause) => delayRequest.test(clause));
	let requested = delay?.replace(delayRequest, "").match(delayTime)?.[1];
	if (!delay && clauses.length === 1) {
		const prior = instructions
			.slice(0, -1)
			.findLast(
				(turn) =>
					delayWithdrawal.test(turn) ||
					returnClauses(turn).some((clause) => delayRequest.test(clause)),
			);
		if (prior && !delayWithdrawal.test(prior))
			requested = clauses[0]?.replace(returnReply, "");
	}
	const parsed = instant.safeParse(requested);
	return parsed.success ? Date.parse(parsed.data) : null;
}

function instructed(action: Action, instructions: string[], now: string) {
	const words = instructions.join("\n").trim();
	if (!words || quotedMail.test(words) || gatedAction.test(words)) return false;
	const excerpt = (text: string) =>
		instructions.some((line) => line.includes(text));
	switch (action.kind) {
		case "step":
			return (
				(!action.what || excerpt(action.what)) &&
				(!action.hold_until || action.hold_until > activityDay(now))
			);
		case "reframe":
			return excerpt(action.what);
		case "watch":
			return excerpt(action.detail) && Date.parse(action.due) > Date.parse(now);
		case "defer":
			return Date.parse(action.until) > Date.parse(now);
		case "note":
		case "context":
			return excerpt(action.text);
		case "dismiss":
		case "pause":
			return true;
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
	if (!parsed.success || !instructed(parsed.data, instructions, now))
		return refuse();
	const action = parsed.data;
	if (isVendorFocusTarget(binding.target)) {
		const words = instructions.join("\n");
		if (
			dismissSuggestion.test(words) ||
			(action.kind !== "context" && action.kind !== "defer") ||
			(action.kind === "defer" &&
				requestedReturn(instructions) !== Date.parse(action.until))
		)
			return refuse();
	}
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
