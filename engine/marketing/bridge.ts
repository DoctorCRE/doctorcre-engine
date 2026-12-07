import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import { type MediaSigner, signedMediaUrl } from "../post-media.ts";

import { credentialMap } from "./credential-map.ts";

type BridgeBindings = Partial<MediaSigner> & {
	DATABASE_WRITER?: { connectionString: string };
	BLOTATO_API_KEY?: string;
	BLOTATO_API_KEYS?: string;
};

const minute = 60_000;
const reviewWindow = 60 * minute;
const deliveryWait = 15 * minute;
const deliveryDeadline = 120 * minute;
const nonblank = z.string().trim().min(1);
const accountList = z.object({
	items: z.array(z.object({ id: nonblank, username: z.string().nullish() })),
});
const pageList = z.object({ items: z.array(z.object({ id: nonblank })) });
const mediaUpload = z.object({ url: z.url() });
const submission = z.object({ postSubmissionId: nonblank });
const handoffId = z.object({ submissionId: nonblank, scheduleId: nonblank });
const scheduleList = z.object({
	items: z.array(
		z.object({
			id: nonblank,
			scheduledAt: z.iso.datetime({ offset: true }),
			draft: z.object({
				accountId: nonblank,
				content: z.object({
					platform: nonblank,
					text: z.string(),
					mediaUrls: z.array(z.string()),
				}),
				target: z.object({ pageId: z.string().nullish() }),
			}),
		}),
	),
	cursor: z.string().nullish(),
});
const delivery = z.discriminatedUnion("status", [
	z.object({ status: z.literal(["in-progress", "scheduled"]) }),
	z.object({ status: z.literal("failed"), errorMessage: nonblank }),
	z.object({
		status: z.literal("published"),
		platform_post_id: nonblank.optional(),
		postSubmissionId: nonblank.optional(),
		publicUrl: z.url().optional(),
		published_at: z.iso.datetime({ offset: true }).nullish(),
	}),
]);

class SchedulerError extends Error {}

async function request(
	apiKey: string,
	fetcher: typeof fetch,
	path: string,
	init?: RequestInit,
) {
	if (!apiKey) throw new SchedulerError("blotato_key_unavailable");
	const response = await fetcher(
		new URL(`https://backend.blotato.com/v2${path}`),
		{
			...init,
			headers: {
				"blotato-api-key": apiKey,
				"Content-Type": "application/json",
			},
			redirect: "manual",
			signal: AbortSignal.timeout(10_000),
		},
	).catch(() => {
		throw new SchedulerError("blotato_unreachable");
	});
	if (!response.ok && !(init?.method === "DELETE" && response.status === 404))
		throw new SchedulerError(`blotato_http_${response.status}`);
	return response;
}

async function parse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
	const raw: unknown = await response.json().catch(() => undefined);
	const parsed = schema.safeParse(raw);
	if (!parsed.success) throw new SchedulerError("invalid_blotato_response");
	return parsed.data;
}

async function lockPost(tx: Transaction<DB>, id: string) {
	return tx
		.selectFrom("post as p")
		.innerJoin("social_account as a", "a.id", "p.social_account_id")
		.innerJoin("party as owner", "owner.id", "a.owner_party_id")
		.leftJoin("app_user as owner_user", "owner_user.id", "owner.id")
		.select([
			"p.id",
			"p.status",
			"p.platform",
			"a.handle",
			"a.platform_account_id",
			"owner.kind as owner_kind",
			"owner_user.slug as owner_slug",
		])
		.select(sql<string>`p.scheduled_at::text`.as("scheduled_at"))
		.where("p.external_publisher", "=", "blotato")
		.where("p.id", "=", id)
		.forUpdate("p")
		.executeTakeFirst();
}

type BridgePost = NonNullable<Awaited<ReturnType<typeof lockPost>>>;
type SubmittedPost = {
	post_id: string;
	text_version: number;
	external_id: string;
};
type ScheduleTarget = { accountId: string; pageId?: string };

