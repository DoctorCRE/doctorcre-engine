import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	day7Evidence,
	type performanceLessonMessages,
} from "../../shared/marketing-performance.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import {
	type CohortMember,
	evaluateLearningCandidate,
	type LearningCandidate,
} from "./diagnostics.ts";
import type { readPerformanceWeek } from "./readings.ts";

/** Proposes a shared channel lesson only when every anti-overfitting gate passes; the database dates its expiry. */
export async function proposeGuardedPerformanceLesson(
	tx: Transaction<DB>,
	candidate: LearningCandidate & {
		title: string;
		notes: string;
		week?: string;
		comparison?: CohortMember[];
	},
	now: Date,
) {
	const evaluation = evaluateLearningCandidate(candidate, now);
	if (evaluation.failed_gates.length > 0)
		return { proposed: false as const, failed_gates: evaluation.failed_gates };
	const { platform, mode, horizon, members } = candidate;
	const locators = [
		...new Set(
			[...members, ...(candidate.comparison ?? [])].map(
				({ locator }) => locator,
			),
		),
	].sort();
	const cohort = candidate.week
		? weekKey(candidate.week)
		: digest(JSON.stringify([candidate.title, locators]));
	const key = `performance:${platform}:${horizon === "macro" ? "macro" : mode}:${cohort}`;
	const bounds = [evaluation.wilson_lb_90, evaluation.wilson_ub_90]
		.map((bound) => bound.toFixed(4))
		.join("-");
	await sql`select propose_marketing_lesson(
		null, ${key}, ${candidate.title},
		${candidate.week ? candidate.notes : `${candidate.notes}\nEvidence: ${members.length} ${mode} ${platform} results, ${evaluation.direction} at ${evaluation.rpi_vs_median?.toFixed(2)}x the channel median, 90% bounds ${bounds}.`},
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

export const qualityFindings = z.array(
	z.union([z.string(), z.looseObject({ pattern: z.string() })]),
);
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
		for (const finding of qualityFindings.parse(check.findings)) {
			const label = typeof finding === "string" ? finding : finding.pattern;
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

const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const weekKey = (week: string) => digest(`day-7 lesson week ${week}`);

const platformNames: Readonly<Record<string, string>> = {
	linkedin: "LinkedIn",
	facebook: "Facebook",
	instagram: "Instagram",
	x: "X",
};
const formatNames: Readonly<Record<string, string>> = {
	text: "text",
	photo: "photo",
	photo_set: "carousel",
	document: "document",
	video: "video",
};

type CheckResult = keyof typeof performanceLessonMessages;
type PerformanceWeek = Awaited<ReturnType<typeof readPerformanceWeek>>;

function measuredMembers(rows: PerformanceWeek["readings"]): CohortMember[] {
	return rows.flatMap(({ post_id, platform, published_at, views, actions }) =>
		views !== null && views > 0 && actions !== null
			? [
					{
						locator: `post:${post_id}`,
						platform,
						finished_at: published_at,
						impressions: views,
						successes: actions,
					},
				]
			: [],
	);
}

const rate = ({ successes, impressions }: CohortMember) =>
	successes / impressions;
const missing = ({ views, actions }: PerformanceWeek["readings"][number]) =>
	views === null || actions === null;
const percent = (rate: number) => `${(rate * 100).toFixed(1)}%`;

type FormatResults = { format: string; members: CohortMember[] };

function testFormat(
	platform: string,
	test: FormatResults,
	control: FormatResults,
	now: Date,
) {
	const rates = control.members.map(rate).sort((a, b) => a - b);
	const lower = rates[Math.floor((rates.length - 1) / 2)] ?? 0;
	const upper = rates[Math.floor(rates.length / 2)] ?? 0;
	const candidate = {
		platform,
		mode: "organic",
		horizon: "tactical",
		baseline_rate: (lower + upper) / 2,
		members: test.members,
	} as const;
	const result = evaluateLearningCandidate(candidate, now);
	if (result.direction !== "positive" || result.failed_gates.length) return;
	const baseline = evaluateLearningCandidate(
		{ ...candidate, members: control.members },
		now,
	);
	if (baseline.failed_gates.includes("sample_floor")) return;

	// Keep the sample floor on the full cohort. Its effect must survive losing any one post.
	const sensitive = test.members.some((_, index) => {
		const reduced = evaluateLearningCandidate(
			{ ...candidate, members: test.members.toSpliced(index, 1) },
			now,
		);
		return (
			reduced.direction !== "positive" ||
			reduced.failed_gates.some(
				(gate) => gate === "effect_size" || gate === "bound_separation",
			)
		);
	});
	if (!sensitive) return candidate;
}

function describeFormatTest(
	start: string,
	audience: string,
	test: FormatResults,
	control: FormatResults,
	candidate: LearningCandidate,
) {
	const { platform, members, baseline_rate } = candidate;
	const channel = platformNames[platform] ?? platform;
	const tested = formatNames[test.format] ?? test.format;
	const compared = formatNames[control.format] ?? control.format;
	const counterexamples = members
		.map(rate)
		.filter((value) => value <= baseline_rate);
	const counterexampleText = counterexamples.length
		? `${counterexamples.length} of ${members.length} ${tested} posts did not beat the ${compared} median. The lowest rate was ${percent(Math.min(...counterexamples))}.`
		: `All ${members.length} ${tested} posts beat the ${compared} median.`;
	const actual =
		members.reduce((sum, member) => sum + member.successes, 0) /
		members.reduce((sum, member) => sum + member.impressions, 0);
	return {
		...candidate,
		week: start,
		comparison: control.members,
		title: `${channel} format test for ${audience}`,
		notes: [
			`Try ${tested} posts for ${audience} on ${channel}. Compare their day-7 engagement per view with ${compared} posts for the same audience in a later week.`,
			`${day7Evidence}\nWeek of ${start}. ${members.length} ${tested} posts had ${percent(actual)} engagement per view. The median for ${control.members.length} ${compared} posts was ${percent(baseline_rate)}.`,
			`Counterexamples\n${counterexampleText}`,
		].join("\n\n"),
	};
}

function compareFormats(cohort: PerformanceWeek, now: Date) {
	const groups = Map.groupBy(
		cohort.readings,
		({ platform, audience_key, metrics }) =>
			JSON.stringify([platform, audience_key, metrics]),
	);
	for (const rows of groups.values()) {
		const lesson = compareAudience(cohort.start_on, rows, now);
		if (lesson) return lesson;
	}
}

function compareAudience(
	start: string,
	rows: PerformanceWeek["readings"],
	now: Date,
) {
	const [first] = rows;
	if (!first) return;
	const formats = [...Map.groupBy(rows, ({ format }) => format)]
		.filter(([, readings]) => !readings.some(missing))
		.map(([format, readings]) => ({
			format,
			members: measuredMembers(readings),
		}));
	for (const test of formats) {
		for (const control of formats.filter(
			({ format }) => format !== test.format,
		)) {
			const result = testFormat(first.platform, test, control, now);
			if (result)
				return describeFormatTest(start, first.audience, test, control, result);
		}
	}
}

export async function checkPerformanceWeek(
	tx: Transaction<DB>,
	cohort: PerformanceWeek,
	now: Date,
): Promise<{ result: CheckResult }> {
	if (!cohort.ready) return { result: "not_ready" };
	const key = weekKey(cohort.start_on);
	// Both partners can check the same week. The winner can change as readings are corrected.
	await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
		tx,
	);
	const prior = await tx
		.selectFrom("knowledge_revision")
		.select("item_id")
		.where(
			"import_key",
			"in",
			Object.keys(platformNames).map(
				(platform) =>
					`marketing:generated:performance:${platform}:organic:${key}:shared:1`,
			),
		)
		.executeTakeFirst();
	if (prior) return { result: "already_checked" };
	const candidate = compareFormats(cohort, now);
	if (!candidate)
		return {
			result: cohort.readings.some(missing)
				? "missing_readings"
				: "no_clear_result",
		};
	const saved = await proposeGuardedPerformanceLesson(tx, candidate, now);
	return { result: saved.proposed ? "proposed" : "no_clear_result" };
}
