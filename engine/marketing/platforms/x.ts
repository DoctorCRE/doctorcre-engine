import { Buffer } from "node:buffer";
import { z } from "zod";
import {
	attempt,
	type ByteMedia,
	bearer,
	jsonPost,
	type PlatformAdapter,
	type PostFormat,
	platformRequest,
	providerId,
	readJson,
} from "./adapter.ts";

const api = "https://api.x.com/2";
const xId = z.object({ data: z.object({ id: providerId }) });

export function xPostBody({
	text,
	media_ids,
	reply_to,
}: {
	text: string;
	media_ids: readonly string[];
	reply_to: string | null;
}) {
	return {
		text,
		...(media_ids.length ? { media: { media_ids } } : {}),
		...(reply_to === null ? {} : { reply: { in_reply_to_tweet_id: reply_to } }),
	};
}

export const xAdapter: PlatformAdapter<
	ByteMedia,
	Exclude<PostFormat, "document" | "video">
> = {
	prepare(post, fetcher) {
		return attempt(async () => {
			const ids: string[] = [];
			for (const { bytes } of post.media) {
				const media = Buffer.from(
					bytes.buffer,
					bytes.byteOffset,
					bytes.byteLength,
				).toString("base64");
				const uploaded = await platformRequest(
					"x",
					fetcher,
					`${api}/media/upload`,
					jsonPost(
						{ media, media_category: "tweet_image" },
						bearer(post.token),
					),
				);
				ids.push((await readJson(uploaded, xId)).data.id);
			}
			return { kind: "prepared", ids };
		});
	},
	send(post, fetcher) {
		return attempt(async () => {
			const body = xPostBody({
				text: post.text,
				media_ids: post.media_ids,
				reply_to: post.x_reply_to,
			});
			const sent = await platformRequest(
				"x",
				fetcher,
				`${api}/tweets`,
				jsonPost(body, bearer(post.token)),
			);
			const { data } = await readJson(sent, xId);
			return { kind: "published", platform_post_id: data.id };
		});
	},
};