async function scheduleFor(
	tx: Transaction<DB>,
	send: ReturnType<typeof scheduler>,
	post: BridgePost,
	submitted: SubmittedPost,
	target?: ScheduleTarget,
) {
	const { submissionId, scheduleId: cached } = decodeHandoff(
		submitted.external_id,
	);
	if (cached) return { submissionId, scheduleId: cached };

	const { accountId, pageId } = target ?? (await send.target(post));
	const { body, media_count } = await tx
		.selectFrom("post_text")
		.select("body")
		.select(
			sql<number>`(select count(*)::int from post_media where post_id = ${post.id})`.as(
				"media_count",
			),
		)
		.where("post_id", "=", post.id)
		.where("version", "=", submitted.text_version)
		.executeTakeFirstOrThrow();
	const scheduledTime = Date.parse(post.scheduled_at);
	const matched: string[] = [];
	let cursor: string | null | undefined;
	do {
		const query = new URLSearchParams({ limit: "50" });
		if (cursor) query.set("cursor", cursor);
		const page = await parse(
			await send.request(`/schedules?${query}`),
			scheduleList,
		);
		for (const entry of page.items) {
			if (entry.id === submissionId)
				return { submissionId, scheduleId: entry.id };
			if (
				Date.parse(entry.scheduledAt) === scheduledTime &&
				entry.draft.accountId === accountId &&
				(entry.draft.target.pageId ?? undefined) === pageId &&
				entry.draft.content.platform === post.platform &&
				entry.draft.content.text === body &&
				entry.draft.content.mediaUrls.length === media_count
			)
				matched.push(entry.id);
		}
		cursor = page.cursor;
	} while (cursor);
	const [scheduleId] = matched;
	if (matched.length !== 1 || !scheduleId)
		throw new SchedulerError("blotato_schedule_unresolved");
	return { submissionId, scheduleId };
}

function scheduler(apiKey: string, fetcher: typeof fetch) {
	const send = (path: string, init?: RequestInit) =>
		request(apiKey, fetcher, path, init);
	return {
		request: send,
		async target(post: BridgePost) {
			const accounts = await parse(
				await send(
					`/users/me/accounts?platform=${encodeURIComponent(post.platform)}`,
				),
				accountList,
			);
			if (
				post.platform === "facebook" ||
				(post.platform === "linkedin" && post.owner_kind === "company")
			) {
				const owners: string[] = [];
				for (const { id } of accounts.items) {
					const pages = await parse(
						await send(
							`/users/me/accounts/${encodeURIComponent(id)}/subaccounts`,
						),
						pageList,
					);
					if (pages.items.some((p) => p.id === post.platform_account_id))
						owners.push(id);
				}
				const [accountId] = owners;
				if (accountId && owners.length === 1 && post.platform_account_id)
					return { accountId, pageId: post.platform_account_id };
			} else {
				const accountId =
					post.platform === "linkedin"
						? post.platform_account_id?.trim()
						: undefined;
				const handle = post.handle.replace(/^@/, "").toLowerCase();
				const matches = accounts.items.filter((a) =>
					accountId ? a.id === accountId : a.username?.toLowerCase() === handle,
				);
				const [account] = matches;
				if (account && matches.length === 1) return { accountId: account.id };
			}
			throw new SchedulerError("blotato_destination_unresolved");
		},
	};
}

async function handoffMedia(
	tx: Transaction<DB>,
	env: BridgeBindings,
	send: ReturnType<typeof scheduler>,
	id: string,
	at: Date,
) {
	const media = await tx
		.selectFrom("post_media")
		.select("document_id")
		.where("post_id", "=", id)
		.orderBy("position")
		.execute();
	const {
		R2_ACCOUNT_ID,
		R2_ACCESS_KEY_ID,
		R2_SECRET_ACCESS_KEY,
		POST_MEDIA_BUCKET,
	} = env;
	if (!media.length) return [];
	if (
		!R2_ACCOUNT_ID ||
		!R2_ACCESS_KEY_ID ||
		!R2_SECRET_ACCESS_KEY ||
		!POST_MEDIA_BUCKET
	)
		throw new SchedulerError("post_media_signer_unavailable");
	const signer = {
		R2_ACCOUNT_ID,
		R2_ACCESS_KEY_ID,
		R2_SECRET_ACCESS_KEY,
		POST_MEDIA_BUCKET,
	};
	const urls: string[] = [];
	for (const { document_id } of media) {
		const url = await signedMediaUrl(signer, document_id, at);
		const uploaded = await parse(
			await send.request("/media", {
				method: "POST",
				body: JSON.stringify({ url }),
			}),
			mediaUpload,
		);
		urls.push(uploaded.url);
	}
	return urls;
}

