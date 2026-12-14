import { createHash } from "node:crypto";
import type { Transaction } from "kysely";
import { z } from "zod";
import type { ShortlistReview } from "../../shared/client-shortlist.ts";
import { Refusal } from "../answer.ts";
import { websitePhoto } from "../client-portal/websites.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal, sortedHash } from "../save.ts";

export const shortlistSelection = z
	.strictObject({
		properties: z
			.array(
				z.strictObject({
					property_id: z.uuid().transform((id) => id.toLowerCase()),
					photo: websitePhoto.optional(),
				}),
			)
			.min(1)
			.refine(
				(rows) =>
					new Set(rows.map(({ property_id }) => property_id)).size ===
					rows.length,
			),
	})
	.describe(
		"Select deal property IDs and candidate images for a client shortlist. The preview uses only the deal's property identity and dated, previously shared rates.",
	);

type Selection = z.infer<typeof shortlistSelection>;
type Photo = NonNullable<Selection["properties"][number]["photo"]>;

export const shortlistApproval = z.strictObject({
	digest: z.string().regex(/^[a-f0-9]{64}$/),
	approve_photos: z.boolean(),
});

function datedRate(
	date: string | null,
	base: string | null,
	expenses: string | null,
) {
	if (!date || base === null) return null;
	const price = (value: string) =>
		`$${Number(value).toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
	return `${price(base)} base${expenses === null ? "" : ` + ${price(expenses)} estimated expenses`} per sq ft/yr · as of ${date}`;
}

function photoDigest(photo: Photo) {
	return createHash("sha256")
		.update(Buffer.from(photo.content_base64, "base64"))
		.digest("hex");
}

export async function readShortlistReview(
	tx: Transaction<DB>,
	deal: string,
	selection: Selection,
): Promise<ShortlistReview> {
	const photos = new Map(
		selection.properties.map(({ property_id, photo }) => [property_id, photo]),
	);
	const [current, previous] = await Promise.all([
		tx
			.selectFrom("deal_property as dp")
			.innerJoin("property as p", "p.id", "dp.property_id")
			.leftJoin("portal_release as r", (join) =>
				join
					.onRef("r.deal_id", "=", "dp.deal_id")
					.onRef("r.subject_id", "=", "dp.property_id")
					.on("r.kind", "=", "property")
					.on("r.withdrawn_at", "is", null),
			)
			.select([
				"dp.property_id",
				"p.name",
				"p.address",
				"r.rentable_sq_ft as size_sf",
				"r.base_rent_psf_year",
				"r.estimated_opex_psf_year",
				"r.cost_as_of_on",
			])
			.where("dp.deal_id", "=", deal)
			.where("dp.property_id", "in", [...photos.keys()])
			.orderBy("p.address")
			.orderBy("dp.property_id")
			.execute(),
		tx
			.selectFrom("portal_release as r")
			.where(
				"r.id",
				"=",
				tx
					.selectFrom("portal_release")
					.select("id")
					.where("deal_id", "=", deal)
					.where("kind", "=", "website_revision")
					.orderBy("released_at", "desc")
					.orderBy("id", "desc")
					.limit(1),
			)
			.leftJoin("deal_client_website_property as p", (join) =>
				join
					.onRef("p.slug", "=", "r.website_slug")
					.onRef("p.revision", "=", "r.website_revision"),
			)
			.leftJoin("deal_client_website_photo_approval as a", (join) =>
				join
					.onRef("a.slug", "=", "p.slug")
					.onRef("a.revision", "=", "p.revision")
					.onRef("a.property_id", "=", "p.property_id"),
			)
			.select([
				"r.id as release_id",
				"p.property_id",
				"p.name",
				"p.address",
				"p.size_sf",
				"p.rate",
				"a.approval_ref as photo_digest",
			])
			.orderBy("p.position")
			.execute(),
	]);
	if (current.length !== photos.size)
		throw new SaveRefusal(new Refusal(409, "target_changed"));
	return {
		properties: current.map(
			({
				property_id,
				name,
				address,
				size_sf,
				cost_as_of_on,
				base_rent_psf_year,
				estimated_opex_psf_year,
			}) => {
				const photo = photos.get(property_id);
				return {
					property_id,
					name,
					address,
					size_sf,
					photo,
					rate: datedRate(
						cost_as_of_on,
						base_rent_psf_year,
						estimated_opex_psf_year,
					),
					photo_digest: photo ? photoDigest(photo) : null,
				};
			},
		),
		previous: previous.flatMap(({ release_id: _release, ...property }) =>
			property.property_id && property.address !== null
				? [
						{
							...property,
							property_id: property.property_id,
							address: property.address,
						},
					]
				: [],
		),
		previousRelease: previous[0]?.release_id ?? null,
	};
}

export function shortlistReviewDigest(review: ShortlistReview, turn: string) {
	return sortedHash({
		turn_id: turn,
		previous_release: review.previousRelease,
		properties: review.properties.map(({ photo, ...property }) => ({
			...property,
			photo_type: photo?.type ?? null,
		})),
	});
}

export function requireShortlistReview(
	review: ShortlistReview,
	turn: string,
	approval: z.infer<typeof shortlistApproval> | undefined,
) {
	return (
		approval?.digest === shortlistReviewDigest(review, turn) &&
		(!review.properties.some(({ photo }) => photo) || approval.approve_photos)
	);
}
