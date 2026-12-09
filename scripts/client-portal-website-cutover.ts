import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AwsClient } from "aws4fetch";
import { sql } from "kysely";
import { z } from "zod";
import {
	createWebsiteRevision,
	disabledWebsiteHash,
	lockWebsiteDeal,
	type WebsiteProperty,
	websitePhotoTypes,
} from "../engine/client-portal/websites.ts";
import { isWebsiteSlug } from "../engine/deals/client-website.ts";
import { nextTransaction } from "../engine/next-connection.ts";

const id = z.uuid().transform((value) => value.toLowerCase());
const slugSchema = z.string().refine(isWebsiteSlug);
const rawText = z
	.string()
	.refine((text) => text.isWellFormed() && !text.includes("\0"));
const planSchema = z.strictObject({
	slug: slugSchema,
	source_revision: z.number().int().positive().max(2_147_483_647),
	photos: z.record(
		id,
		z.strictObject({
			source_url: z.string(),
			type: z.enum(websitePhotoTypes),
			content_base64: z.base64().min(4),
		}),
	),
	reactions: z.array(
		z.strictObject({
			legacy_ref: rawText.min(1),
			property_candidates: z.array(id),
			attribution: z.discriminatedUnion("kind", [
				z.strictObject({ kind: z.literal("shared") }),
				z.strictObject({
					kind: z.literal("contact"),
					party_candidates: z.array(id),
				}),
			]),
			reaction: z.enum(["love", "maybe", "pass"]),
			note: rawText.nullable(),
			tags: z.array(rawText),
		}),
	),
});

export function inventoryLegacyWebsites(connection: string) {
	return nextTransaction(connection, "job", (tx) =>
		tx
			.selectFrom("deal_client_website as w")
			.leftJoin("portal_website_redirect as d", "d.legacy_slug", "w.slug")
			.select(["w.slug", "w.deal_id", "d.parity_checked_at", "d.migrated_at"])
			.where("w.disabled_at", "is", null)
			.orderBy("w.slug")
			.execute(),
	);
}

