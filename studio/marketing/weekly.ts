import { randomUUID } from "node:crypto";
import { z } from "zod";
import { postTextLinks } from "../../engine/marketing/identifier-scan.ts";
import { postLinks } from "../../engine/marketing/links.ts";
import {
	guidanceEntry,
	marketingGuidance,
	scopeKnowledgeForSlot,
} from "../../shared/marketing-guidance.ts";
import {
	instagramCoverFindings,
	visualCopyBlocks,
	visualSpec,
} from "./formats.ts";
import { centralDate, type Intake, jsonPost } from "./intake.ts";
import {
	aiPatternFindings,
	assessment,
	checkBeatOneRedundancy,
	copyBlock,
	copyCriticFindings,
	copyCritique,
	type detectorWindows,
	facebookHookFindings,
	type geometry,
	layoutFindings,
	linkFindings,
	platformCtaFindings,
	preparedVideoFindings,
	type Receipt,
	receipt,
	score,
	stripLinkPlaceholders,
	voiceRule,
	writingDetector,
	writingFindings,
	xQualityFindings,
	xVisualCopyFindings,
} from "./quality.ts";
import {
	externalSignals,
	hookArchetype,
	marketingSpikes,
	offerRung,
	platform,
	presentation,
	presentationMatches,
	rankFreshSignals,
	type SlotTicket,
	selectPresentationFormat,
	selectSlotTicket,
	type TerritorySignal,
	territorySignalsResponse,
} from "./signals.ts";

const scoped = z.union([
	z.strictObject({ practice_type: z.string() }),
	z.strictObject({ practice_stage: z.string() }),
	z.strictObject({ market_id: z.uuid() }),
]);
const source = z.union([
	z.strictObject({ item_id: z.uuid() }),
	z.strictObject({ spike_key: z.string().regex(/^[a-f0-9]{64}$/) }),
]);
const idea = z.strictObject({
	id: z.uuid(),
	angle: z.string().min(1),
	hook: z.string().min(1),
	pillar: z.string().min(1),
	builds_on_idea_id: z.uuid().optional(),
	what_changed: z.string().min(1).optional(),
	is_exploration: z.boolean(),
	scope: z.array(scoped),
	sources: z.array(source),
});
export const draft = z.strictObject({
	idea,
	caption: copyBlock,
	slides: z.array(copyBlock),
	links: postLinks,
	visual: visualSpec.optional(),
});

const postFormat = z.enum(["text", "photo", "photo_set", "document", "video"]);
export const slot = z
	.strictObject({
		id: z.uuid(),
		social_account_id: z.uuid(),
		scheduled_at: z.iso.datetime({ offset: true }),
		platform,
		format: postFormat,
		presentation: presentation.optional(),
		long_posts: z.boolean().optional(),
		brand_terms: z.array(z.string().trim().min(1)).optional(),
		template: z
			.strictObject({ id: z.uuid(), file: z.string(), approved: z.boolean() })
			.optional(),
		rotation_override_note: z.string().trim().min(1).optional(),
		media: z
			.array(
				z.strictObject({
					file: z.string().min(1),
					content_type: z.string().min(1),
					origin: z.enum(["local", "external"]),
				}),
			)
			.default([]),
	})
	.refine(
		({ format, presentation }) =>
			!presentation || presentationMatches(format, presentation),
		{
			path: ["presentation"],
			message: "Presentation must match the slot format",
		},
	);

export const knowledgeEntry = guidanceEntry.extend({
	voice: voiceRule.optional(),
});
const approvedLesson = knowledgeEntry.extend({
	status: z.enum(["approved", "proposed"]),
});
export const exemplars = z.array(
	z.strictObject({
		platform,
		post: z.string().trim().min(1),
		edits: z
			.array(
				z.strictObject({
					before: z.string().trim().min(1),
					after: z.string().trim().min(1),
					note: z.string().trim().min(1),
				}),
			)
			.optional(),
	}),
);
const brief = z.object({
	posts: z.array(z.json()),
	day_7: z.json(),
	rotation: z.json(),
	cold: z.json(),
	fuel: z.array(knowledgeEntry),
	lessons: z.object({
		revisions: z.array(approvedLesson),
		edits: z.array(z.json()),
		cancellations: z.array(z.json()),
		recurring_detector_findings: z.array(z.json()),
		visual_revision_notes: z.json().optional(),
		visual_revisions: z.json().optional(),
	}),
	demand: z.object({
		links: z.array(z.json()),
		inquiries: z.array(z.json()).catch([]).optional(),
	}),
	stale_sources: z.array(z.string()),
});
const inquiryBrief = brief.pick({ posts: true, demand: true });
const publishedPost = z.object({
	id: z.uuid(),
	social_account_id: z.uuid(),
	status: z.literal("published"),
	published_at: z.iso.datetime({ offset: true }),
});
const organicInquiry = z.object({
	link_code: z.string(),
	post_id: z.uuid(),
	ad_id: z.null(),
	outcome: z.enum(["new_lead", "known_contact", "needs_review"]),
	received_at: z.iso.datetime({ offset: true }),
});
const organicLink = z.object({
	code: z.string(),
	post_id: z.uuid(),
	ad_id: z.null().optional(),
});
const recentEdit = z.object({
	before: z.string().min(1),
	after: z.string().min(1),
	post_id: z.uuid().optional(),
	text_version: z.int().positive().optional(),
	changed_at: z.iso.datetime({ offset: true }).optional(),
});
const visualRevisionNote = z.union([
	z
		.string()
		.trim()
		.min(1)
		.transform((note) => ({ note })),
	z.object({
		note: z.string().trim().min(1),
		status: z.enum(["open", "resolved"]).optional(),
		post_id: z.uuid().optional(),
		position: z.int().positive().optional(),
	}),
]);
const historicalPost = z.object({
	id: z.uuid().optional(),
	social_account_id: z.uuid().optional(),
	scheduled_at: z.iso.datetime({ offset: true }).optional(),
	presentation: presentation.optional(),
	format: postFormat.optional(),
	platform: platform.optional(),
	status: z.string().optional(),
	hook_archetype: hookArchetype.optional(),
	offer_rung: offerRung.optional(),
	text: z.union([z.string(), z.object({ body: z.string() })]).nullish(),
	links: z
		.array(
			z.union([
				z.string(),
				z.object({ destination: z.string() }),
				z.object({ offer: z.string() }),
			]),
		)
		.nullish(),
});
const trackedLink = z.object({
	post_id: z.uuid(),
	code: z.string(),
	destination: z.string(),
});
const hookLocks = z.object({
	locks: z.array(z.json()),
});
const hookLock = z.object({
	rule_id: z.literal(5),
	locked: z.array(z.object({ post_id: z.uuid(), hook: z.string() })),
});

