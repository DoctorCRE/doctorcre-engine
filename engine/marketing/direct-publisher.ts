import type { Selectable, Transaction } from "kysely";
import { z } from "zod";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import { type MediaSigner, signedMediaUrl } from "../post-media.ts";
import type { WriterEnv } from "../save.ts";
import { brandFirewall, readBrandTerms } from "./brand-firewall.ts";
import type {
	ByteMedia,
	MediaRange,
	PlatformAdapter,
	PostFormat,
	StreamMedia,
	UrlMedia,
} from "./platforms/adapter.ts";
import { linkedinAdapter } from "./platforms/linkedin.ts";
import { facebookAdapter, instagramAdapter } from "./platforms/meta.ts";
import { platformRefusals } from "./platforms/rules.ts";
import { xAdapter } from "./platforms/x.ts";
import {
	freshToken,
	NeedsSignIn,
	RefreshInFlight,
	type SocialToken,
} from "./social-token.ts";

const minute = 60_000;
const prepareWindow = 60 * minute;
const mediaDeadline = 15 * minute;
const deliveryDeadline = 30 * minute;

type Decision = {
	external_publisher: string | null;
	status: string;
	scheduled_at: string;
	now: string;
	has_media: boolean;
	prepared: boolean;
	media_ready: boolean;
	signed_in: boolean;
};

export function nextAction({
	external_publisher,
	status,
	scheduled_at,
	now,
	has_media,
	prepared,
	media_ready,
	signed_in,
}: Decision) {
	if (external_publisher !== null) return "skip";
	const late = Date.parse(now) - Date.parse(scheduled_at);
	if (status === "publishing")
		return late >= deliveryDeadline ? "fail:delivery_unconfirmed" : "wait";
	if (status !== "scheduled") return "skip";
	if (late < -prepareWindow) return "wait";
	if (has_media && !prepared) {
		if (signed_in) return "prepare";
		return late >= 0 ? "fail:needs_sign_in" : "wait";
	}
	if (late < 0) return "wait";
	if (!signed_in) return "fail:needs_sign_in";
	if (has_media && !media_ready)
		return late >= mediaDeadline ? "fail:media_not_ready" : "wait";
	return "claim";
}

type PublisherBindings = WriterEnv["Bindings"] &
	Parameters<typeof freshToken>[0] &
	Partial<MediaSigner> & {
		POST_MEDIA?: {
			get(
				key: string,
				options?: { range: MediaRange },
			): Promise<Pick<R2ObjectBody, "arrayBuffer" | "body" | "size"> | null>;
			head(key: string): Promise<Pick<R2Object, "size"> | null>;
		};
	};

type MediaFile = Pick<DB["post_media"], "document_id" | "content_type">;
type PostPayload = Omit<Parameters<typeof linkedinAdapter.send>[0], "format">;
type Upload<Media> = (
	media: Media[],
) => ReturnType<PlatformAdapter<Media, PostFormat>["prepare"]>;

const destination = z.discriminatedUnion("platform", [
	z.object({
		platform: z.literal("linkedin"),
		format: z.enum(["text", "photo", "photo_set", "document", "video"]),
	}),
	z.object({
		platform: z.literal("facebook"),
		format: z.enum(["text", "photo", "photo_set", "video"]),
	}),
	z.object({
		platform: z.literal("instagram"),
		format: z.enum(["photo", "photo_set", "video"]),
	}),
	z.object({
		platform: z.literal("x"),
		format: z.enum(["text", "photo", "photo_set"]),
	}),
]);
const handoff = z.object({ ids: z.array(z.string().min(1)) });