export function importLegacyWebsite(
	connection: string,
	input: unknown,
	storePhoto: (
		path: string,
		photo: NonNullable<WebsiteProperty["photo"]>,
	) => Promise<void>,
) {
	const { slug, source_revision, photos, reactions } = planSchema.parse(input);
	return nextTransaction(connection, "save", async (tx) => {
		const source = await tx
			.selectFrom("deal_client_website")
			.select("deal_id")
			.where("slug", "=", slug)
			.where("disabled_at", "is", null)
			.executeTakeFirst();
		if (!source || !(await lockWebsiteDeal(tx, source.deal_id)))
			return { state: "not_found" };
		const deal = source.deal_id;
		const destination = await tx
			.selectFrom("portal_website_redirect")
			.select(["id", "legacy_slug", "migrated_at", "disabled_at"])
			.where("deal_id", "=", deal)
			.executeTakeFirst();
		if (
			destination?.disabled_at ||
			(destination?.legacy_slug && destination.legacy_slug !== slug)
		)
			return { state: "ambiguous", reason: "website_destination" };
		if (destination?.migrated_at) return { state: "migrated", deal_id: deal };
		const pending = await tx
			.selectFrom("deal_client_website_revision")
			.select("revision")
			.where("slug", "=", slug)
			.where("published_at", "is", null)
			.execute();
		if (pending.length) {
			const [draft] = pending;
			return draft && pending.length === 1 && destination?.legacy_slug === slug
				? { state: "already_imported", deal_id: deal, revision: draft.revision }
				: { state: "ambiguous", reason: "website_revision" };
		}

		const current = await tx
			.selectFrom("deal_client_website_revision")
			.select("revision")
			.where("slug", "=", slug)
			.where("published_at", "is not", null)
			.orderBy("revision", "desc")
			.executeTakeFirst();
		if (current?.revision !== source_revision) return { state: "not_found" };
		const rows = await tx
			.selectFrom("deal_client_website_property as p")
			.leftJoin("deal_client_website_photo_approval as a", (join) =>
				join
					.onRef("a.slug", "=", "p.slug")
					.onRef("a.revision", "=", "p.revision")
					.onRef("a.property_id", "=", "p.property_id"),
			)
			.select([
				"p.property_id",
				"p.name",
				"p.address",
				"p.size_sf",
				"p.rate",
				"a.photo_url",
			])
			.where("p.slug", "=", slug)
			.where("p.revision", "=", source_revision)
			.orderBy("p.position")
			.execute();
		if (!rows.length)
			return { state: "ambiguous", reason: "website_properties" };
		const expectedPhotos = rows.filter(({ photo_url }) => photo_url !== null);
		if (
			Object.keys(photos).length !== expectedPhotos.length ||
			expectedPhotos.some(
				({ property_id, photo_url }) =>
					photos[property_id]?.source_url !== photo_url,
			)
		)
			return { state: "ambiguous", reason: "website_photos" };

		const properties = rows.map(({ photo_url: _old, ...property }) => ({
			...property,
			...(photos[property.property_id] && {
				photo: photos[property.property_id],
			}),
		}));
		const [members, contacts, existing] = await Promise.all([
			tx
				.selectFrom("deal_property")
				.select("property_id")
				.where("deal_id", "=", deal)
				.execute(),
			tx
				.selectFrom("deal_party")
				.select("party_id")
				.where("deal_id", "=", deal)
				.where("role", "in", ["client", "client_contact"])
				.execute(),
			tx
				.selectFrom("portal_property_reaction")
				.select(["property_id", "party_id"])
				.where("deal_id", "=", deal)
				.execute(),
		]);
		const sourceProperties = new Set(
			rows.map(({ property_id }) => property_id),
		);
		const dealProperties = new Set(
			members.map(({ property_id }) => property_id),
		);
		const parties = new Set(contacts.map(({ party_id }) => party_id));
		const keyOf = (property: string, party: string | null) =>
			`${property}:${party ?? "shared"}`;
		const used = new Set(
			existing.map(({ property_id, party_id }) => keyOf(property_id, party_id)),
		);
		const issues: { legacy_ref: string; reason: string }[] = [];
		const mapped = reactions.flatMap((reaction) => {
			const [property] = reaction.property_candidates;
			const candidates =
				reaction.attribution.kind === "contact"
					? reaction.attribution.party_candidates
					: null;
			const party = candidates ? candidates[0] : null;
			const legacy_ref = reaction.legacy_ref;
			if (
				reaction.property_candidates.length !== 1 ||
				!property ||
				!sourceProperties.has(property) ||
				!dealProperties.has(property)
			) {
				issues.push({ legacy_ref, reason: "property_mapping" });
				return [];
			}
			if (
				candidates &&
				(candidates.length !== 1 || !party || !parties.has(party))
			) {
				issues.push({ legacy_ref, reason: "contact_mapping" });
				return [];
			}
			const key = keyOf(property, party ?? null);
			if (used.has(key)) {
				issues.push({ legacy_ref, reason: "reaction_conflict" });
				return [];
			}
			used.add(key);
			return [
				{
					deal_id: deal,
					property_id: property,
					party_id: party ?? null,
					reaction: reaction.reaction,
					note: reaction.note,
					tags: reaction.tags,
					legacy_provenance: legacy_ref,
					legacy_website_slug: slug,
				},
			];
		});
		if (issues.length) return { state: "ambiguous", issues };

		const revision = await createWebsiteRevision(tx, {
			slug,
			properties,
			storePhoto,
		});
		if (mapped.length)
			await tx
				.insertInto("portal_property_reaction")
				.values(
					mapped.map((row) => ({ ...row, legacy_website_revision: revision })),
				)
				.execute();
		await tx
			.insertInto("portal_website_redirect")
			.values({ deal_id: deal, legacy_slug: slug })
			.onConflict((conflict) =>
				conflict.column("deal_id").doUpdateSet({ legacy_slug: slug }),
			)
			.execute();
		return { state: "imported", deal_id: deal, revision };
	});
}

