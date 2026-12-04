import { z } from "zod";
import { postLinks } from "../../engine/marketing/links.ts";
import { centralDate, type Intake, jsonPost } from "./intake.ts";
import {
	assessment,
	copyBlock,
	type detectorWindows,
	type geometry,
	layoutFindings,
	linkFindings,
	type Receipt,
	receipt,
	score,
	stripLinkPlaceholders,
	type voiceRule,
	writingDetector,
	writingFindings,
} from "./quality.ts";

const publicUrl = z.url({ protocol: /^https$/ });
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
});

export const slot = z.strictObject({
	id: z.uuid(),
	social_account_id: z.uuid(),
	scheduled_at: z.iso.datetime({ offset: true }),
	platform: z.enum(["linkedin", "instagram", "facebook"]),
	format: z.enum(["text", "photo", "photo_set", "document", "video"]),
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
});

const revision = z.object({
	item_id: z.uuid(),
	version: z.number(),
	title: z.string(),
	notes: z.string().nullable(),
	status: z.literal("approved"),
});
const approvedLesson = revision.extend({
	status: z.enum(["approved", "proposed"]),
});
const brief = z.object({
	posts: z.array(z.json()),
	day_7: z.json(),
	rotation: z.json(),
	cold: z.json(),
	fuel: z.array(revision),
	lessons: z.object({
		revisions: z.array(approvedLesson),
		edits: z.array(z.json()),
		cancellations: z.array(z.json()),
		recurring_detector_findings: z.array(z.json()),
	}),
	demand: z.object({ links: z.array(z.json()) }),
	stale_sources: z.array(z.string()),
});
const spikePayload = z.object({
	spikes: z.array(
		z.strictObject({
			spike_key: z.string().regex(/^[a-f0-9]{64}$/),
			kind: z.string(),
			practice_type: z.string().nullable(),
			practice_stage: z.string().nullable(),
			market: z.string().nullable(),
			size_band: z.string().nullable(),
			money_band: z.string().nullable(),
			month: z.string(),
			signal: z.string(),
		}),
	),
});
export const externalSignals = z.array(
	z.strictObject({
		title: z.string().min(1),
		notes: z.string().min(1),
		url: publicUrl,
	}),
);

type Draft = z.infer<typeof draft>;
type Slot = z.infer<typeof slot>;
type ApprovedKnowledge = z.infer<typeof revision>;
type Signals = z.infer<typeof externalSignals>;
type Context = {
	brief: z.infer<typeof brief>;
	spikes: z.infer<typeof spikePayload>["spikes"];
	external: Signals;
	knowledge: ApprovedKnowledge[];
	voice: z.infer<typeof voiceRule>[];
};
type MediaFile = {
	name: string;
	bytes: Uint8Array<ArrayBuffer>;
	contentType: string;
	origin: "template" | "local" | "external";
};
export type Media = { files: MediaFile[]; slides: z.infer<typeof geometry>[] };
type Adapters = {
	signals: () => Promise<Signals>;
	doc: (input: {
		context: Context;
		slot: Omit<Slot, "media" | "template"> & {
			template?: { id: string; approved: boolean };
		};
		previous?: { draft: Draft; findings: string[] };
	}) => Promise<Draft>;
	render: (slot: Slot, draft: Draft) => Promise<Media>;
	detect: (text: string) => Promise<z.infer<typeof detectorWindows>>;
	imageDetect: (
		file: MediaFile,
	) => Promise<{ score: number; threshold: number }>;
	critic: (media: Media) => Promise<z.infer<typeof assessment>>;
};

const savedPost = z.object({
	id: z.uuid(),
	status: z.enum(["drafted", "scheduled"]),
	approval_mode: z.enum(["explicit_required", "auto_window"]),
});

type ApprovalReason =
	| "new_template"
	| "video"
	| "rotation_override"
	| "quality_warning"
	| "ai_detector_warning";

function reasons(slot: Slot, checks: Receipt[]): ApprovalReason[] {
	const latest = new Map(checks.map((check) => [check.check_kind, check]));
	const reasons: ApprovalReason[] = [];
	if (slot.template && !slot.template.approved) reasons.push("new_template");
	if (slot.format === "video") reasons.push("video");
	if (slot.rotation_override_note) reasons.push("rotation_override");
	for (const check of latest.values()) {
		if (check.result !== "flagged") continue;
		const reason =
			check.check_kind === "ai_writing_detector"
				? "ai_detector_warning"
				: "quality_warning";
		if (!reasons.includes(reason)) reasons.push(reason);
	}
	return reasons;
}