function parsedEntries<T>(entries: readonly unknown[], schema: z.ZodType<T>) {
	return entries.flatMap((entry) => {
		const parsed = schema.safeParse(entry);
		return parsed.success ? [parsed.data] : [];
	});
}

type Draft = z.infer<typeof draft>;
type Slot = z.infer<typeof slot>;
export type ApprovedKnowledge = z.infer<typeof knowledgeEntry>;
type HistoricalPost = z.infer<typeof historicalPost>;
type Signals = z.infer<typeof externalSignals>;
type SubmissionCounts = Partial<
	Record<z.infer<typeof organicInquiry>["outcome"], number>
>;
type InquiryResults = {
	week: string;
	posts: { post_id: string; submissions: SubmissionCounts }[];
};
type Context = ReturnType<typeof rankFreshSignals> & {
	brief: Omit<z.infer<typeof brief>, "demand"> & {
		demand: { links: z.infer<typeof brief>["demand"]["links"] };
	};
	inquiry_results?: InquiryResults;
	spikes: z.infer<typeof marketingSpikes>["spikes"];
	external: Signals;
	knowledge: ApprovedKnowledge[];
	exemplars: z.infer<typeof exemplars>;
	voice: z.infer<typeof voiceRule>[];
	recommended_presentation: ReturnType<typeof selectPresentationFormat>;
	recent_edits: z.infer<typeof recentEdit>[];
	visual_revision_notes: z.infer<typeof visualRevisionNote>[];
	rejected_ideas?: Pick<Draft["idea"], "angle" | "hook">[];
};

function centralMonth(scheduledAt: string) {
	return centralDate.format(new Date(scheduledAt)).slice(0, 7);
}

function weeksInMonth(month: string) {
	const monday = new Date(`${month}-01T00:00:00Z`);
	monday.setUTCDate(1 - ((monday.getUTCDay() + 6) % 7));
	const weeks = [];
	do {
		weeks.push(monday.toISOString().slice(0, 10));
		monday.setUTCDate(monday.getUTCDate() + 7);
	} while (monday.toISOString().startsWith(month));
	return weeks;
}

async function facebookHistory(intake: Intake, slots: readonly Slot[]) {
	const weeks = new Set(
		slots
			.filter(({ platform }) => platform === "facebook")
			.flatMap(({ scheduled_at }) => weeksInMonth(centralMonth(scheduled_at))),
	);
	const results = await Promise.all(
		[...weeks].map((week) =>
			intake(
				`/intake/posts?week=${week}`,
				z.object({ posts: z.array(historicalPost) }),
			),
		),
	);
	return results.flatMap(({ posts }) =>
		posts.filter(({ platform }) => platform === "facebook"),
	);
}

function hasExternalLink(
	text: string,
	links: HistoricalPost["links"],
	offerCodes: ReadonlySet<string> = new Set(),
) {
	return (
		links?.some((link) => typeof link === "string" || "destination" in link) ||
		postTextLinks(text).some((link) => {
			const code = URL.parse(link)?.pathname.match(
				/^\/go\/([a-z0-9]{7})$/,
			)?.[1];
			return !code || !offerCodes.has(code);
		})
	);
}

