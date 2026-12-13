import { createHash } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isUuid } from "../../engine/uuid.ts";
import { marketingGuidance } from "../../shared/marketing-guidance.ts";
import { visualCopyBlocks, visualSpec } from "./formats.ts";
import { centralDate, type Intake, jsonPost } from "./intake.ts";
import {
	assessment,
	geometry,
	layoutFindings,
	xVisualCopyFindings,
} from "./quality.ts";
import { type ApprovedKnowledge, planKnowledge } from "./weekly.ts";

const uuid = z.string().refine(isUuid);
const instant = z.iso.datetime({ offset: true });
const position = z.int().min(1).max(20);
const point = { x: z.number().min(0).max(1), y: z.number().min(0).max(1) };
const markup = {
	id: z.string().min(1).max(64),
	comment: z.string().min(1).max(1000),
};
const annotation = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("pin"), ...markup, ...point }),
	z.strictObject({
		kind: z.literal("box"),
		...markup,
		...point,
		width: z.number().positive().max(1),
		height: z.number().positive().max(1),
	}),
	z.strictObject({
		kind: z.literal("path"),
		...markup,
		points: z.array(z.strictObject(point)).min(2).max(200),
	}),
]);
const revisionShape = z.strictObject({
	id: uuid,
	position,
	document_id: uuid,
	note: z.string().nullable(),
	annotations: z.array(annotation).max(30),
	requested_at: instant,
});
const postShape = z.strictObject({
	id: uuid,
	social_account_id: uuid,
	platform: z.enum(["linkedin", "instagram", "facebook", "x"]),
	format: z.enum(["text", "photo", "photo_set", "document", "video"]),
	status: z.enum([
		"drafted",
		"scheduled",
		"publishing",
		"published",
		"failed",
		"cancelled",
	]),
	scheduled_at: instant,
	text: z
		.strictObject({ version: z.int().positive(), body: z.string() })
		.nullable(),
	media: z.array(
		z.strictObject({ position, document_id: uuid, content_type: z.string() }),
	),
	visual_revisions: z.array(revisionShape),
	reason: z.string().nullable().optional(),
	platform_post_id: z.string().nullable().optional(),
	approval_mode: z.enum(["auto_window", "explicit_required"]).optional(),
	approval_reasons: z.array(z.string()).optional(),
	external_publisher: z.literal("blotato").nullable().optional(),
	idea_id: uuid.nullable().optional(),
	published_at: instant.nullable().optional(),
	paused_at: instant.nullable().optional(),
});
const postsShape = z.strictObject({ posts: z.array(postShape) });
const uploadedMedia = z.strictObject({
	document_id: uuid,
	content_type: z.literal("image/jpeg"),
});
const monday = z.iso
	.date()
	.refine((date) => new Date(date).getUTCDay() === 1, "Expected a Monday");

export const visualProposal = z
	.strictObject({
		visual: visualSpec,
		slide_index: z.int().nonnegative().optional(),
	})
	.refine(
		({ visual, slide_index }) =>
			slide_index === undefined || visual.kind === "carousel",
		"Only a carousel can specify a slide index",
	);

type Post = z.infer<typeof postShape>;
type Revision = z.infer<typeof revisionShape>;
type Task = { post: Post; revision: Revision };
type Guidance = z.infer<typeof marketingGuidance>;
type Proposal = z.infer<typeof visualProposal>;
type Jpeg = {
	bytes: Uint8Array<ArrayBuffer>;
	name: string;
	contentType: "image/jpeg";
};
type Geometry = z.infer<typeof geometry>;
type QA = { findings: string[]; proposal?: Proposal };
type Redraw =
	| { file: Jpeg; attempts: number }
	| { findings: string[]; attempts: number };