function decodeHandoff(id: string) {
	return id.startsWith("{")
		? handoffId.parse(JSON.parse(id))
		: { submissionId: id, scheduleId: undefined };
}

async function closeHandoff(
	tx: Transaction<DB>,
	send: ReturnType<typeof scheduler>,
	post: BridgePost,
	submitted: SubmittedPost,
) {
	const { scheduleId } = await scheduleFor(tx, send, post, submitted);
	await send.request(`/schedules/${encodeURIComponent(scheduleId)}`, {
		method: "DELETE",
	});
	await tx
		.insertInto("post_handoff")
		.values({ ...submitted, action: "cancel" })
		.execute();
}

function publicPostId(post: BridgePost, url: string) {
	if (post.platform === "linkedin") {
		const activity = new URL(url).pathname
			.replace(/%3a/gi, ":")
			.match(/(?:urn:li:activity:|activity-)(\d+)/)?.[1];
		if (activity) return `urn:li:activity:${activity}`;
	}
	if (post.platform === "facebook") {
		const permalink = new URL(url);
		const story =
			permalink.searchParams.get("story_fbid") ??
			permalink.pathname.match(/\/posts\/(\d+)/)?.[1];
		if (story && post.platform_account_id)
			return `${post.platform_account_id}_${story}`;
	}
	return url;
}

async function checkDelivery(
	tx: Transaction<DB>,
	send: ReturnType<typeof scheduler>,
	post: BridgePost,
	externalId: string,
	clock: () => Date,
) {
	const { submissionId } = decodeHandoff(externalId);
	const result = await parse(
		await send.request(`/posts/${encodeURIComponent(submissionId)}`),
		delivery,
	);
	const at = clock();
	if (result.status === "published") {
		const id =
			result.platform_post_id ??
			(result.publicUrl && publicPostId(post, result.publicUrl)) ??
			result.postSubmissionId ??
			submissionId;
		await tx
			.updateTable("post")
			.set({ status: "publishing" })
			.where("id", "=", post.id)
			.execute();
		await tx
			.updateTable("post")
			.set({
				status: "published",
				platform_post_id: id,
				published_at: result.published_at ?? at.toISOString(),
			})
			.where("id", "=", post.id)
			.execute();
		return;
	}

	const reason =
		result.status === "failed"
			? result.errorMessage
			: at.getTime() >= Date.parse(post.scheduled_at) + deliveryDeadline
				? "delivery_unconfirmed"
				: undefined;
	if (reason) {
		await tx
			.updateTable("post")
			.set({ status: "publishing" })
			.where("id", "=", post.id)
			.execute();
		await tx
			.updateTable("post")
			.set({ status: "failed", reason })
			.where("id", "=", post.id)
			.execute();
	}
}