function facebookLinkCount(
	planned: Slot,
	history: readonly HistoricalPost[],
	offerCodes: ReadonlySet<string>,
) {
	const month = centralMonth(planned.scheduled_at);
	return new Set(
		history
			.filter(
				(post) =>
					post.social_account_id === planned.social_account_id &&
					post.id !== planned.id &&
					post.status !== "cancelled" &&
					post.status !== "failed" &&
					post.scheduled_at &&
					centralMonth(post.scheduled_at) === month &&
					hasExternalLink(
						typeof post.text === "string" ? post.text : (post.text?.body ?? ""),
						post.links,
						offerCodes,
					),
			)
			.map((post) => post.id ?? post),
	).size;
}
type MediaFile = {
	name: string;
	bytes: Uint8Array<ArrayBuffer>;
	contentType: string;
	origin: "template" | "local" | "external";
};
export type Media = { files: MediaFile[]; slides: z.infer<typeof geometry>[] };
type Adapters = {
	signals: () => Promise<Signals>;
	territorySignals?: () => Promise<TerritorySignal[]>;
	doc: (input: {
		context: Context;
		slot: Omit<Slot, "media" | "template"> & {
			template?: { id: string; approved: boolean };
			has_prepared_media: boolean;
			slot_ticket: SlotTicket;
		};
		previous?: { draft: Draft; findings: string[] };
	}) => Promise<Draft>;
	copyCritic?: (input: {
		slot_ticket: SlotTicket;
		draft: Draft;
	}) => Promise<z.infer<typeof copyCritique>>;
	render: (slot: Slot, draft: Draft) => Promise<Media>;
	detect: (text: string) => Promise<z.infer<typeof detectorWindows>>;
	imageDetect: (
		file: MediaFile,
	) => Promise<{ score: number; threshold: number }>;
	videoLayout?: (bytes: Uint8Array) => Promise<string[]>;
	critic: (media: Media) => Promise<z.infer<typeof assessment>>;
};

const savedPost = z.object({
	id: z.uuid(),
	status: z.enum(["drafted", "scheduled"]),
	approval_mode: z.enum(["explicit_required", "auto_window"]),
});

// A checked post carries no quality or AI-writing flag (owner ruling 2026-12-20).
type ApprovalReason = "new_template" | "video" | "rotation_override";
type QualityFlag = "quality_warning" | "ai_detector_warning";

function reasons(slot: Slot, usesTemplate: boolean): ApprovalReason[] {
	const reasons: ApprovalReason[] = [];
	if (usesTemplate && slot.template && !slot.template.approved)
		reasons.push("new_template");
	if (slot.format === "video") reasons.push("video");
	if (slot.rotation_override_note) reasons.push("rotation_override");
	return reasons;
}

function qualityFlags(checks: readonly Receipt[]): QualityFlag[] {
	const latest = new Map(checks.map((check) => [check.check_kind, check]));
	const flags = new Set<QualityFlag>();
	for (const check of latest.values())
		if (check.result === "flagged")
			flags.add(
				check.check_kind === "ai_writing_detector"
					? "ai_detector_warning"
					: "quality_warning",
			);
	return [...flags];
}

type PostBody<Reason> = {
	id: string;
	social_account_id: string;
	guidance_hash: string;
	format: Slot["format"];
	scheduled_at: string;
	text: string;
	media: string[];
	idea: Draft["idea"];
	design_template_id: string | undefined;
	approval_reasons: Reason[];
	rotation_override_note: string | undefined;
	quality_checks: Receipt[];
	links: Draft["links"];
};
export type CheckedPost = PostBody<ApprovalReason>;
// A slot whose ideas both fail is saved flagged and cancelled at once, so the
// queue shows the slot with the findings as its reason.
type FailedPost = PostBody<ApprovalReason | QualityFlag>;
export type SlotStore = {
	save: (post: CheckedPost) => Promise<{ id: string }>;
	// A stable key lets a retried run reuse each uploaded file.
	mediaKey?: (index: number, bytes: Uint8Array) => string;
	fail: (
		slotId: string,
		findings: string[],
		post: () => Promise<FailedPost>,
	) => Promise<void>;
};

const settled = z.object({ post_id: z.uuid(), status: z.literal("cancelled") });

export function settleFlagged(
	intake: Intake,
	postId: string,
	request:
		| { findings: string[] }
		| { post: Omit<CheckedPost, "idea"> & { idea?: Draft["idea"] } },
) {
	return intake(
		`/intake/posts/${postId}/replace`,
		settled,
		jsonPost({ idempotency_key: randomUUID(), ...request }),
	);
}

export function newPosts(intake: Intake): SlotStore {
	return {
		save: (post) => intake("/intake/posts", savedPost, jsonPost(post)),
		async fail(_slotId, findings, failed) {
			const post = await failed();
			await intake("/intake/posts", savedPost, jsonPost(post));
			await settleFlagged(intake, post.id, { findings });
		},
	};
}

function mediaFindings(slot: Slot, media: Media) {
	const findings: string[] = [];
	if ((slot.format === "text") !== (media.files.length === 0))
		findings.push("Media must match the planned format");
	if (
		slot.platform === "instagram" &&
		(slot.format === "photo" || slot.format === "photo_set") &&
		media.files.some((file) => file.contentType !== "image/jpeg")
	)
		findings.push("Instagram media must be JPEG");
	if (
		slot.platform === "linkedin" &&
		slot.format === "document" &&
		media.files.some(
			(file) =>
				file.contentType !== "application/pdf" ||
				file.bytes.byteLength >= 100_000_000,
		)
	)
		findings.push("LinkedIn documents must be PDFs under 100 MB");
	if (
		slot.format === "video" &&
		!media.files.some(({ contentType }) => contentType.startsWith("video/"))
	)
		findings.push("Video slots require a prepared video asset");
	if (slot.platform === "x" && media.files.length > 4)
		findings.push("X posts can use up to four media files");
	return findings;
}

