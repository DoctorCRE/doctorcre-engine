import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import {
	evaluateLearningCandidate,
	type LearningCandidate,
} from "./diagnostics.ts";

/** Proposes a shared channel lesson only when every anti-overfitting gate passes; the database dates its expiry. */
export async function proposeGuardedPerformanceLesson(
	tx: Transaction<DB>,
	candidate: LearningCandidate & { title: string; notes: string },
	now: Date,
) {
	const evaluation = evaluateLearningCandidate(candidate, now);
	if (evaluation.failed_gates.length > 0)
		return { proposed: false as const, failed_gates: evaluation.failed_gates };
	const { platform, mode, horizon, members } = candidate;
	const locators = [...new Set(members.map(({ locator }) => locator))].sort();
	const cohort = createHash("sha256")
		.update(JSON.stringify([candidate.title, locators]))
		.digest("hex");
	const key = `performance:${platform}:${horizon === "macro" ? "macro" : mode}:${cohort}`;
	const bounds = [evaluation.wilson_lb_90, evaluation.wilson_ub_90]
		.map((bound) => bound.toFixed(4))
		.join("-");
	await sql`select propose_marketing_lesson(
		null, ${key}, ${candidate.title},
		${`${candidate.notes}\nEvidence: ${members.length} ${mode} ${platform} results, ${evaluation.direction} at ${evaluation.rpi_vs_median?.toFixed(2)}x the channel median, 90% bounds ${bounds}.`},
		${locators}::text[]
	)`.execute(tx);
	const lesson = await tx
		.selectFrom("knowledge_revision")
		.select(sql<string>`expires_on::text`.as("expires_on"))
		.where("import_key", "=", `marketing:generated:${key}:shared:1`)
		.executeTakeFirstOrThrow();
	return { proposed: true as const, expires_on: lesson.expires_on };
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

export async function proposeEditLesson(
	tx: Transaction<DB>,
	edit: { postId: string; version: number; before: string; after: string },
) {
	const [before, after] = changedSentences(edit.before, edit.after);
	const rule =
		before === after
			? "Keep the wording when an edit leaves the sentence unchanged."
			: !before
				? "Add a sentence when the reader needs another step or detail."
				: !after
					? "Remove sentences that the reader can do without."
					: after.split(/\s+/).length < before.split(/\s+/).length
						? "Use fewer words when the same point fits in a shorter sentence."
						: "Use the space needed to make the point explicit.";
	await sql`select propose_marketing_lesson(
		knowledge_partner(), 'edit', 'Marketing voice from post edits',
		${`Before: ${before || "(no sentence)"}\nAfter: ${after || "(no sentence)"}\nRule: ${rule}`},
		array[${`post:${edit.postId}/v${edit.version}`}]::text[]
	)`.execute(tx);
}

function changedSentences(before: string, after: string): [string, string] {
	const parts = (body: string) =>
		Array.from(sentences.segment(body), ({ segment }) => segment.trim());
	const old = parts(before);
	const revised = parts(after);
	let start = 0;
	while (
		start < old.length &&
		start < revised.length &&
		old[start] === revised[start]
	)
		start++;
	if (start === old.length && start === revised.length)
		return [before.trim(), after.trim()];

	let oldEnd = old.length;
	let revisedEnd = revised.length;
	while (
		start < oldEnd &&
		start < revisedEnd &&
		old[oldEnd - 1] === revised[revisedEnd - 1]
	) {
		oldEnd--;
		revisedEnd--;
	}
	return [
		old.slice(start, oldEnd).join(" "),
		revised.slice(start, revisedEnd).join(" "),
	];
}

const finding = z.union([z.string(), z.object({ pattern: z.string() })]);
const weekClock = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	weekday: "short",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

export async function runWeeklyDetectorLessons(connection: string, at: Date) {
	const clock = Object.fromEntries(
		weekClock.formatToParts(at).map(({ type, value }) => [type, value]),
	);
	if (clock.weekday !== "Mon" || clock.hour !== "00" || clock.minute !== "00")
		return;
	const end = `${clock.year}-${clock.month}-${clock.day}`;
	await nextTransaction(connection, "save", async (tx) => {
		await stampNextSave(tx, { job: "review_close" });
		await proposeDetectorPatterns(tx, end);
	});
}

async function proposeDetectorPatterns(tx: Transaction<DB>, end: string) {
	const checks = await tx
		.selectFrom("post_quality_check as q")
		.innerJoin("post as p", "p.id", "q.post_id")
		.innerJoin("social_account as a", "a.id", "p.social_account_id")
		.leftJoin("app_user as owner", (join) =>
			join
				.onRef("owner.id", "=", "a.owner_party_id")
				.on("owner.is_account_partner", "=", true),
		)
		.select([
			"q.post_id",
			"q.text_version",
			"q.findings",
			"owner.id as owner_id",
		])
		.where("q.check_kind", "=", "ai_writing_detector")
		.where("q.result", "=", "flagged")
		.where(
			"p.scheduled_at",
			">=",
			sql<string>`(${end}::date - 7)::timestamp at time zone 'America/Chicago'`,
		)
		.where(
			"p.scheduled_at",
			"<",
			sql<string>`${end}::date::timestamp at time zone 'America/Chicago'`,
		)
		.orderBy("q.post_id")
		.orderBy("q.text_version")
		.orderBy("q.attempt")
		.execute();

	const patterns = new Map<
		string,
		Map<string, { owner: string | null; version: number }>
	>();
	for (const check of checks) {
		if (!Array.isArray(check.findings)) continue;
		for (const raw of check.findings) {
			const parsed = finding.safeParse(raw);
			if (!parsed.success) continue;
			const label =
				typeof parsed.data === "string" ? parsed.data : parsed.data.pattern;
			const pattern = label.trim().replace(/\s+/g, " ").toLowerCase();
			if (!pattern) continue;
			const posts = patterns.get(pattern) ?? new Map();
			posts.set(check.post_id, {
				owner: check.owner_id,
				version: check.text_version,
			});
			patterns.set(pattern, posts);
		}
	}
	for (const [pattern, posts] of patterns) {
		if (posts.size < 2) continue;
		const owners = new Set([...posts.values()].map(({ owner }) => owner));
		const owner = owners.size === 1 ? [...owners][0] : null;
		const sources = [...posts].map(
			([id, { version }]) => `post:${id}/v${version}`,
		);
		const key = `detector:${end}:${createHash("sha256").update(pattern).digest("hex")}`;
		await sql`select propose_marketing_lesson(
			${owner}::uuid, ${key}, 'Recurring writing detector finding',
			${`Revise drafts that show this recurring writing pattern: ${pattern}.`},
			${sources}::text[]
		)`.execute(tx);
	}
}