export async function retireLegacyWebsite({
	connection,
	slug,
	share,
	portal,
	probe = fetch,
}: {
	connection: string;
	slug: string;
	share: URL;
	portal: URL;
	probe?: typeof fetch;
}) {
	const target = await nextTransaction(connection, "job", (tx) =>
		tx
			.selectFrom("portal_website_redirect")
			.select(["id", "deal_id"])
			.where("legacy_slug", "=", slugSchema.parse(slug))
			.where("migrated_at", "is not", null)
			.where("disabled_at", "is", null)
			.executeTakeFirst(),
	);
	if (!target?.id) return false;
	const expected = new URL(`/w/${target.id}`, portal).href;
	for (const method of ["GET", "HEAD"]) {
		const response = await probe(
			new URL(`/${slug}/?grant=cutover-check`, share),
			{
				method,
				redirect: "manual",
			},
		);
		await response.body?.cancel();
		if (
			response.status !== 303 ||
			response.headers.get("Location") !== expected
		)
			return false;
	}
	const asset = await probe(new URL(`/${slug}/asset.png`, share), {
		method: "HEAD",
		redirect: "manual",
	});
	await asset.body?.cancel();
	if (
		asset.status !== 404 &&
		!(asset.status === 303 && asset.headers.get("Location") === expected)
	)
		return false;

	return nextTransaction(connection, "save", async (tx) => {
		if (!(await lockWebsiteDeal(tx, target.deal_id))) return false;
		await sql`select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true)`.execute(
			tx,
		);
		const updated = await tx
			.updateTable("deal_client_website")
			.set({
				disabled_at: sql<string>`coalesce(disabled_at, statement_timestamp())`,
				password_hash: disabledWebsiteHash,
				changed_at: sql<string>`statement_timestamp()`,
			})
			.where("slug", "=", slug)
			.where("deal_id", "=", target.deal_id)
			.where((eb) =>
				eb.exists(
					eb
						.selectFrom("portal_website_redirect")
						.select("id")
						.where("id", "=", target.id)
						.where("legacy_slug", "=", slug)
						.where("migrated_at", "is not", null)
						.where("disabled_at", "is", null),
				),
			)
			.returning("slug")
			.executeTakeFirst();
		if (!updated) return false;
		await tx
			.deleteFrom("deal_client_website_attempt")
			.where("slug", "=", slug)
			.execute();
		await tx
			.deleteFrom("deal_client_website_grant")
			.where("slug", "=", slug)
			.execute();
		return true;
	});
}

function photoStore() {
	const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } =
		process.env;
	return async (
		key: string,
		{ type, content_base64 }: NonNullable<WebsiteProperty["photo"]>,
	) => {
		if (
			!R2_ACCOUNT_ID ||
			!R2_ACCESS_KEY_ID ||
			!R2_SECRET_ACCESS_KEY ||
			!R2_BUCKET
		)
			throw new Error("Website photo storage is unavailable");
		const bytes = Buffer.from(content_base64, "base64");
		const client = new AwsClient({
			accessKeyId: R2_ACCESS_KEY_ID,
			secretAccessKey: R2_SECRET_ACCESS_KEY,
			service: "s3",
			region: "auto",
			retries: 0,
		});
		const url = `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET}/${key}`;
		const response = await client.fetch(url, {
			method: "PUT",
			body: bytes,
			headers: {
				"Content-Type": type,
				"If-None-Match": "*",
				"x-amz-content-sha256": createHash("sha256")
					.update(bytes)
					.digest("hex"),
			},
		});
		await response.body?.cancel();
		if (!response.ok) {
			if (response.status === 412) {
				const existing = await client.fetch(url);
				const current = Buffer.from(await existing.arrayBuffer());
				if (
					existing.ok &&
					existing.headers.get("Content-Type") === type &&
					current.equals(bytes)
				)
					return;
			}
			throw new Error("Website photo upload failed");
		}
	};
}

if (import.meta.main) {
	const [command, argument] = process.argv.slice(2);
	const { DATABASE_URL, CLIENT_WEBSITE_ORIGIN, CLIENT_PORTAL_ORIGIN } =
		process.env;
	try {
		if (!DATABASE_URL) throw new Error("Database connection is unavailable");
		if (command === "inventory" && !argument)
			console.log(JSON.stringify(await inventoryLegacyWebsites(DATABASE_URL)));
		else if (command === "import" && argument)
			console.log(
				JSON.stringify(
					await importLegacyWebsite(
						DATABASE_URL,
						JSON.parse(await readFile(argument, "utf8")),
						photoStore(),
					),
				),
			);
		else if (
			command === "retire" &&
			isWebsiteSlug(argument) &&
			CLIENT_WEBSITE_ORIGIN &&
			CLIENT_PORTAL_ORIGIN
		) {
			const retired = await retireLegacyWebsite({
				connection: DATABASE_URL,
				slug: argument,
				share: new URL(CLIENT_WEBSITE_ORIGIN),
				portal: new URL(CLIENT_PORTAL_ORIGIN),
			});
			console.log(JSON.stringify({ retired }));
			if (!retired) process.exitCode = 1;
		} else {
			console.error(
				"Usage: node scripts/client-portal-website-cutover.ts inventory | import <private file> | retire <legacy ID>",
			);
			process.exitCode = 2;
		}
	} catch {
		console.error("Website cutover did not complete.");
		process.exitCode = 1;
	}
}