async function checkVisuals(
	attempt: number,
	media: Media,
	adapters: Adapters,
	generated: boolean,
	preparedSlides: number,
) {
	const layout = layoutFindings(
		media.slides,
		generated ? 32 : 25,
		preparedSlides,
	);
	const videos = media.files.filter(
		({ contentType }) => contentType === "video/mp4",
	);
	const videoLayout = await Promise.all(
		videos.map(({ bytes }) =>
			(adapters.videoLayout ?? preparedVideoFindings)(bytes),
		),
	);
	const checks = [
		receipt(
			"visual_layout",
			attempt,
			videos.length ? "studio/ffmpeg" : "studio/dom",
			[...layout, ...videoLayout.flat()],
		),
	];
	const remote = media.files.filter(
		(file) =>
			file.origin === "external" && file.contentType.startsWith("image/"),
	);
	if (remote.length) {
		const results = await Promise.all(
			remote.map(async (file) => ({
				name: file.name,
				...z
					.object({ score, threshold: score })
					.parse(await adapters.imageDetect(file)),
			})),
		);
		const mostFlagged = results.reduce((highest, check) =>
			check.score - check.threshold > highest.score - highest.threshold
				? check
				: highest,
		);
		checks.push({
			...receipt(
				"ai_image_detector",
				attempt,
				"sightengine",
				results
					.filter((check) => check.score > check.threshold)
					.map(({ name }) => `AI image: ${name}`),
			),
			score: mostFlagged.score,
			threshold: mostFlagged.threshold,
		});
	}
	const critique = assessment.parse(await adapters.critic(media));
	checks.push(
		receipt("visual_critic", attempt, critique.provider, critique.findings),
	);
	return checks;
}

export function hasTemplateCopy(slot: Slot, draft: Draft) {
	return Boolean(slot.template) && draft.slides.length > 0;
}

function visualOpeningFindings(
	planned: Slot,
	output: Draft,
	slideCount: number,
) {
	const headlines = output.visual
		? output.visual.kind === "carousel"
			? output.visual.slides.map(({ headline }) => headline)
			: [output.visual.headline]
		: output.slides.map(({ text }) => text.split(/\r?\n/u, 1)[0] ?? "");
	if (planned.platform === "instagram" && planned.format === "photo_set")
		return output.visual || hasTemplateCopy(planned, output)
			? instagramCoverFindings(headlines, slideCount)
			: [];
	const opener =
		output.caption.text.trimStart().split(/(?<=[.!?])\s|\r?\n/u, 1)[0] ?? "";
	return planned.format === "video" &&
		checkBeatOneRedundancy(headlines[0] ?? "", opener)
		? ["Video beat one repeats the caption opener in on-screen text"]
		: [];
}

function copyChecks({
	planned,
	output,
	media,
	voice,
	knownSources,
	facebookLinksAtCap,
}: {
	planned: Slot;
	output: Draft;
	media: Media;
	voice: Context["voice"];
	knownSources: ReadonlySet<string>;
	facebookLinksAtCap: boolean;
}) {
	const visualBlocks = output.visual
		? visualCopyBlocks(output.visual)
		: output.slides;
	const blocks = [output.caption, ...visualBlocks];
	const placeholders = output.links.map(({ placeholder }) => placeholder);
	const lint = [
		...writingFindings(blocks, voice, knownSources, placeholders),
		...aiPatternFindings(blocks, placeholders),
		...platformCtaFindings(planned.platform, blocks),
		...visualOpeningFindings(planned, output, media.files.length),
	];
	const firewall = [...linkFindings(blocks), ...mediaFindings(planned, media)];
	if (
		output.visual &&
		(!presentationMatches(planned.format, output.visual.kind) ||
			(planned.presentation && output.visual.kind !== planned.presentation))
	)
		firewall.push("Visual presentation must match the planned slot");
	if (planned.platform === "facebook")
		lint.push(...facebookHookFindings(output.caption.text, placeholders));
	if (
		planned.platform === "facebook" &&
		facebookLinksAtCap &&
		hasExternalLink(output.caption.text, output.links)
	)
		firewall.push(
			"Facebook allows two external-link posts per account per Central calendar month",
		);
	if (planned.platform === "x") {
		lint.push(
			...xQualityFindings({
				text: output.caption.text,
				longPosts: planned.long_posts,
				brandTerms: planned.brand_terms,
				placeholders,
			}),
		);
		const visual = xVisualCopyFindings(
			visualBlocks.map(({ text }) => text).join("\n"),
			planned.brand_terms,
		);
		lint.push(...visual.lint);
		firewall.push(...visual.firewall);
	}
	return { blocks, placeholders, lint, firewall };
}