function platformCalls(
	env: PublisherBindings,
	target: z.infer<typeof destination>,
	payload: PostPayload,
	fetcher: typeof fetch,
	at: Date,
) {
	function use<Media, Format extends PostFormat>(
		adapter: PlatformAdapter<Media, Format>,
		format: Format,
		prepare: (
			files: MediaFile[],
			upload: Upload<Media>,
		) => ReturnType<Upload<Media>>,
	) {
		const post = { ...payload, format };
		return {
			prepare: (files: MediaFile[]) =>
				prepare(files, (media) => adapter.prepare({ ...post, media }, fetcher)),
			readiness: () => adapter.mediaReady?.(post, fetcher),
			send: () => adapter.send(post, fetcher),
		};
	}

	async function prepareBytes(
		files: MediaFile[],
		upload: Upload<ByteMedia>,
	): ReturnType<Upload<ByteMedia>> {
		const ids: string[] = [];
		// Release each file before loading the next so a photo set fits in the Worker.
		for (const { document_id, content_type } of files) {
			const file = await env.POST_MEDIA?.get(document_id);
			if (!file) throw new Error("Post media unavailable");
			const bytes = new Uint8Array(await file.arrayBuffer());
			const result = await upload([{ content_type, bytes }]);
			if (result.kind !== "prepared") return result;
			ids.push(...result.ids);
		}
		return { kind: "prepared", ids };
	}

	function prepareStreams(files: MediaFile[], upload: Upload<StreamMedia>) {
		return upload(
			files.map(({ document_id, content_type }) => ({
				content_type,
				async getSize() {
					const file = await env.POST_MEDIA?.head(document_id);
					if (!file) throw new Error("Post media unavailable");
					return file.size;
				},
				async open(range) {
					const file = await env.POST_MEDIA?.get(
						document_id,
						range && { range },
					);
					if (!file) throw new Error("Post media unavailable");
					return file;
				},
			})),
		);
	}

	async function url({ document_id, content_type }: MediaFile) {
		const {
			R2_ACCOUNT_ID,
			R2_ACCESS_KEY_ID,
			R2_SECRET_ACCESS_KEY,
			POST_MEDIA_BUCKET,
		} = env;
		if (
			!R2_ACCOUNT_ID ||
			!R2_ACCESS_KEY_ID ||
			!R2_SECRET_ACCESS_KEY ||
			!POST_MEDIA_BUCKET
		)
			throw new Error("Post media signer unavailable");
		const signer = {
			R2_ACCOUNT_ID,
			R2_ACCESS_KEY_ID,
			R2_SECRET_ACCESS_KEY,
			POST_MEDIA_BUCKET,
		};
		return { content_type, url: await signedMediaUrl(signer, document_id, at) };
	}

	async function prepareUrls(files: MediaFile[], upload: Upload<UrlMedia>) {
		return upload(await Promise.all(files.map(url)));
	}

	switch (target.platform) {
		case "linkedin":
			return use(linkedinAdapter, target.format, prepareStreams);
		case "facebook":
			return use(facebookAdapter, target.format, prepareUrls);
		case "instagram":
			return use(instagramAdapter, target.format, prepareUrls);
		case "x":
			return use(xAdapter, target.format, prepareBytes);
	}
}

function claim(tx: Transaction<DB>, id: string) {
	return tx
		.updateTable("post")
		.set({ status: "publishing" })
		.where("id", "=", id)
		.where("status", "=", "scheduled")
		.returning("id")
		.executeTakeFirst();
}

function fail(tx: Transaction<DB>, id: string, reason: string) {
	return tx
		.updateTable("post")
		.set({ status: "failed", reason })
		.where("id", "=", id)
		.where("status", "=", "publishing")
		.execute();
}

type Candidate = Pick<
	Selectable<DB["post"]>,
	"id" | "status" | "scheduled_at" | "social_account_id"
>;
type Send = ReturnType<typeof platformCalls>["send"];

async function finishClaim(
	tx: Transaction<DB>,
	id: string,
	reason: string | undefined,
	send: Send | undefined,
) {
	if (!(await claim(tx, id))) return;
	if (reason) await fail(tx, id, reason);
	else return send;
}

async function preparePost(
	tx: Transaction<DB>,
	platform: ReturnType<typeof platformCalls>,
	id: string,
	version: number,
	files: MediaFile[],
) {
	const result = await platform.prepare(files);
	if (result.kind === "refused") return "media_refused";
	if (result.kind === "prepared") {
		await tx
			.insertInto("post_handoff")
			.values({
				post_id: id,
				action: "prepare",
				text_version: version,
				external_id: JSON.stringify({ ids: result.ids }),
			})
			.execute();
	}
}

async function refusalReason(
	tx: Transaction<DB>,
	input: Parameters<typeof platformRefusals>[0],
) {
	return brandFirewall({ ...input, brand: await readBrandTerms(tx) }).length
		? "brand_firewall"
		: platformRefusals(input)[0];
}