async function bridgePost(
	tx: Transaction<DB>,
	env: BridgeBindings,
	keys: Map<string, string> | undefined,
	fetcher: typeof fetch,
	id: string,
	clock: () => Date,
) {
	const post = await lockPost(tx, id);
	if (!post || (post.status !== "scheduled" && post.status !== "cancelled"))
		return;
	const apiKey =
		keys === undefined
			? ""
			: (keys.get(post.owner_slug ?? "") ??
				keys.get("default") ??
				env.BLOTATO_API_KEY ??
				"");
	const send = scheduler(apiKey, fetcher);
	const submitted = await tx
		.selectFrom("post_handoff")
		.select(["post_id", "text_version", "external_id"])
		.where("post_id", "=", id)
		.where("action", "=", "submit")
		.orderBy("text_version", "desc")
		.executeTakeFirst();
	if (post.status === "cancelled") {
		if (
			submitted &&
			!(await tx
				.selectFrom("post_handoff")
				.select("post_id")
				.where("post_id", "=", id)
				.where("action", "=", "cancel")
				.where("text_version", "=", submitted.text_version)
				.executeTakeFirst())
		)
			await closeHandoff(tx, send, post, submitted);
		return;
	}
	const latest = await tx
		.selectFrom("post_text")
		.select(["version", "body"])
		.where("post_id", "=", id)
		.orderBy("version", "desc")
		.executeTakeFirst();
	const scheduledAt = Date.parse(post.scheduled_at);
	const at = clock();
	if (latest && submitted?.text_version === latest.version) {
		if (at.getTime() > scheduledAt + deliveryWait)
			await checkDelivery(tx, send, post, submitted.external_id, clock);
	} else if (at.getTime() >= scheduledAt - reviewWindow) {
		await tx
			.updateTable("post")
			.set({ status: "cancelled", reason: "handoff_missing" })
			.where("id", "=", id)
			.execute();
		if (submitted) await closeHandoff(tx, send, post, submitted);
	} else if (latest) {
		const target = await send.target(post);
		const prior =
			submitted && (await scheduleFor(tx, send, post, submitted, target));
		const mediaUrls = await handoffMedia(tx, env, send, id, at);
		const draft = {
			accountId: target.accountId,
			content: { platform: post.platform, text: latest.body, mediaUrls },
			target: { targetType: post.platform, pageId: target.pageId },
		};
		let externalId: string;
		if (prior) {
			await send.request(`/schedules/${encodeURIComponent(prior.scheduleId)}`, {
				method: "PATCH",
				body: JSON.stringify({ patch: { draft } }),
			});
			externalId = JSON.stringify(prior);
		} else {
			const scheduledTime = new Date(scheduledAt).toISOString();
			const accepted = await parse(
				await send.request("/posts", {
					method: "POST",
					body: JSON.stringify({ post: draft, scheduledTime }),
				}),
				submission,
			);
			externalId = accepted.postSubmissionId;
		}
		await tx
			.insertInto("post_handoff")
			.values({
				post_id: id,
				action: "submit",
				text_version: latest.version,
				external_id: externalId,
			})
			.execute();
	}
}

export async function runPublisher(
	env: BridgeBindings,
	at?: Date,
	fetcher: typeof fetch = fetch,
) {
	const connection = env.DATABASE_WRITER?.connectionString;
	if (!connection) return;
	const keys =
		env.BLOTATO_API_KEYS === undefined
			? new Map<string, string>()
			: credentialMap(env.BLOTATO_API_KEYS);
	const clock = () => at ?? new Date();
	const { rows } = await nextTransaction(connection, "job", (tx) =>
		sql<{ id: string }>`
		select p.id from post p
		left join lateral (
			select text_version from post_handoff
			where post_id = p.id and action = 'submit' order by text_version desc limit 1
		) h on true
		where p.external_publisher = 'blotato' and (
			p.status = 'scheduled' and (
				h.text_version is distinct from (select max(version) from post_text where post_id = p.id)
				or h.text_version is null
				or ${clock().toISOString()}::timestamptz > p.scheduled_at + interval '15 minutes'
			)
			or p.status = 'cancelled' and h.text_version is not null and not exists (
				select from post_handoff c where (c.post_id, c.action, c.text_version) = (p.id, 'cancel', h.text_version)
			)
		)
		order by p.scheduled_at, p.id
	`.execute(tx),
	);
	for (const { id } of rows)
		await nextTransaction(connection, "save", async (tx) => {
			await stampNextSave(tx, { job: "publisher" });
			try {
				await bridgePost(tx, env, keys, fetcher, id, clock);
			} catch (error) {
				if (!(error instanceof SchedulerError)) throw error;
				console.warn("Marketing scheduler request failed", {
					post_id: id,
					error: error.message,
				});
			}
		});
}
