import { z } from "zod";
import {
	attempt,
	bearer,
	jsonPost,
	type PlatformAdapter,
	type PostFormat,
	type PreparePost,
	platformRequest,
	providerId,
	readJson,
	requireValue,
	type UrlMedia,
} from "./adapter.ts";

const version = "v25.0";
const graph = `https://graph.facebook.com/${version}`;
const objectId = z.object({ id: providerId });
const reelId = z.object({ video_id: providerId });
const reelSuccess = z.object({ success: z.literal(true) });
const containerStatus = z.object({
	status_code: z.enum(["FINISHED", "IN_PROGRESS", "ERROR", "EXPIRED"]),
});

type FacebookFormat = Exclude<PostFormat, "document">;
type InstagramFormat = Exclude<PostFormat, "text" | "document">;

export function facebookFeedBody({
	message,
	media_fbids,
}: {
	message: string;
	media_fbids: readonly string[];
}) {
	return media_fbids.length
		? {
				message,
				attached_media: media_fbids.map((media_fbid) => ({ media_fbid })),
			}
		: { message };
}

type InstagramContainer =
	| {
			kind: "photo";
			image_url: string;
			caption: string;
			video_url?: null;
			children?: readonly [];
	  }
	| {
			kind: "carousel_item";
			image_url: string;
			caption?: string;
			video_url?: null;
			children?: readonly [];
	  }
	| {
			kind: "carousel";
			caption: string;
			children: readonly string[];
			image_url?: null;
			video_url?: null;
	  }
	| {
			kind: "reel";
			video_url: string;
			caption: string;
			image_url?: null;
			children?: readonly [];
	  };

export function instagramContainer(input: InstagramContainer) {
	switch (input.kind) {
		case "photo":
			return { image_url: input.image_url, caption: input.caption };
		case "carousel_item":
			return { image_url: input.image_url, is_carousel_item: true };
		case "carousel":
			return {
				media_type: "CAROUSEL",
				children: input.children.join(","),
				caption: input.caption,
			};
		case "reel":
			return {
				media_type: "REELS",
				video_url: input.video_url,
				caption: input.caption,
				share_to_feed: true,
			};
	}
}

function postGraph(
	platform: "facebook" | "instagram",
	post: { platform_account_id: string; token: string },
	resource: "photos" | "feed" | "video_reels" | "media" | "media_publish",
	body: object,
	fetcher: typeof fetch,
) {
	return platformRequest(
		platform,
		fetcher,
		`${graph}/${encodeURIComponent(post.platform_account_id)}/${resource}`,
		jsonPost(body, bearer(post.token)),
	);
}

async function prepareFacebookReel(
	post: PreparePost<UrlMedia, FacebookFormat>,
	fetcher: typeof fetch,
) {
	const media = requireValue(post.media[0]);
	const started = await postGraph(
		"facebook",
		post,
		"video_reels",
		{ upload_phase: "start" },
		fetcher,
	);
	const { video_id } = await readJson(started, reelId);
	const uploaded = await platformRequest(
		"facebook",
		fetcher,
		`https://rupload.facebook.com/video-upload/${version}/${encodeURIComponent(video_id)}`,
		{
			method: "POST",
			headers: { Authorization: `OAuth ${post.token}`, file_url: media.url },
		},
	);
	await readJson(uploaded, reelSuccess);
	return video_id;
}

export const facebookAdapter: PlatformAdapter<UrlMedia, FacebookFormat> = {
	prepare(post, fetcher) {
		return attempt(async () => {
			const ids: string[] = [];
			if (post.format === "video") {
				ids.push(await prepareFacebookReel(post, fetcher));
			} else if (post.format !== "text") {
				for (const { url } of post.media) {
					const uploaded = await postGraph(
						"facebook",
						post,
						"photos",
						{ url, published: false },
						fetcher,
					);
					ids.push((await readJson(uploaded, objectId)).id);
				}
			}
			return { kind: "prepared", ids };
		});
	},
	send(post, fetcher) {
		return attempt(async () => {
			if (post.format === "video") {
				const video_id = requireValue(post.media_ids[0]);
				const finished = await postGraph(
					"facebook",
					post,
					"video_reels",
					{
						upload_phase: "finish",
						video_id,
						video_state: "PUBLISHED",
						description: post.text,
					},
					fetcher,
				);
				await readJson(finished, reelSuccess);
				return { kind: "published", platform_post_id: video_id };
			}

			const sent = await postGraph(
				"facebook",
				post,
				"feed",
				facebookFeedBody({ message: post.text, media_fbids: post.media_ids }),
				fetcher,
			);
			const { id } = await readJson(sent, objectId);
			return { kind: "published", platform_post_id: id };
		});
	},
};

async function createContainer(
	post: PreparePost<UrlMedia, InstagramFormat>,
	container: InstagramContainer,
	fetcher: typeof fetch,
) {
	const response = await postGraph(
		"instagram",
		post,
		"media",
		instagramContainer(container),
		fetcher,
	);
	return (await readJson(response, objectId)).id;
}

async function prepareInstagram(
	post: PreparePost<UrlMedia, InstagramFormat>,
	fetcher: typeof fetch,
) {
	const caption = post.text;
	switch (post.format) {
		case "photo":
			return createContainer(
				post,
				{ kind: "photo", image_url: requireValue(post.media[0]).url, caption },
				fetcher,
			);
		case "video":
			return createContainer(
				post,
				{ kind: "reel", video_url: requireValue(post.media[0]).url, caption },
				fetcher,
			);
		case "photo_set": {
			const children: string[] = [];
			for (const { url } of post.media) {
				children.push(
					await createContainer(
						post,
						{ kind: "carousel_item", image_url: url },
						fetcher,
					),
				);
			}
			return createContainer(
				post,
				{ kind: "carousel", children, caption },
				fetcher,
			);
		}
	}
}

export const instagramAdapter = {
	prepare(post, fetcher) {
		return attempt(async () => {
			const id = await prepareInstagram(post, fetcher);
			return { kind: "prepared", ids: [id] };
		});
	},
	mediaReady(post, fetcher) {
		return attempt(async () => {
			const id = requireValue(post.media_ids[0]);
			const response = await platformRequest(
				"instagram",
				fetcher,
				`${graph}/${encodeURIComponent(id)}?fields=status_code`,
				{ method: "GET", headers: bearer(post.token) },
			);
			const { status_code } = await readJson(response, containerStatus);
			switch (status_code) {
				case "FINISHED":
					return { kind: "ready" };
				case "IN_PROGRESS":
					return { kind: "waiting" };
				case "ERROR":
				case "EXPIRED":
					return { kind: "refused", reason: "media_refused" } as const;
			}
		});
	},
	send(post, fetcher) {
		return attempt(async () => {
			const sent = await postGraph(
				"instagram",
				post,
				"media_publish",
				{ creation_id: requireValue(post.media_ids[0]) },
				fetcher,
			);
			const { id } = await readJson(sent, objectId);
			return { kind: "published", platform_post_id: id };
		});
	},
} satisfies PlatformAdapter<UrlMedia, InstagramFormat>;