type MediaFile = { bytes: Uint8Array; contentType: string };
type ImageType = keyof typeof imageExtension;
type ReferenceImage = { path: string; contentType: ImageType };
type Reference = {
	original_image?: ReferenceImage;
	annotated_image?: ReferenceImage;
	reference_unavailable?: string;
};
type FailureCounts = Record<string, number>;
type Adapters = {
	revise(
		input: Task & {
			knowledge: Guidance["entries"];
			brandMarkAvailable: boolean;
			previous?: QA;
			reference?: Reference;
		},
	): Promise<Proposal | Jpeg>;
	renderVisual(
		post: Post,
		proposal: Proposal,
	): Promise<{ file: Jpeg; slides: [Geometry] }>;
	measurePrepared?(file: Jpeg): Promise<Geometry>;
	critic(file: Jpeg): Promise<z.infer<typeof assessment>>;
	downloadMedia?(documentId: string): Promise<MediaFile>;
	renderOverlay?(html: string): Promise<Jpeg>;
};
type Options = {
	weeks?: readonly string[];
	now?: Date;
	brandMarkAvailable?: boolean;
	brandTerms?: readonly string[];
	failures?: {
		read(): Promise<FailureCounts>;
		write(counts: FailureCounts): Promise<void>;
	};
	maxConsecutiveFailures?: number;
	plans?: ReadonlyMap<
		string,
		{ owner: string; knowledge: ApprovedKnowledge[] }
	>;
};
type Failure = {
	post_id: string;
	revision_id: string;
	position: number;
	stage: "quality" | "upload" | "attach";
	attempts: number;
	findings: string[];
};

type Paused = {
	post_id: string;
	revision_id: string;
	position: number;
	status: "paused_after_failures";
	failures: number;
};

function centralWeeks(now: Date) {
	const first = new Date(centralDate.format(now));
	first.setUTCDate(first.getUTCDate() - ((first.getUTCDay() + 6) % 7));
	return [0, 7, 14].map((days) => {
		const date = new Date(first);
		date.setUTCDate(date.getUTCDate() + days);
		return date.toISOString().slice(0, 10);
	});
}

export async function collectOpenRevisions(
	intake: Intake,
	weeks: readonly string[] = centralWeeks(new Date()),
): Promise<Task[]> {
	const posts = new Map<string, Post>();
	for (const week of [...new Set(z.array(monday).parse(weeks))].sort()) {
		const result = await intake(`/intake/posts?week=${week}`, postsShape);
		for (const post of result.posts) {
			if (!posts.has(post.id)) posts.set(post.id, post);
		}
	}
	return [...posts.values()]
		.filter(
			({ status, visual_revisions }) =>
				status === "drafted" && visual_revisions.length > 0,
		)
		.sort(
			(a, b) =>
				Temporal.Instant.compare(a.scheduled_at, b.scheduled_at) ||
				a.id.localeCompare(b.id),
		)
		.flatMap((post) =>
			post.visual_revisions
				.toSorted((a, b) => a.position - b.position)
				.map((revision) => ({ post, revision })),
		);
}

const imageExtension = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
} as const;

function isImageType(type: string): type is ImageType {
	return Object.hasOwn(imageExtension, type);
}

