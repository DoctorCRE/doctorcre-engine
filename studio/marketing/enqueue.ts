import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import { z } from "zod";
import { brandFirewall } from "../../engine/marketing/brand-firewall.ts";
import { postLinks } from "../../engine/marketing/links.ts";
import { platformRefusals } from "../../engine/marketing/platforms/rules.ts";
import { type Intake, intakeClient } from "./intake.ts";
import {
	aiPatternFindings,
	copyBlock,
	facebookHookFindings,
	linkFindings,
	platformCtaFindings,
	type Receipt,
	receipt,
	videoLayoutFindings,
	voiceRule,
	writingFindings,
	xQualityFindings,
} from "./quality.ts";
import { centralMonday, type SlotDrafter, slotDrafter } from "./runtime.ts";
import { newPosts, slot } from "./weekly.ts";

const nonblank = z.string().regex(/\S/);
const format = z.enum(["text", "photo", "photo_set", "document", "video"]);
const platform = z.enum(["linkedin", "instagram", "facebook", "x"]);

const ideaScope = z.union([
	z.strictObject({ practice_type: nonblank }),
	z.strictObject({ practice_stage: nonblank }),
	z.strictObject({ market_id: z.uuid() }),
]);
const ideaSource = z.union([
	z.strictObject({ item_id: z.uuid() }),
	z.strictObject({ spike_key: nonblank }),
]);

const enqueueRequest = z.strictObject({
	id: z.uuid().optional(),
	social_account_id: z.uuid(),
	guidance_hash: z.hash("sha256").optional(),
	platform,
	format,
	scheduled_at: z.iso.datetime({ offset: true }),
	text: nonblank,
	citations: copyBlock.shape.citations.default([]),
	media_paths: z.array(nonblank).default([]),
	idea: z
		.strictObject({
			id: z.uuid().optional(),
			angle: nonblank,
			hook: nonblank,
			pillar: nonblank,
			builds_on_idea_id: z.uuid().nullish(),
			what_changed: z.string().nullish(),
			is_exploration: z.boolean().optional(),
			scope: z.array(ideaScope).optional(),
			sources: z.array(ideaSource).optional(),
		})
		.transform((idea) => ({
			...idea,
			is_exploration: idea.is_exploration ?? idea.builds_on_idea_id == null,
		}))
		.refine(
			(idea) =>
				idea.is_exploration ||
				(idea.builds_on_idea_id != null &&
					idea.builds_on_idea_id !== idea.id &&
					/\S/.test(idea.what_changed ?? "")),
			"An idea is an exploration or names another parent idea and what changed",
		),
	links: postLinks,
	brand_terms: z.array(nonblank).default([]),
	voice: z.array(voiceRule).default([]),
});
type Spec = z.infer<typeof enqueueRequest>;

const mediaTypes = new Map([
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".png", "image/png"],
	[".pdf", "application/pdf"],
	[".mp4", "video/mp4"],
]);
const formatTypes: Record<Spec["format"], readonly string[]> = {
	text: [],
	photo: ["image/jpeg", "image/png"],
	photo_set: ["image/jpeg", "image/png"],
	document: ["application/pdf"],
	video: ["video/mp4"],
};
const offered: Record<Spec["platform"], readonly Spec["format"][]> = {
	x: ["text", "photo", "photo_set"],
	linkedin: ["text", "photo", "photo_set", "document", "video"],
	facebook: ["text", "photo", "photo_set", "video"],
	instagram: ["photo", "photo_set", "video"],
};
const emDash = { banned_openers: [], banned_patterns: ["—"] };
const provider = "studio/enqueue";

type MediaFile = {
	path: string;
	name: string;
	contentType: string;
	size: number;
};

// Shapes a hash as an RFC 9562 version 8 UUID so a retry reuses every key.
function derivedUuid(...parts: string[]) {
	const hex = createHash("sha256").update(parts.join("\0")).digest("hex");
	const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 3) | 8).toString(
		16,
	);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function mediaCountFindings({ format, media_paths }: Spec) {
	const count = media_paths.length;
	if (format === "text") return count ? ["Text posts carry no media"] : [];
	if (format === "photo_set")
		return count < 2 ? ["A photo set needs at least two images"] : [];
	return count === 1 ? [] : [`A ${format} post needs exactly one file`];
}