async function assessAttempt(
	adapters: Adapters,
	attempt: number,
	threshold: number,
	slotTicket: SlotTicket,
	output: Draft,
	copy: ReturnType<typeof copyChecks>,
) {
	const { lint, firewall, blocks, placeholders } = copy;
	const clean = !lint.length && !firewall.length;
	const critique =
		clean && adapters.copyCritic
			? copyCritique.parse(
					await adapters.copyCritic({ slot_ticket: slotTicket, draft: output }),
				)
			: undefined;
	const checks = [
		receipt(
			"writing_lint",
			attempt,
			critique ? "studio/lint+copy-critic" : "studio/lint",
			[...lint, ...(critique ? copyCriticFindings(critique) : [])],
		),
		receipt("compliance_firewall", attempt, "studio/firewall", firewall),
	];
	if (clean)
		checks.push(
			await writingDetector(
				blocks
					.map(({ text }) => stripLinkPlaceholders(text, placeholders))
					.join("\n"),
				attempt,
				threshold,
				adapters.detect,
			),
		);
	return checks;
}

const ideasPerSlot = 2;
const attemptsPerIdea = 3;

type SlotIdea = { context: Context; slot_ticket: SlotTicket };
// A rejected draft reads like a recent post, so signal ranking moves past its lead.
type RejectedIdea = { idea: Draft["idea"]; source_url?: string | undefined };
type SkippedSlot = {
	slot_id: string;
	social_account_id: string;
	scheduled_at: string;
	findings: string[];
};
type SlotResult<Idea> =
	| {
			status: "submitted";
			post: { id: string };
			output: Draft;
			idea: Idea;
	  }
	| { status: "skipped"; findings: string[] };

function knownSources(context: Context) {
	return new Set([
		...context.spikes.map(({ spike_key }) => spike_key),
		...context.knowledge.map(({ item_id }) => item_id),
		...context.external.map(({ url }) => url),
		...context.fresh_signals.flatMap((signal) =>
			signal.source_type === "territory" ? [signal.source_url] : [],
		),
	]);
}

async function draftIdea(
	planned: Slot,
	{ context, slot_ticket }: SlotIdea,
	adapters: Adapters,
	threshold: number,
	facebookLinksAtCap: boolean,
	start: { seed?: Draft | undefined } | { ideaId: string },
) {
	const { template, media: _files, ...plan } = planned;
	const details = {
		...plan,
		slot_ticket,
		has_prepared_media: planned.media.length > 0,
	};
	const docSlot = template
		? { ...details, template: { id: template.id, approved: template.approved } }
		: details;
	// A seeded draft may cite the sources it was written from.
	const sources = new Set([
		...knownSources(context),
		...("seed" in start && start.seed
			? [start.seed.caption, ...start.seed.slides].flatMap(({ citations }) =>
					citations.map(({ source }) => source),
				)
			: []),
	]);
	const checks: Receipt[] = [];
	let previous: { draft: Draft; findings: string[] } | undefined;
	for (let attempt = 1; ; attempt += 1) {
		const written =
			attempt === 1 && "seed" in start && start.seed
				? start.seed
				: draft.parse(
						await adapters.doc({
							context,
							slot: docSlot,
							...(previous ? { previous } : {}),
						}),
					);
		const output =
			"ideaId" in start
				? { ...written, idea: { ...written.idea, id: start.ideaId } }
				: written;
		const media = await adapters.render(planned, output);
		const checked = copyChecks({
			planned,
			output,
			media,
			voice: context.voice,
			knownSources: sources,
			facebookLinksAtCap,
		});
		const assessed = await assessAttempt(
			adapters,
			attempt,
			threshold,
			slot_ticket,
			output,
			checked,
		);
		if (media.files.length) {
			assessed.push(
				...(await checkVisuals(
					attempt,
					media,
					adapters,
					Boolean(output.visual),
					media.files.filter(({ origin }) => origin !== "template").length,
				)),
			);
		}
		checks.push(...assessed);
		const passed = assessed.every(({ result }) => result !== "flagged");
		if (passed || attempt === attemptsPerIdea)
			return {
				output,
				media,
				checks,
				findings: assessed.flatMap(({ findings }) => findings),
				passed,
			};
		previous = {
			draft: output,
			findings: assessed.flatMap(({ findings }) => findings),
		};
	}
}

async function uploadMedia(
	intake: Intake,
	media: Media,
	key: SlotStore["mediaKey"],
) {
	const documents = [];
	for (const [index, file] of media.files.entries()) {
		const replayKey = key?.(index, file.bytes);
		const uploaded = await intake(
			`/intake/media?name=${encodeURIComponent(file.name)}`,
			z.object({ document_id: z.uuid() }),
			{
				method: "POST",
				headers: {
					"Content-Type": file.contentType,
					"Content-Length": String(file.bytes.byteLength),
					...(replayKey && { "Idempotency-Key": replayKey }),
				},
				body: file.bytes,
			},
		);
		documents.push(uploaded.document_id);
	}
	return documents;
}