function mediaFindings(slot: Slot, media: Media) {
	const findings: string[] = [];
	if ((slot.format === "text") !== (media.files.length === 0))
		findings.push("Media must match the planned format");
	if (
		slot.platform === "instagram" &&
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
	return findings;
}

async function checkVisuals(attempt: number, media: Media, adapters: Adapters) {
	const layout = layoutFindings(media.slides);
	const checks = [receipt("visual_layout", attempt, "studio/dom", layout)];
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

async function draftSlot(
	intake: Intake,
	planned: Slot,
	context: Context,
	adapters: Adapters,
	threshold: number,
) {
	const { template, media: _files, ...plan } = planned;
	const docSlot = template
		? { ...plan, template: { id: template.id, approved: template.approved } }
		: plan;
	const knownSources = new Set([
		...context.spikes.map(({ spike_key }) => spike_key),
		...context.knowledge.map(({ item_id }) => item_id),
		...context.external.map(({ url }) => url),
	]);
	const checks: Receipt[] = [];
	let previous: { draft: Draft; findings: string[] } | undefined;
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		const output = draft.parse(
			await adapters.doc({
				context,
				slot: docSlot,
				...(previous ? { previous } : {}),
			}),
		);
		const blocks = [output.caption, ...output.slides];
		const placeholders = output.links.map(({ placeholder }) => placeholder);
		const media = await adapters.render(planned, output);
		const lint = writingFindings(
			blocks,
			context.voice,
			knownSources,
			placeholders,
		);
		const firewall = [
			...linkFindings(blocks),
			...mediaFindings(planned, media),
		];
		checks.push(
			receipt("writing_lint", attempt, "studio/lint", lint),
			receipt("compliance_firewall", attempt, "studio/firewall", firewall),
		);
		const current = [...lint, ...firewall];
		if (!current.length) {
			const detector = await writingDetector(
				blocks
					.map(({ text }) => stripLinkPlaceholders(text, placeholders))
					.join("\n"),
				attempt,
				threshold,
				adapters.detect,
			);
			checks.push(detector);
			current.push(...detector.findings);
		}
		if (media.files.length) {
			const visuals = await checkVisuals(attempt, media, adapters);
			checks.push(...visuals);
			current.push(...visuals.flatMap(({ findings }) => findings));
		}
		if (current.length && attempt < 3) {
			previous = { draft: output, findings: current };
			continue;
		}
		const documents = [];
		for (const file of media.files) {
			const uploaded = await intake(
				`/intake/media?name=${encodeURIComponent(file.name)}`,
				z.object({ document_id: z.uuid() }),
				{
					method: "POST",
					headers: {
						"Content-Type": file.contentType,
						"Content-Length": String(file.bytes.byteLength),
					},
					body: file.bytes,
				},
			);
			documents.push(uploaded.document_id);
		}
		return intake(
			"/intake/posts",
			savedPost,
			jsonPost({
				id: planned.id,
				social_account_id: planned.social_account_id,
				format: planned.format,
				scheduled_at: planned.scheduled_at,
				text: output.caption.text,
				media: documents,
				idea: output.idea,
				design_template_id: template?.id,
				approval_reasons: reasons(planned, checks),
				rotation_override_note: planned.rotation_override_note,
				external_publisher: "blotato",
				quality_checks: checks,
				links: output.links,
			}),
		);
	}
	throw new Error("Draft attempt limit reached");
}

export async function weeklyContent(
	intake: Intake,
	plan: {
		owner: string;
		week: string;
		slots: Slot[];
		knowledge: (ApprovedKnowledge & { owner?: string | undefined })[];
		voice: z.infer<typeof voiceRule>[];
		threshold: number;
	},
	adapters: Adapters,
	now = new Date(),
) {
	const today = centralDate.format(now);
	const since = new Date(Date.parse(today) - 14 * 86_400_000)
		.toISOString()
		.slice(0, 10);
	const query = new URLSearchParams({ owner: plan.owner, week: plan.week });
	const [weekly, { spikes }, external] = await Promise.all([
		intake(`/intake/marketing-week?${query}`, brief),
		intake(`/intake/marketing-spikes?since=${since}`, spikePayload),
		adapters.signals(),
	]);
	const lessons = weekly.lessons.revisions.flatMap((entry) => {
		const approved = revision.safeParse(entry);
		return approved.success ? [approved.data] : [];
	});
	const knowledge = new Map(
		[
			...weekly.fuel,
			...lessons,
			...plan.knowledge.filter(({ owner }) => !owner || owner === plan.owner),
		].map((entry) => [entry.item_id, revision.parse(entry)]),
	);
	const context = {
		brief: { ...weekly, lessons: { ...weekly.lessons, revisions: lessons } },
		spikes,
		external: externalSignals.parse(external),
		knowledge: [...knowledge.values()],
		voice: plan.voice,
	};
	const posts = [];
	for (const planned of plan.slots)
		posts.push(
			await draftSlot(intake, planned, context, adapters, plan.threshold),
		);
	return posts;
}
