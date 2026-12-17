import { z } from "zod";
import { PARTNERS } from "./directory.ts";
import { weeklyFact } from "./weekly-update.ts";

const key = z.uuid();
const revision = z.int().positive();
const offset = z.int().nonnegative();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

// The drawing's limits: 2 GiB per media source and 2 MiB of text, as in SQL.
const mediaBytes = 2 * 1024 ** 3;
const textBytes = 2 * 1024 ** 2;

const sourceKind = z.enum(["recording", "media", "text"]);

// What a claimed extraction may read: only its own sealed input.
export const weeklyCallSource = z
	.strictObject({
		call_id: z.uuid(),
		input_id: z.uuid(),
		source_kind: sourceKind,
		byte_count: z.int().positive(),
		sha256,
		expires_at: z.iso.datetime({ offset: true }),
	})
	.refine(
		({ source_kind, byte_count }) =>
			byte_count <= (source_kind === "text" ? textBytes : mediaBytes),
	);

const span = z.strictObject({
	start: offset,
	end: z.int().positive(),
	deal_id: z.uuid().nullable(),
});

// One bounded chunk of timed text with Doc's attribution suggestions as offsets only.
export const weeklySegment = z
	.strictObject({
		start_offset: offset,
		text: z
			.string()
			.min(1)
			.max(64 * 1024)
			.refine((value) => !value.includes("\0")),
		time: z
			.strictObject({ start_ms: offset, end_ms: z.int().positive() })
			.refine(({ start_ms, end_ms }) => start_ms < end_ms)
			.nullable(),
		spans: z.array(span).max(256),
	})
	.refine(({ start_offset, text, spans }) =>
		spans.every(
			({ start, end }, index) =>
				start >= (spans[index - 1]?.end ?? start_offset) &&
				start < end &&
				end <= start_offset + text.length,
		),
	);

// A finished extraction retires its work without a generic proposal, reply or ready email.
export const weeklyCallFinish = z.discriminatedUnion("outcome", [
	z.strictObject({
		outcome: z.literal("extracted"),
		source_version: z.string().regex(/\S/),
		segment_count: offset,
	}),
	z.strictObject({
		outcome: z.literal("failed"),
		source_version: z.string().regex(/\S/),
		failure: z.enum([
			"unsupported_codec",
			"no_speech",
			"model_unavailable",
			"timeout",
			"missing_audio",
		]),
	}),
]);

const decided = { idempotency_key: key, revision };
export const weeklyExcerptDecision = z.discriminatedUnion("decision", [
	z.strictObject({
		...decided,
		decision: z.literal("confirm"),
		deal_id: z.uuid(),
	}),
	z.strictObject({
		...decided,
		decision: z.literal("correct"),
		deal_id: z.uuid(),
	}),
	z.strictObject({
		...decided,
		decision: z.literal("split"),
		at: z.int().positive(),
	}),
	z.strictObject({ ...decided, decision: z.literal("exclude") }),
]);

const partner = z.enum(PARTNERS);
const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });

const callNote = z.strictObject({
	id: z.uuid(),
	by: partner.nullable(),
	at: instant,
	text: z.string(),
});

const rosterDeal = z.strictObject({
	id: z.uuid(),
	name: z.string().min(1),
	owner: partner.nullable(),
	phase: z.string().min(1),
	scope: z.enum(["local", "national_account"]),
	account_name: z.string().nullable(),
	// A deal that left the board stays listed but takes no attribution or new mail.
	active: z.boolean(),
	next_step: z.string().nullable(),
	due_on: day.nullable(),
	notes: z.array(callNote),
	evidence_revision: revision,
});

export const weeklyInputProgress = z.enum([
	"recording",
	"uploading",
	"incomplete",
	"waiting_for_mac",
	"transcribing",
	"attributing",
	"ready",
	"needs_help",
	"excluded",
	"discarded",
]);

const callInput = z.strictObject({
	id: z.uuid(),
	source_kind: sourceKind,
	status: z.enum(["open", "incomplete", "sealed", "excluded", "discarded"]),
	progress: weeklyInputProgress,
	consented_by: partner,
	expires_at: instant,
	failure: z.string().nullable(),
});

const excerpt = z.strictObject({
	id: z.uuid(),
	input_id: z.uuid(),
	start_offset: offset,
	end_offset: z.int().positive(),
	start_ms: offset.nullable(),
	end_ms: z.int().positive().nullable(),
	// Null once the unconfirmed source expires.
	text: z.string().min(1).nullable(),
	status: z.enum(["proposed", "unassigned", "filed", "excluded"]),
	proposed_deal_id: z.uuid().nullable(),
	deal_id: z.uuid().nullable(),
	decided_by: partner.nullable(),
	revision,
});

export const weeklyCopyState = z.enum([
	"gathering",
	"writing",
	"review",
	"skipped",
	"held",
	"queued",
	"stopped",
	"pending",
	"sent",
	"failed",
]);

const copy = z.strictObject({
	update_id: z.uuid(),
	audience: z.enum(["client", "vendor"]),
	role: z.string().min(1),
	recipient_name: z.string().min(1),
	address: z.string().min(1),
	turn_id: z.uuid().nullable(),
	conversation_id: z.uuid().nullable(),
	state: weeklyCopyState,
	revision,
});

const coverage = z.strictObject({
	deal_id: z.uuid(),
	status: z.enum(["pending", "ready", "quiet", "assign_owner", "unavailable"]),
	discussed: z.boolean(),
	// Only the deal owner's own preparation; the other partner sees coverage alone.
	preparation: z
		.strictObject({
			candidate_facts: z.array(weeklyFact),
			copies: z.array(copy),
		})
		.nullable(),
});

// One read for the call screen: shared work for both partners, private work for its owner only.
export const weeklyCallSnapshot = z.strictObject({
	viewer: partner,
	call: z.strictObject({
		id: z.uuid(),
		week_of: day,
		opened_by: partner,
		started_at: instant,
		ended_at: instant.nullable(),
		window_start: instant.nullable(),
		revision,
		prepared_revision: revision.nullable(),
	}),
	roster: z.array(rosterDeal),
	inputs: z.array(callInput),
	excerpts: z.array(excerpt),
	coverage: z.array(coverage),
});
export type WeeklyCallSnapshot = z.infer<typeof weeklyCallSnapshot>;