async function draftSlot<Idea extends SlotIdea>(
	intake: Intake,
	planned: Slot,
	pickIdea: (rejected: readonly RejectedIdea[]) => Idea,
	{
		adapters,
		store,
		seed,
	}: { adapters: Adapters; store: SlotStore; seed?: Draft | undefined },
	threshold: number,
	guidanceHash: string,
	facebookLinksAtCap: boolean,
): Promise<SlotResult<Idea>> {
	const rejected: RejectedIdea[] = [];
	const tryIdea = async () => {
		const idea = pickIdea(rejected);
		const drafted = await draftIdea(
			planned,
			idea,
			adapters,
			threshold,
			facebookLinksAtCap,
			rejected.length ? { ideaId: randomUUID() } : { seed },
		);
		return { idea, drafted };
	};
	let current = await tryIdea();
	while (!current.drafted.passed && rejected.length + 1 < ideasPerSlot) {
		rejected.push({
			idea: current.drafted.output.idea,
			source_url: current.idea.slot_ticket.primary_signal_id,
		});
		current = await tryIdea();
	}
	const { output, media, checks, findings, passed } = current.drafted;
	const usesTemplate = !output.visual;
	const post = async () => ({
		id: planned.id,
		social_account_id: planned.social_account_id,
		guidance_hash: guidanceHash,
		format: planned.format,
		scheduled_at: planned.scheduled_at,
		text: output.caption.text,
		media: await uploadMedia(intake, media, store.mediaKey),
		idea: output.idea,
		design_template_id: usesTemplate ? planned.template?.id : undefined,
		approval_reasons: reasons(planned, usesTemplate),
		rotation_override_note: planned.rotation_override_note,
		quality_checks: checks,
		links: output.links,
	});
	if (passed) {
		const saved = await store.save(await post());
		return { status: "submitted", post: saved, output, idea: current.idea };
	}
	await store.fail(planned.id, findings, async () => {
		const failed = await post();
		return {
			...failed,
			approval_reasons: [...failed.approval_reasons, ...qualityFlags(checks)],
		};
	});
	return { status: "skipped", findings };
}

function weeklyHistory(
	weekly: Context["brief"],
	recentEdits: Context["recent_edits"],
) {
	const history = parsedEntries(weekly.posts, historicalPost).sort(
		(a, b) =>
			Date.parse(a.scheduled_at ?? "1970-01-01") -
			Date.parse(b.scheduled_at ?? "1970-01-01"),
	);
	const recentIds = new Set(history.map(({ id }) => id));
	const locks = hookLocks.safeParse(weekly.rotation);
	const recentHooks = locks.success
		? parsedEntries(locks.data.locks, hookLock).flatMap(({ locked }) =>
				locked.filter(({ post_id }) => recentIds.has(post_id)),
			)
		: [];
	const recentPosts: unknown[] = [
		...weekly.posts,
		...recentHooks,
		...recentEdits.map(({ after }) => ({ text: after })),
	];
	const presentations = new Map<
		string | undefined,
		z.infer<typeof presentation>[]
	>();
	for (const post of history) {
		const used =
			post.presentation ??
			(post.format === "video"
				? "video"
				: post.format === "photo_set" || post.format === "document"
					? "carousel"
					: undefined);
		if (!used) continue;
		const recent = presentations.get(post.social_account_id) ?? [];
		recent.push(used);
		presentations.set(post.social_account_id, recent);
	}
	return { history, recentPosts, presentations };
}

// A local plan can narrow a live revision's channels and supply its lint patterns.
// Only the Engine supplies the text, current version and personal account access.
function slotKnowledge(
	live: readonly ApprovedKnowledge[],
	configured: readonly ApprovedKnowledge[],
	owner: string,
) {
	return live.flatMap((entry) => {
		if (entry.owner && entry.owner !== owner) return [];
		const constraints = configured.find(
			(local) =>
				local.item_id === entry.item_id &&
				local.version === entry.version &&
				(!local.owner || local.owner === owner),
		);
		if (!constraints) return [entry];
		const { platforms, jobs, voice } = constraints;
		return [
			{
				...entry,
				...(platforms && { platforms }),
				...(jobs && { jobs }),
				...(voice &&
					entry.title === constraints.title &&
					entry.notes === constraints.notes && { voice }),
			},
		];
	});
}

export function planKnowledge(
	live: readonly ApprovedKnowledge[],
	configured: readonly ApprovedKnowledge[],
	owner: string,
	{ platform, format }: Pick<Slot, "platform" | "format">,
) {
	return scopeKnowledgeForSlot(slotKnowledge(live, configured, owner), {
		platform,
		job: "organic",
		hasMedia: format !== "text",
	});
}

function asCurrent(
	previous: ApprovedKnowledge[],
	current: ApprovedKnowledge[],
) {
	return current.filter((entry) =>
		previous.some(
			(row) => row.item_id === entry.item_id && row.version === entry.version,
		),
	);
}

type WeeklyPlan = {
	owner: string;
	week: string;
	slots: Slot[];
	knowledge: ApprovedKnowledge[];
	exemplars?: z.infer<typeof exemplars> | undefined;
	voice: z.infer<typeof voiceRule>[];
	threshold: number;
	brand_terms?: readonly string[];
};