async function inspectMedia(spec: Spec) {
	const files: MediaFile[] = [];
	const findings: string[] = [];
	for (const path of spec.media_paths) {
		const name = basename(path);
		const contentType = mediaTypes.get(extname(path).toLowerCase());
		const size = await stat(path).then(
			(info) => (info.isFile() ? info.size : undefined),
			() => undefined,
		);
		if (size === undefined) findings.push(`${name}: file not found`);
		else if (size === 0) findings.push(`${name}: file is empty`);
		if (!contentType) {
			findings.push(`${name}: use a .jpg, .jpeg, .png, .pdf or .mp4 file`);
			continue;
		}
		if (!formatTypes[spec.format].includes(contentType))
			findings.push(`${name}: ${contentType} does not fit a ${spec.format}`);
		if (
			spec.platform === "instagram" &&
			contentType !== "image/jpeg" &&
			(spec.format === "photo" || spec.format === "photo_set")
		)
			findings.push(`${name}: Instagram photos must be JPEG`);
		if (
			spec.platform === "linkedin" &&
			spec.format === "document" &&
			(size ?? 0) >= 100_000_000
		)
			findings.push(`${name}: LinkedIn documents must be under 100 MB`);
		if (size) files.push({ path, name, contentType, size });
	}
	return { files, findings };
}

function copyFindings(spec: Spec) {
	const placeholders = spec.links.map(({ placeholder }) => placeholder);
	const blocks = [{ text: spec.text, citations: spec.citations }];
	const lint = [
		...writingFindings(
			blocks,
			[emDash, ...spec.voice],
			new Set(spec.citations.map(({ source }) => source)),
			placeholders,
		),
		...aiPatternFindings(blocks, placeholders),
		...platformCtaFindings(spec.platform, blocks),
	];
	if (spec.platform === "facebook")
		lint.push(...facebookHookFindings(spec.text, placeholders));
	if (spec.platform === "x")
		lint.push(...xQualityFindings({ text: spec.text, placeholders }));
	const firewall = [
		...linkFindings(blocks),
		...brandFirewall({
			platform: spec.platform,
			text: spec.text,
			brand: { company_terms: spec.brand_terms, x_handles: [] },
		}).map((finding) => `Brand firewall: ${finding}`),
		...platformRefusals({
			platform: spec.platform,
			format: spec.format,
			text: spec.text,
			media_count: spec.media_paths.length,
			long_posts: false,
		}).map((refusal) => `Platform rule: ${refusal.replaceAll("_", " ")}`),
		...(offered[spec.platform].includes(spec.format)
			? []
			: [`${spec.platform} does not offer ${spec.format} posts`]),
		...(new Set(placeholders).size === placeholders.length &&
		placeholders.every((placeholder) => spec.text.includes(placeholder))
			? []
			: ["Each link placeholder appears once in the list and in the text"]),
		...mediaCountFindings(spec),
	];
	return { lint, firewall };
}

async function preflight(
	spec: Spec,
	videoLayout: (path: string) => Promise<string[]> = videoLayoutFindings,
) {
	const { lint, firewall } = copyFindings(spec);
	const media = await inspectMedia(spec);
	firewall.push(...media.findings);
	const video = media.files.find(
		({ contentType }) => contentType === "video/mp4",
	);
	return {
		files: media.files,
		checks: [
			receipt("writing_lint", 1, provider, lint),
			receipt("compliance_firewall", 1, provider, firewall),
			...(video && !firewall.length
				? [
						receipt(
							"visual_layout",
							1,
							"studio/ffmpeg",
							await videoLayout(video.path),
						),
					]
				: []),
		],
	};
}

type Result =
	| { status: "refused"; findings: string[] }
	| {
			status: "dry_run";
			post_id: string;
			media_count: number;
			bytes_total: number;
			checks: Receipt[];
	  }
	| { status: "enqueued"; post_id: string }
	| { status: "skipped"; post_id: string; findings: string[] };

function seedDraft(spec: Spec, postId: string) {
	const { builds_on_idea_id, what_changed, ...idea } = spec.idea;
	return {
		idea: {
			...idea,
			id: idea.id ?? derivedUuid("idea", postId),
			scope: idea.scope ?? [],
			sources: idea.sources ?? [],
			...(builds_on_idea_id && { builds_on_idea_id }),
			...(what_changed && { what_changed }),
		},
		caption: { text: spec.text, citations: spec.citations },
		slides: [],
		links: spec.links,
	};
}