async function decide(
	tx: Transaction<DB>,
	env: PublisherBindings,
	candidate: Candidate,
	candidateToken: SocialToken | null,
	at: Date,
	fetcher: typeof fetch,
): Promise<Send | undefined> {
	const { id } = candidate;
	// Keep two prepares from uploading the same version concurrently.
	const post = await tx
		.selectFrom("post")
		.select([
			"social_account_id",
			"status",
			"scheduled_at",
			"external_publisher",
			"platform",
			"format",
			"x_reply_to",
		])
		.where("id", "=", id)
		.where("external_publisher", "is", null)
		.where("status", "=", candidate.status)
		.where("paused_at", "is", null)
		.where((eb) =>
			eb.not(
				eb.exists(
					eb
						.selectFrom("post_visual_revision")
						.whereRef("post_visual_revision.post_id", "=", "post.id")
						.where("post_visual_revision.status", "=", "open"),
				),
			),
		)
		.forUpdate()
		.executeTakeFirst();
	if (!post) return;

	const decision = {
		...post,
		now: at.toISOString(),
		has_media: false,
		prepared: false,
		media_ready: false,
		signed_in: false,
	};
	if (post.status === "publishing") {
		if (nextAction(decision) === "fail:delivery_unconfirmed")
			await fail(tx, id, "delivery_unconfirmed");
		return;
	}

	const latest = await tx
		.selectFrom("post_text")
		.select(["version", "body"])
		.where("post_id", "=", id)
		.orderBy("version", "desc")
		.executeTakeFirstOrThrow();
	const files = await tx
		.selectFrom("post_media")
		.select(["document_id", "content_type"])
		.where("post_id", "=", id)
		.orderBy("position")
		.execute();
	const prepared = await tx
		.selectFrom("post_handoff")
		.select("external_id")
		.where("post_id", "=", id)
		.where("action", "=", "prepare")
		.where("text_version", "=", latest.version)
		.executeTakeFirst();
	const token =
		post.social_account_id === candidate.social_account_id
			? candidateToken
			: null;
	const platform =
		token &&
		platformCalls(
			env,
			destination.parse(post),
			{
				platform_account_id: token.platform_account_id,
				token: token.access_token,
				text: latest.body,
				x_reply_to: post.x_reply_to,
				media_ids: prepared
					? handoff.parse(JSON.parse(prepared.external_id)).ids
					: [],
			},
			fetcher,
			at,
		);

	const readiness =
		prepared && at.getTime() >= Date.parse(post.scheduled_at)
			? await platform?.readiness()
			: undefined;
	const action = nextAction({
		...decision,
		has_media: files.length > 0,
		prepared: !!prepared,
		media_ready: !!prepared && (!readiness || readiness.kind === "ready"),
		signed_in: !!token,
	});

	let reason: string | undefined;
	if (readiness?.kind === "refused") {
		reason = "media_refused";
	} else if (
		action === "fail:needs_sign_in" ||
		action === "fail:media_not_ready"
	) {
		reason = action.slice("fail:".length);
	} else if (platform && action === "prepare") {
		reason = await preparePost(tx, platform, id, latest.version, files);
	} else if (token && action === "claim") {
		reason = await refusalReason(tx, {
			platform: post.platform,
			format: post.format,
			text: latest.body,
			media_count: files.length,
			long_posts: token.long_posts,
		});
	} else {
		return;
	}

	if (reason || action === "claim")
		return finishClaim(tx, id, reason, platform?.send);
}

const candidatePageSize = 100;

function candidatePage(
	connection: string,
	horizon: string,
	after: Candidate | undefined,
) {
	return nextTransaction(connection, "job", (tx) => {
		const page = tx
			.selectFrom("post")
			.select(["id", "status", "scheduled_at", "social_account_id"])
			.where("external_publisher", "is", null)
			.where((eb) =>
				eb.or([
					eb.and([
						eb("status", "=", "scheduled"),
						eb("scheduled_at", "<=", horizon),
					]),
					eb("status", "=", "publishing"),
				]),
			)
			.orderBy("scheduled_at")
			.orderBy("id")
			.limit(candidatePageSize);
		return (
			after
				? page.where(({ eb, refTuple, tuple }) =>
						eb(
							refTuple("scheduled_at", "id"),
							">",
							tuple(after.scheduled_at, after.id),
						),
					)
				: page
		).execute();
	});
}

async function loadCandidateToken(
	env: PublisherBindings,
	connection: string,
	candidate: Candidate,
): Promise<{ skip: true } | { skip: false; token: SocialToken | null }> {
	if (candidate.status !== "scheduled") return { skip: false, token: null };
	try {
		return {
			skip: false,
			token: await freshToken(env, connection, candidate.social_account_id),
		};
	} catch (error) {
		if (error instanceof RefreshInFlight) return { skip: true };
		if (error instanceof NeedsSignIn) return { skip: false, token: null };
		throw error;
	}
}

async function publishCandidates(
	connection: string,
	env: PublisherBindings,
	candidates: Candidate[],
	clock: () => Date,
	fetcher: typeof fetch,
) {
	for (const candidate of candidates) {
		try {
			const loaded = await loadCandidateToken(env, connection, candidate);
			if (loaded.skip) continue;
			const send = await nextTransaction(connection, "save", async (tx) => {
				await stampNextSave(tx, { job: "publisher" });
				return decide(tx, env, candidate, loaded.token, clock(), fetcher);
			});
			if (!send) continue;
			const result = await send();
			if (result.kind === "unconfirmed") continue;
			const publishedAt = clock().toISOString();
			await nextTransaction(connection, "save", async (tx) => {
				await stampNextSave(tx, { job: "publisher" });
				if (result.kind === "refused") {
					await fail(tx, candidate.id, result.reason);
				} else {
					await tx
						.updateTable("post")
						.set({
							status: "published",
							platform_post_id: result.platform_post_id,
							published_at: publishedAt,
						})
						.where("id", "=", candidate.id)
						.where("status", "=", "publishing")
						.execute();
				}
			});
		} catch (error) {
			console.warn("Direct publisher post failed:", {
				post_id: candidate.id,
				error: failureKind(error),
			});
		}
	}
}

export async function runDirectPublisher(
	env: PublisherBindings,
	at?: Date,
	fetcher: typeof fetch = fetch,
) {
	const connection = env.DATABASE_WRITER?.connectionString;
	if (!connection) return;
	const clock = () => at ?? new Date();
	const horizon = new Date(clock().getTime() + prepareWindow).toISOString();
	let after: Candidate | undefined;
	for (;;) {
		const candidates = await candidatePage(connection, horizon, after);
		await publishCandidates(connection, env, candidates, clock, fetcher);
		if (candidates.length < candidatePageSize) return;
		after = candidates.at(-1);
	}
}