async function slotGuidance(
	intake: Intake,
	plan: WeeklyPlan,
	planned: Slot,
	weekly: Context["brief"],
	lessons: ApprovedKnowledge[],
) {
	const target = new URLSearchParams({
		owner: plan.owner,
		account: planned.social_account_id,
		platform: planned.platform,
		format: planned.format,
	});
	const guidance = await intake(
		`/intake/marketing-guidance?${target}`,
		marketingGuidance,
	);
	const scopedKnowledge = planKnowledge(
		guidance.entries,
		plan.knowledge,
		plan.owner,
		planned,
	);
	return {
		hash: guidance.hash,
		context: {
			...(guidance.shared && { recent_edits: [], visual_revision_notes: [] }),
			brief: {
				...weekly,
				demand: { links: weekly.demand.links },
				fuel: asCurrent(weekly.fuel, scopedKnowledge),
				lessons: {
					...(guidance.shared
						? {
								edits: [],
								cancellations: [],
								recurring_detector_findings: [],
							}
						: weekly.lessons),
					revisions: asCurrent(lessons, scopedKnowledge),
				},
			},
			knowledge: scopedKnowledge,
			voice: [
				...(guidance.shared ? [] : plan.voice),
				...scopedKnowledge.flatMap(({ topic, voice }) =>
					topic === "marketing_voice" && voice ? [voice] : [],
				),
			],
			exemplars: guidance.shared
				? []
				: (plan.exemplars ?? []).filter(
						({ platform }) => platform === planned.platform,
					),
		},
	};
}

async function weeklyInquiryResults(
	today: string,
	read: (week: string) => Promise<z.infer<typeof inquiryBrief> | undefined>,
) {
	const monday = new Date(today);
	monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
	const currentWeek = monday.toISOString().slice(0, 10);
	monday.setUTCDate(monday.getUTCDate() - 7);
	const week = monday.toISOString().slice(0, 10);
	const completed = await read(week);
	if (!completed) return;
	const links = new Map(
		parsedEntries(completed.demand.links, organicLink).map(
			({ code, post_id }) => [code, post_id],
		),
	);
	const inquiries = parsedEntries(
		completed.demand.inquiries ?? [],
		organicInquiry,
	).filter(({ link_code, post_id }) => links.get(link_code) === post_id);
	if (!inquiries.length) return;
	// Marketing-week lists posts scheduled in the week before its inquiry window.
	const current = await read(currentWeek);
	const posts = new Map(
		parsedEntries(
			[...completed.posts, ...(current?.posts ?? [])],
			publishedPost,
		).map((post) => [post.id, post]),
	);
	const counts = new Map<string, SubmissionCounts>();
	for (const { post_id, outcome, received_at } of inquiries) {
		const post = posts.get(post_id);
		if (!post || Date.parse(post.published_at) > Date.parse(received_at))
			continue;
		const submissions = counts.get(post_id) ?? {};
		submissions[outcome] = (submissions[outcome] ?? 0) + 1;
		counts.set(post_id, submissions);
	}
	return {
		week,
		byAccount: Map.groupBy(
			Array.from(counts, ([post_id, submissions]) => ({
				post_id,
				submissions,
			})),
			({ post_id }) => posts.get(post_id)?.social_account_id,
		),
	};
}

