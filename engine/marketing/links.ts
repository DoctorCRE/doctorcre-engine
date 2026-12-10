import { Hono } from "hono";
import type { Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import { refuse } from "../answer.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { runNextSave } from "../next-save.ts";
import { DATABASE_UNAVAILABLE } from "../reader.ts";
import { SaveRefusal, type WriterEnv } from "../save.ts";
import { isUuid } from "../uuid.ts";

const codePattern = /^[a-z0-9]{7}$/;
export const externalLinkTarget = {
	destination: z.url().regex(/^https:\/\/\S+$/),
};
export const offerLinkTarget = { offer: z.string() };
const placeholder = z.string().regex(/\S/);
const link = z.union([
	z.strictObject({ placeholder, ...externalLinkTarget }),
	z.strictObject({ placeholder, ...offerLinkTarget }),
]);
export const postLinks = z.array(link).default([]);

type LinkTarget =
	| z.infer<z.ZodObject<typeof externalLinkTarget>>
	| z.infer<z.ZodObject<typeof offerLinkTarget>>;

export class InquiryLinkRefusal extends Error {
	readonly error: "unknown_offer" | "inquiry_origin_unavailable";

	constructor(error: InquiryLinkRefusal["error"]) {
		super(error);
		this.error = error;
	}

	get status() {
		return this.error === "unknown_offer" ? 422 : 503;
	}
}

async function linkMinter(
	db: Transaction<DB>,
	targets: readonly LinkTarget[],
	origin: string | undefined,
) {
	const slugs = [
		...new Set(
			targets.flatMap((link) => ("offer" in link ? [link.offer] : [])),
		),
	];
	if (slugs.length) {
		const { count } = await db
			.selectFrom("inquiry_offer")
			.select((eb) => eb.fn.countAll<string>().as("count"))
			.where("slug", "in", slugs)
			.where("active", "=", true)
			.executeTakeFirstOrThrow();
		if (Number(count) !== slugs.length)
			throw new InquiryLinkRefusal("unknown_offer");
		const url = URL.parse(origin ?? "");
		if (url?.protocol !== "https:" || url.origin !== origin)
			throw new InquiryLinkRefusal("inquiry_origin_unavailable");
	}

	return (target: LinkTarget) => {
		const random = crypto.getRandomValues(new Uint8Array(5));
		const value = random.reduce((value, byte) => value * 256 + byte, 0);
		const code = (value % 36 ** 7).toString(36).padStart(7, "0");
		return "offer" in target
			? { code, offer: target.offer, destination: `${origin}/inquire/${code}` }
			: { code, offer: null, destination: target.destination };
	};
}

export async function prepareAdLink(
	db: Transaction<DB>,
	target: LinkTarget,
	origin: string | undefined,
) {
	const mint = await linkMinter(db, [target], origin);
	return mint(target);
}

export async function preparePostLinks(
	db: Transaction<DB>,
	links: z.infer<typeof postLinks>,
	origin: string | undefined,
) {
	const mint = await linkMinter(db, links, origin);
	return links.map((link) => ({
		placeholder: link.placeholder,
		row: mint(link),
	}));
}

export async function mintPostLinks(
	db: Transaction<DB>,
	postId: string,
	text: string,
	host: string,
	minted: Awaited<ReturnType<typeof preparePostLinks>>,
) {
	if (!minted.length) return text;
	await db
		.insertInto("tracked_link")
		.values(minted.map(({ row }) => ({ ...row, post_id: postId })))
		.execute();

	const replacements = new Map(
		minted.map(({ placeholder, row }) => [
			placeholder,
			`https://${host}/go/${row.code}`,
		]),
	);
	const tokens = Array.from(replacements.keys())
		.sort((a, b) => b.length - a.length)
		.map(RegExp.escape);
	return text.replace(
		new RegExp(tokens.join("|"), "g"),
		(token) => replacements.get(token) ?? token,
	);
}

const previewOrCrawler =
	/bot|crawler|spider|slurp|facebookexternalhit|facebookcatalog|meta-external|preview|whatsapp/i;

export const isTrackedLinkBot = (userAgent: string | null | undefined) =>
	previewOrCrawler.test(userAgent ?? "");

export const trackedLinkRedirects = new Hono<WriterEnv>().get(
	"/go/:code",
	async (c) => {
		const code = c.req.param("code");
		const notFound = () => c.text("Link not found.", 404);
		if (!codePattern.test(code)) return notFound();
		const writer = c.env.DATABASE_WRITER;
		if (!writer) return c.json(DATABASE_UNAVAILABLE, 503);
		const isBot = isTrackedLinkBot(c.req.header("User-Agent"));
		const destination = await nextTransaction(
			writer.connectionString,
			"save",
			async (db) => {
				const link = await db
					.selectFrom("tracked_link")
					.select("destination")
					.where("code", "=", code)
					.executeTakeFirst();
				if (!link) return undefined;
				await db
					.insertInto("link_click")
					.values({ code, is_bot: isBot })
					.execute();
				return link.destination;
			},
		);
		if (!destination) return notFound();
		c.header("Cache-Control", "no-store");
		return c.redirect(destination, 302);
	},
);

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const attributionFields = {
	idempotency_key: uuid,
	party_id: uuid,
	post_id: uuid,
};
const attribution = z.discriminatedUnion("how", [
	z.strictObject({
		...attributionFields,
		how: z.literal("tracked_link"),
		link_code: z.string().regex(codePattern),
	}),
	z.strictObject({
		...attributionFields,
		how: z.enum(["lead_said", "partner_judgment"]),
		link_code: z.null().optional(),
	}),
]);

export const marketingAttributions = new Hono<NextSaveEnv>().post(
	"/marketing/attributions",
	async (c) => {
		const stamp = c.get("stamp");
		if (!stamp?.user) return c.json({ error: "AUTHORIZATION_REFUSED" }, 403);
		const parsed = attribution.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!parsed.success) return c.json({ error: "invalid_field_value" }, 400);
		const writer = c.env.DATABASE_WRITER;
		if (!writer) return c.json(DATABASE_UNAVAILABLE, 503);
		const { idempotency_key, link_code, ...fields } = parsed.data;
		const row = { ...fields, link_code: link_code ?? null };
		try {
			const { replayed: _replayed, ...saved } = await runNextSave(
				writer.connectionString,
				{
					stamp,
					verb: "attribute-marketing-post",
					args: { idempotency_key, ...row },
					partnerReceipt: true,
				},
				(db) =>
					db
						.insertInto("marketing_attribution")
						.values(row)
						.returningAll()
						.executeTakeFirstOrThrow(),
			);
			return c.json(saved, 201);
		} catch (error) {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			if (error instanceof pg.DatabaseError) {
				switch (error.constraint) {
					case "marketing_attribution_party_found_by_post":
						return c.json({ error: "how_found_not_marketing" }, 422);
					case "marketing_attribution_link_not_for_post":
						return c.json({ error: "link_not_for_post" }, 422);
					case "marketing_attribution_pkey":
						return c.json({ error: "already_attributed" }, 409);
				}
			}
			throw error;
		}
	},
);