// A banked post is the first attempt of a weekly slot: it is saved only after the
// full checks pass, with Doc rewrites and a fresh idea when it does not (owner ruling 2026-12-20).
export async function enqueuePost(
	intake: Intake,
	input: unknown,
	options: {
		dryRun?: boolean;
		videoLayout?: (path: string) => Promise<string[]>;
		drafter?: SlotDrafter;
		now?: Date;
	} = {},
): Promise<Result> {
	const parsed = enqueueRequest.safeParse(input);
	if (!parsed.success)
		return {
			status: "refused",
			findings: parsed.error.issues.map(
				({ path, message }) => `${path.join(".") || "spec"}: ${message}`,
			),
		};
	const spec = parsed.data;
	const { files, checks } = await preflight(spec, options.videoLayout);
	const findings = checks.flatMap((check) => check.findings);
	if (findings.length) return { status: "refused", findings };
	const postId =
		spec.id ??
		derivedUuid("post", spec.social_account_id, spec.scheduled_at, spec.text);
	if (options.dryRun)
		return {
			status: "dry_run",
			post_id: postId,
			media_count: files.length,
			bytes_total: files.reduce((total, { size }) => total + size, 0),
			checks,
		};
	if (!options.drafter)
		throw new Error(
			"A live enqueue drafts with the weekly plan: --plan <plan.json>",
		);
	const partner = options.drafter.partnerOf(spec.social_account_id);
	if (!partner)
		return {
			status: "refused",
			findings: ["social_account_id: no weekly plan drafts for this account"],
		};
	const posts = newPosts(intake);
	const result = await options.drafter.run(
		intake,
		partner,
		centralMonday(new Date(spec.scheduled_at)),
		[
			slot.parse({
				id: postId,
				social_account_id: spec.social_account_id,
				scheduled_at: spec.scheduled_at,
				platform: spec.platform,
				format: spec.format,
				brand_terms: spec.brand_terms,
				media: files.map(({ path, contentType }) => ({
					file: path,
					content_type: contentType,
					origin: "local",
				})),
			}),
		],
		options.now ?? new Date(),
		{
			seeds: new Map([[postId, seedDraft(spec, postId)]]),
			store: {
				...posts,
				mediaKey: (index, bytes) =>
					derivedUuid(
						"media",
						postId,
						`${index}`,
						createHash("sha256").update(bytes).digest("hex"),
					),
				// Unchanged banked text keeps the guidance it was written against.
				save: (post) =>
					posts.save(
						spec.guidance_hash && post.text === spec.text
							? { ...post, guidance_hash: spec.guidance_hash }
							: post,
					),
			},
		},
	);
	const [skipped] = result.skipped;
	return skipped
		? { status: "skipped", post_id: postId, findings: skipped.findings }
		: { status: "enqueued", post_id: postId };
}

const offline: Intake = async () => {
	throw new Error("A dry run makes no requests");
};

export async function enqueueFile(
	file: string,
	options: { dryRun: boolean; intake: () => Intake; drafter?: SlotDrafter },
) {
	const specs: unknown[] = [JSON.parse(await readFile(file, "utf8"))].flat();
	const resolved = specs.map((spec) => {
		const parsed = enqueueRequest.safeParse(spec);
		if (!parsed.success) return spec;
		const media_paths = parsed.data.media_paths.map((path) =>
			resolve(dirname(file), path),
		);
		return { ...parsed.data, media_paths };
	});
	const checked = [];
	for (const spec of resolved)
		checked.push(await enqueuePost(offline, spec, { dryRun: true }));
	if (options.dryRun || checked.some(({ status }) => status === "refused"))
		return checked;
	const intake = options.intake();
	const { drafter } = options;
	const results: (Result | { status: "failed"; error: string })[] = [];
	for (const spec of resolved) {
		try {
			results.push(
				await enqueuePost(intake, spec, { ...(drafter && { drafter }) }),
			);
		} catch (error) {
			results.push({
				status: "failed",
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return results;
}

async function main(args: string[]) {
	const dryRun = args.includes("--dry-run");
	const planAt = args.indexOf("--plan");
	const plan = planAt >= 0 ? args[planAt + 1] : undefined;
	const files = args.filter(
		(arg, index) =>
			arg !== "--dry-run" && index !== planAt && index !== planAt + 1,
	);
	if (files.length !== 1 || !files[0] || (!dryRun && !plan))
		throw new Error(
			"Usage: node studio/marketing/enqueue.ts <spec.json> (--plan <plan.json> | --dry-run)",
		);
	const results = await enqueueFile(files[0], {
		dryRun,
		intake: () => intakeClient(process.env),
		...(plan && {
			drafter: slotDrafter(JSON.parse(await readFile(plan, "utf8"))),
		}),
	});
	process.stdout.write(`${JSON.stringify(results, null, "\t")}\n`);
	if (
		results.some(({ status }) =>
			["refused", "failed", "skipped"].includes(status),
		)
	)
		process.exitCode = 1;
}

if (import.meta.main) await main(process.argv.slice(2));