function escapeHtml(text: string) {
	return text.replace(
		/[&<>"']/g,
		(character) => `&#${character.charCodeAt(0)};`,
	);
}

function markerAt(annotation: Revision["annotations"][number]) {
	return annotation.kind === "path" ? annotation.points[0] : annotation;
}

// Numbered markers follow annotation order, so Doc can match each to its comment.
export function annotatedSlideHtml(original: MediaFile, revision: Revision) {
	const percent = (value: number) => `${(value * 100).toFixed(3)}%`;
	const shapes = revision.annotations.flatMap((annotation) =>
		annotation.kind === "box"
			? [
					`<rect x="${annotation.x}" y="${annotation.y}" width="${annotation.width}" height="${annotation.height}"/>`,
				]
			: annotation.kind === "path"
				? [
						`<polyline points="${annotation.points.map(({ x, y }) => `${x},${y}`).join(" ")}"/>`,
					]
				: [],
	);
	const markers = revision.annotations.map((annotation, index) => {
		const { x, y } = markerAt(annotation) ?? { x: 0, y: 0 };
		return `<b style="left:${percent(x)};top:${percent(y)}">${index + 1}</b>`;
	});
	const comments = revision.annotations.map(
		({ comment }) => `<li>${escapeHtml(comment)}</li>`,
	);
	const image = Buffer.from(original.bytes).toString("base64");
	return `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;font:600 30px/1.35 system-ui,sans-serif}
[data-marketing-slide]{width:1080px;background:#111;color:#fff}
.slide{position:relative}.slide img{display:block;width:100%}
svg{position:absolute;inset:0;width:100%;height:100%}
svg *{fill:none;stroke:#ff3d00;stroke-width:8;vector-effect:non-scaling-stroke;stroke-linejoin:round;stroke-linecap:round}
b{position:absolute;transform:translate(-50%,-50%);width:60px;height:60px;border-radius:50%;background:#ff3d00;color:#fff;border:4px solid #fff;box-shadow:0 0 0 3px #111;display:grid;place-items:center;font-weight:800}
ol{margin:0;padding:24px 40px 28px 96px}li{margin:8px 0}li::marker{color:#ff7a3d;font-weight:800}
</style><div data-marketing-slide><div class="slide"><img src="data:${original.contentType};base64,${image}" alt=""><svg viewBox="0 0 1 1" preserveAspectRatio="none">${shapes.join("")}</svg>${markers.join("")}</div>${comments.length ? `<ol>${comments.join("")}</ol>` : ""}</div>`;
}

function failureKey({ id, document_id, note, annotations }: Revision) {
	const version = createHash("sha256")
		.update(JSON.stringify({ document_id, note, annotations }))
		.digest("hex")
		.slice(0, 16);
	return `${id}:${version}`;
}

function errorFinding(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

async function renderCandidate(
	task: Task,
	output: Proposal | Jpeg,
	adapters: Adapters,
	brandTerms: readonly string[],
) {
	if (!("visual" in output)) {
		const measured = geometry.safeParse(
			await adapters.measurePrepared?.(output),
		);
		return {
			file: output,
			findings: measured.success
				? layoutFindings([measured.data])
				: ["The replacement needs one slide geometry measurement"],
		};
	}
	const proposal = visualProposal.parse(output);
	if (proposal.visual.kind === "carousel") {
		proposal.slide_index ??= task.revision.position - 1;
		if (!proposal.visual.slides[proposal.slide_index]) {
			return {
				findings: ["The revised carousel does not contain the requested slide"],
				proposal,
			};
		}
	}
	if (task.post.platform === "x") {
		const copy = visualCopyBlocks(proposal.visual)[proposal.slide_index ?? 0];
		const { lint, firewall } = xVisualCopyFindings(
			copy?.text ?? "",
			brandTerms,
		);
		if (lint.length || firewall.length)
			return { findings: [...lint, ...firewall], proposal };
	}
	const { file, slides } = await adapters.renderVisual(task.post, proposal);
	return { file, findings: layoutFindings(slides), proposal };
}

const notImage = "The current slide is not a still image";

async function withReference<T>(
	{ post, revision }: Task,
	adapters: Adapters,
	run: (reference?: Reference) => Promise<T>,
): Promise<T> {
	const { downloadMedia, renderOverlay } = adapters;
	if (!downloadMedia) return run();
	const slide = post.media.find(
		({ position }) => position === revision.position,
	);
	if (!slide || !isImageType(slide.content_type))
		return run({ reference_unavailable: notImage });
	let original: MediaFile;
	try {
		original = await downloadMedia(slide.document_id);
	} catch (error) {
		return run({
			reference_unavailable: `The current slide could not be read: ${errorFinding(error)}`,
		});
	}
	const { contentType } = original;
	if (!isImageType(contentType))
		return run({ reference_unavailable: notImage });
	await using temp = await mkdtempDisposable(
		join(tmpdir(), "studio-marketing-revision-"),
	);
	const originalPath = join(
		temp.path,
		`original.${imageExtension[contentType]}`,
	);
	await writeFile(originalPath, original.bytes, { mode: 0o600 });
	const reference: Reference = {
		original_image: { path: originalPath, contentType },
	};
	if (renderOverlay && revision.annotations.length) {
		try {
			const annotated = await renderOverlay(
				annotatedSlideHtml(original, revision),
			);
			const path = join(temp.path, "annotated.jpg");
			await writeFile(path, annotated.bytes, { mode: 0o600 });
			reference.annotated_image = { path, contentType: annotated.contentType };
		} catch (error) {
			reference.reference_unavailable = `The marked-up slide could not be drawn: ${errorFinding(error)}`;
		}
	}
	return await run(reference);
}

async function reviseSlide(
	task: Task,
	options: Options,
	adapters: Adapters,
	knowledge: Guidance["entries"],
	reference?: Reference,
): Promise<Redraw> {
	let previous: QA = { findings: [] };
	for (let attempts = 1; attempts <= 3; attempts += 1) {
		try {
			const output = await adapters.revise({
				...task,
				knowledge,
				brandMarkAvailable:
					Boolean(options.brandMarkAvailable) && task.post.platform !== "x",
				...(reference && { reference }),
				...(attempts > 1 && { previous }),
			});
			const { file, findings, proposal } = await renderCandidate(
				task,
				output,
				adapters,
				options.brandTerms ?? [],
			);
			if (file) {
				const critique = assessment.parse(await adapters.critic(file));
				findings.push(...critique.findings);
			}
			if (file && !findings.length) return { file, attempts };
			previous = { findings, ...(proposal && { proposal }) };
		} catch (error) {
			return { attempts, findings: [errorFinding(error)] };
		}
	}
	return { attempts: 3, findings: previous.findings };
}

async function replaceSlide(
	task: Task,
	options: Options,
	adapters: Adapters,
	intake: Intake,
): Promise<Failure | undefined> {
	const { post, revision } = task;
	let guidance: Guidance;
	try {
		guidance = await intake(
			`/intake/marketing-guidance?post_id=${post.id}`,
			marketingGuidance,
		);
	} catch (error) {
		return {
			post_id: post.id,
			revision_id: revision.id,
			position: revision.position,
			attempts: 0,
			stage: "quality",
			findings: [errorFinding(error)],
		};
	}
	const plan =
		options.plans?.get(post.id) ?? options.plans?.get(post.social_account_id);
	const knowledge = plan
		? planKnowledge(guidance.entries, plan.knowledge, plan.owner, post)
		: guidance.entries;
	const result = await withReference(task, adapters, (reference) =>
		reviseSlide(task, options, adapters, knowledge, reference),
	);
	const details = {
		post_id: post.id,
		revision_id: revision.id,
		position: revision.position,
		attempts: result.attempts,
	};
	if ("findings" in result)
		return { ...details, stage: "quality", findings: result.findings };
	const { file } = result;
	let stage: Failure["stage"] = "upload";
	try {
		const { document_id } = await intake(
			`/intake/media?name=${encodeURIComponent(file.name)}`,
			uploadedMedia,
			{
				method: "POST",
				headers: {
					"Content-Type": file.contentType,
					"Content-Length": String(file.bytes.byteLength),
				},
				body: file.bytes,
			},
		);
		stage = "attach";
		await intake(
			`/intake/posts/${post.id}/media`,
			postShape,
			jsonPost({
				position: revision.position,
				document_id,
				guidance_hash: guidance.hash,
			}),
		);
	} catch (error) {
		return { ...details, stage, findings: [errorFinding(error)] };
	}
}

export async function runVisualRevisions(
	intake: Intake,
	options: Options,
	adapters: Adapters,
) {
	const tasks = await collectOpenRevisions(
		intake,
		options.weeks ?? centralWeeks(options.now ?? new Date()),
	);
	const limit = options.maxConsecutiveFailures ?? 3;
	const counts = (await options.failures?.read()) ?? {};
	const remaining: FailureCounts = {};
	const failed: Failure[] = [];
	const paused: Paused[] = [];
	for (const task of tasks) {
		const { post, revision } = task;
		const key = failureKey(revision);
		const failures = counts[key] ?? 0;
		if (failures >= limit) {
			remaining[key] = failures;
			paused.push({
				post_id: post.id,
				revision_id: revision.id,
				position: revision.position,
				status: "paused_after_failures",
				failures,
			});
			continue;
		}
		const failure = await replaceSlide(task, options, adapters, intake);
		if (failure) {
			failed.push(failure);
			remaining[key] = failures + 1;
		}
	}
	// Only open, unchanged requests keep a count, so an edited or new request starts fresh.
	await options.failures?.write(remaining);
	return {
		processed: tasks.length,
		replaced: tasks.length - failed.length - paused.length,
		failed,
		paused,
	};
}