export async function weeklyContent(
	intake: Intake,
	plan: WeeklyPlan,
	adapters: Adapters,
	now = new Date(),
	{
		store = newPosts(intake),
		seeds = new Map(),
	}: { store?: SlotStore; seeds?: ReadonlyMap<string, Draft> } = {},
) {
	const today = centralDate.format(now);
	const since = new Date(Date.parse(today) - 14 * 86_400_000)
		.toISOString()
		.slice(0, 10);
	const weekPath = (week: string) =>
		`/intake/marketing-week?${new URLSearchParams({ owner: plan.owner, week })}` as const;
	const planningWeek = intake(weekPath(plan.week), brief);
	const inquiryResults = plan.slots.length
		? weeklyInquiryResults(today, (week) =>
				week === plan.week
					? planningWeek
					: intake(weekPath(week), inquiryBrief).catch(() => {
							console.warn(`Marketing inquiry history unavailable for ${week}`);
							return undefined;
						}),
			)
		: undefined;
	const radarQuery = new URLSearchParams({ since, owner: plan.owner });
	const [weekly, { spikes }, publicFindings, territory, monthPosts, inquiries] =
		await Promise.all([
			planningWeek,
			intake(`/intake/marketing-spikes?since=${since}`, marketingSpikes),
			adapters.signals(),
			adapters.territorySignals?.() ??
				intake(
					`/intake/territory-signals?${radarQuery}`,
					territorySignalsResponse,
				).then(({ signals }) => signals),
			facebookHistory(intake, plan.slots),
			inquiryResults,
		]);
	const external = externalSignals.parse(publicFindings);
	const lessons = weekly.lessons.revisions.flatMap((entry) => {
		const approved = knowledgeEntry.safeParse(entry);
		return approved.success ? [approved.data] : [];
	});
	const recent_edits = parsedEntries(weekly.lessons.edits, recentEdit);
	const revisionNotes = [
		weekly.lessons.visual_revision_notes,
		weekly.lessons.visual_revisions,
	].flatMap((entries) => (Array.isArray(entries) ? entries : []));
	const context = {
		spikes,
		external,
		recent_edits,
		visual_revision_notes: parsedEntries(revisionNotes, visualRevisionNote),
	};
	const { history, recentPosts, presentations } = weeklyHistory(
		weekly,
		recent_edits,
	);
	const offerCodes = new Set(
		parsedEntries(weekly.demand.links, trackedLink)
			.filter(
				({ code, destination }) =>
					URL.parse(destination)?.pathname === `/inquire/${code}`,
			)
			.map(({ code }) => code),
	);
	const posts: { id: string }[] = [];
	const skipped: SkippedSlot[] = [];
	const recordedPostCount = history.length;
	const accountWeeks = new Map<string, { count: number }>();
	const sequencedSlots = plan.slots
		.toSorted(
			(a, b) =>
				Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at) ||
				a.id.localeCompare(b.id),
		)
		.map((planned) => {
			const date = Date.parse(
				centralDate.format(new Date(planned.scheduled_at)),
			);
			const week = Math.floor((date - Date.UTC(1970, 0, 5)) / (7 * 86_400_000));
			const key = `${planned.social_account_id}:${week}`;
			const accountWeek = accountWeeks.get(key) ?? { count: 0 };
			const position = accountWeek.count;
			accountWeek.count += 1;
			accountWeeks.set(key, accountWeek);
			return { planned, week, accountWeek, position };
		});
	for (const { planned, week, accountWeek, position } of sequencedSlots) {
		const recentFormats =
			presentations.get(planned.social_account_id) ??
			presentations.get(undefined) ??
			[];
		const brand_terms = [
			...new Set([...(plan.brand_terms ?? []), ...(planned.brand_terms ?? [])]),
		];
		const isPrior = (post: HistoricalPost) =>
			post.social_account_id === planned.social_account_id &&
			post.status !== "cancelled" &&
			post.status !== "failed" &&
			post.id !== planned.id &&
			(!post.scheduled_at ||
				Date.parse(post.scheduled_at) <= Date.parse(planned.scheduled_at));
		const guidance = await slotGuidance(intake, plan, planned, weekly, lessons);
		const inquiryPosts = inquiries?.byAccount.get(planned.social_account_id);
		const ideaFor = (rejected: readonly RejectedIdea[]) => {
			const ranked = rankFreshSignals({
				territory,
				external,
				spikes,
				recentPosts: [...recentPosts, ...rejected],
				now,
			});
			const lead = ranked.fresh_signals[0];
			const recommended_presentation =
				planned.presentation ??
				selectPresentationFormat({
					recentFormats,
					platform: planned.platform,
					format: planned.format,
					hasVideoMedia: planned.media.some(({ content_type }) =>
						content_type.startsWith("video/"),
					),
					hasTerritorySignals: ranked.corridor_summary.length > 0,
				});
			const slot_ticket = selectSlotTicket({
				platform: planned.platform,
				scheduled_at: planned.scheduled_at,
				social_account_id: planned.social_account_id,
				presentation: recommended_presentation,
				recordedHistory: history.slice(0, recordedPostCount).filter(isPrior),
				draftedHistory: history.slice(recordedPostCount).filter(isPrior),
				weekSlotIndex: week * accountWeek.count + position,
				signal: lead,
			});
			return {
				lead,
				recommended_presentation,
				slot_ticket,
				context: {
					...context,
					...ranked,
					recommended_presentation,
					...guidance.context,
					...(inquiries &&
						inquiryPosts && {
							inquiry_results: { week: inquiries.week, posts: inquiryPosts },
						}),
					...(rejected.length && {
						rejected_ideas: rejected.map(({ idea: { angle, hook } }) => ({
							angle,
							hook,
						})),
					}),
				},
			};
		};
		const result = await draftSlot(
			intake,
			{ ...planned, brand_terms },
			ideaFor,
			{ adapters, store, seed: seeds.get(planned.id) },
			plan.threshold,
			guidance.hash,
			planned.platform === "facebook" &&
				facebookLinkCount(planned, [...monthPosts, ...history], offerCodes) >=
					2,
		);
		if (result.status === "skipped") {
			skipped.push({
				slot_id: planned.id,
				social_account_id: planned.social_account_id,
				scheduled_at: planned.scheduled_at,
				findings: result.findings,
			});
			continue;
		}
		const {
			post,
			output,
			idea: { lead, recommended_presentation, slot_ticket },
		} = result;
		posts.push(post);
		const used =
			output.visual?.kind ??
			planned.presentation ??
			(planned.format === "video" ||
			planned.format === "photo_set" ||
			planned.format === "document"
				? recommended_presentation
				: undefined);
		if (used)
			presentations.set(planned.social_account_id, [...recentFormats, used]);
		const tracked = {
			id: post.id,
			social_account_id: planned.social_account_id,
			scheduled_at: planned.scheduled_at,
			platform: planned.platform,
			hook_archetype: slot_ticket.hook_archetype,
			offer_rung: slot_ticket.offer_rung,
			idea: output.idea,
			text: output.caption.text,
			citation_sources: [
				output.caption,
				...output.slides,
				...(output.visual ? visualCopyBlocks(output.visual) : []),
			].flatMap(({ citations }) => citations.map(({ source }) => source)),
			links: output.links,
		};
		history.push(tracked);
		recentPosts.push({
			...tracked,
			source_url: slot_ticket.primary_signal_id,
			story_key: lead?.source_type === "territory" ? lead.story_key : undefined,
			links: output.links.flatMap((link) =>
				"destination" in link ? [link.destination] : [],
			),
		});
	}
	return { posts, skipped };
}
