import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	PresentationPublication,
	PresentationPublishRequest,
} from "../../../shared/presentation.ts";
import { Refusal } from "../../answer.ts";
import {
	lockWebsiteDeal,
	nextWebsiteRevision,
	recordWebsiteRevision,
	registerPortalWebsite,
	releaseWebsiteRevision,
	type WebsiteProperty,
} from "../../client-portal/websites.ts";
import type { DB } from "../../next-database.d.ts";
import { runNextSave, userId } from "../../next-save.ts";
import { SaveRefusal } from "../../save.ts";
import { releaseSubject } from "../client-portal/sharing.ts";
import {
	publishItinerary,
	tourItineraryInput,
} from "../client-portal/tours.ts";
import { planSnapshot, savePlan } from "../tours.ts";
import {
	presentationCropKey,
	tourProjection,
	type WebsiteProjection,
} from "./client-projection.ts";
import { invalidPresentation } from "./contract.ts";
import type { PresentationEnv } from "./draft-route.ts";
import { packetObjectKey } from "./packet/model.ts";
import {
	propertiesById,
	reviewChanged,
	reviewTour,
	reviewWebsite,
	websiteUrl,
} from "./release.ts";
import { readPresentationDeal } from "./store.ts";

type Tx = Transaction<DB>;
type Scope = { database: string; user: string; deal: string };
type Bucket = NonNullable<PresentationEnv["Bindings"]["DEAL_DOCUMENTS"]>;
type WebsitePublish = Extract<
	PresentationPublishRequest,
	{ target: { kind: "website" } }
>;
type TourPublish = Extract<
	PresentationPublishRequest,
	{ target: { kind: "tour" } }
>;

const sha256 = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");
const sameSet = (left: readonly string[], right: readonly string[]) =>
	left.length === right.length && right.every((id) => left.includes(id));

async function readVerified(bucket: Bucket, key: string, digest: string) {
	const object = await bucket.get(key);
	const bytes =
		object && new Uint8Array(await new Response(object.body).arrayBuffer());
	return bytes && sha256(bytes) === digest
		? { bytes, type: object.httpMetadata?.contentType }
		: null;
}

export async function verifyPacket(bucket: Bucket, deal: string, pdf: string) {
	if (!(await readVerified(bucket, packetObjectKey(deal, pdf), pdf)))
		invalidPresentation("pdf");
}

async function websiteSlug(tx: Tx, deal: string) {
	const prior = await tx
		.selectFrom("portal_release")
		.select("website_slug")
		.where("deal_id", "=", deal)
		.where("kind", "=", "website_revision")
		.orderBy("released_at", "desc")
		.orderBy("id")
		.executeTakeFirst();
	return prior?.website_slug ?? `p-${deal}`;
}

// A legacy password site moves to the portal only through its parity review.
async function requireMigratedWebsite(tx: Tx, deal: string) {
	const { rows } = await sql<{ slug: string }>`
		select w.slug from deal_client_website w
		where w.deal_id = ${deal}
			and not exists (select from portal_website_redirect d where d.legacy_slug = w.slug and d.migrated_at is not null)
			and (w.disabled_at is null or exists (select from portal_website_redirect d where d.legacy_slug = w.slug))
		limit 1`.execute(tx);
	if (rows.length) throw reviewChanged({ reason: "website_parity_required" });
}

type Candidate = WebsiteProjection["candidates"][number];

function squareFeet(fact: Candidate["facts"]["offeredArea"]) {
	return fact?.state === "sourced" && fact.value.unit === "sq_ft"
		? Math.round(fact.value.amount)
		: null;
}

function rateText(fact: Candidate["facts"]["leaseRate"]) {
	if (fact?.state !== "sourced") return null;
	const { amount, unit, period, basis } = fact.value;
	const money = [amount].flat().map((value) => `$${value}`);
	const per = unit === "USD_per_sq_ft" ? "/SF" : "";
	return `${money.join("–")}${per}/${period === "year" ? "yr" : "mo"} ${basis.replace("_", "-").toUpperCase()}`;
}

async function compatibilityRows(
	tx: Tx,
	projection: WebsiteProjection,
): Promise<WebsiteProperty[]> {
	const properties = await propertiesById(
		tx,
		projection.compatibility.map(({ propertyId }) => propertyId),
	);
	return projection.compatibility.map(({ propertyId, candidateId }) => {
		const property = properties.find(({ id }) => id === propertyId);
		const candidate = projection.candidates.find(
			({ id }) => id === candidateId,
		);
		if (!property || !candidate) return invalidPresentation("propertyId");
		return {
			property_id: propertyId,
			name: property.name,
			address: property.address,
			size_sf: squareFeet(candidate.facts.offeredArea),
			rate: rateText(candidate.facts.leaseRate),
		};
	});
}

type Staged = {
	slug: string;
	revision: number;
	photos: Map<string, { key: string; sha256: string }>;
	created: string[];
};

async function stageWebsitePhotos(
	{ database, user, deal }: Scope,
	bucket: Bucket,
	origin: string,
): Promise<Staged | null> {
	const plan = await readPresentationDeal(database, user, deal, async (tx) => {
		const review = await reviewWebsite(tx, deal, origin).catch(
			(error: unknown) => {
				if (error instanceof SaveRefusal) return null;
				throw error;
			},
		);
		if (!review) return null;
		const slug = await websiteSlug(tx, deal);
		const { assets, compatibility } = review.projection;
		return {
			slug,
			revision: await nextWebsiteRevision(tx, slug),
			photos: compatibility.flatMap(({ propertyId, photoCropId }) => {
				const asset = assets.find(({ id }) => id === photoCropId);
				return asset ? [{ propertyId, sha256: asset.sha256 }] : [];
			}),
		};
	});
	if (!plan) return null;
	const staged: Staged = {
		slug: plan.slug,
		revision: plan.revision,
		photos: new Map(),
		created: [],
	};
	try {
		for (const { propertyId, sha256: digest } of plan.photos) {
			const photo = await readVerified(
				bucket,
				presentationCropKey(deal, digest),
				digest,
			);
			if (!photo) return invalidPresentation("media");
			const key = `website-assets/${plan.slug}/${plan.revision}/${propertyId}/${crypto.randomUUID()}`;
			await bucket.put(key, photo.bytes, {
				httpMetadata: { contentType: photo.type ?? "image/png" },
				onlyIf: { etagDoesNotMatch: "*" },
				sha256: digest,
			});
			staged.created.push(key);
			staged.photos.set(propertyId, { key, sha256: digest });
		}
	} catch (error) {
		await discard(bucket, staged.created);
		throw error;
	}
	return staged;
}

async function discard(bucket: Bucket, keys: string[]) {
	if (keys.length) await bucket.delete(keys);
}

export async function publishWebsite(
	scope: Scope,
	{ bucket, origin }: { bucket: Bucket; origin: string },
	{
		idempotencyKey,
		target,
		sharing,
	}: Omit<WebsitePublish, "sharing"> & {
		sharing: WebsitePublish["sharing"] | undefined;
	},
) {
	if (!sharing)
		throw new SaveRefusal(
			new Refusal(422, "missing_required", { fields: ["sharing"] }),
		);
	const { database, user, deal } = scope;
	const staged = await stageWebsitePhotos(scope, bucket, origin);
	let kept = false;
	try {
		const answer = await runNextSave(
			database,
			{
				stamp: { user },
				verb: "publishPresentationWebsite",
				args: { idempotency_key: idempotencyKey, deal, target, sharing },
				partnerReceipt: true,
			},
			async (tx) => {
				if (!(await lockWebsiteDeal(tx, deal)))
					throw new SaveRefusal(new Refusal(404, "not_found"));
				const review = await reviewWebsite(tx, deal, origin);
				if (review.target.revision !== target.revision)
					throw new SaveRefusal(
						new Refusal(409, "version_conflict", {
							latestRevision: review.target.revision,
						}),
					);
				if (review.target.digest !== target.digest || !staged)
					throw reviewChanged();
				if (
					!sameSet(
						sharing.propertyIds,
						review.sharing.map(({ propertyId }) => propertyId),
					) ||
					!sameSet(
						sharing.audience,
						review.audience.map(({ partyId }) => partyId),
					)
				)
					throw reviewChanged({ reason: "sharing_changed" });
				await requireMigratedWebsite(tx, deal);
				if ((await websiteSlug(tx, deal)) !== staged.slug)
					throw reviewChanged();
				const broker = await userId(tx, user);
				await tx
					.insertInto("deal_property")
					.values(
						sharing.propertyIds.map((property_id) => ({
							deal_id: deal,
							property_id,
							changed_at: sql<string>`now()`,
						})),
					)
					.onConflict((conflict) =>
						conflict.columns(["deal_id", "property_id"]).doNothing(),
					)
					.execute();
				const propertyReleaseIds: string[] = [];
				for (const property of review.sharing) {
					const id = await releaseSubject(
						tx,
						{ deal, user: broker },
						"property",
						property.propertyId,
					);
					if (!id) throw reviewChanged();
					propertyReleaseIds.push(id);
				}
				const { slug, revision, photos } = staged;
				await registerPortalWebsite(tx, deal, slug);
				await recordWebsiteRevision(tx, {
					slug,
					revision,
					properties: await compatibilityRows(tx, review.projection),
					photos,
				});
				const releaseId = await releaseWebsiteRevision(tx, {
					deal,
					slug,
					revision,
					broker,
				});
				await tx
					.insertInto("portal_presentation_release")
					.values({
						release_id: releaseId,
						deal_id: deal,
						kind: "website_revision",
						draft_revision: target.revision,
						projection: JSON.stringify(review.projection),
					})
					.execute();
				await tx
					.insertInto("portal_website_redirect")
					.values({ deal_id: deal })
					.onConflict((conflict) => conflict.column("deal_id").doNothing())
					.execute();
				const redirect = await tx
					.selectFrom("portal_website_redirect")
					.select("id")
					.where("deal_id", "=", deal)
					.where("disabled_at", "is", null)
					.executeTakeFirstOrThrow();
				return {
					kind: "website",
					releaseId,
					websiteRevision: revision,
					url: websiteUrl(origin, redirect.id),
					propertyReleaseIds,
				} satisfies PresentationPublication;
			},
		);
		kept = !answer.replayed;
		return answer;
	} finally {
		if (!kept && staged) await discard(bucket, staged.created);
	}
}

async function syncPlanStops(
	tx: Tx,
	deal: string,
	plan: string,
	key: string,
	stops: { propertyId: string; appointmentLocal: string | null }[],
) {
	const saved = await planSnapshot(tx, deal, plan).executeTakeFirstOrThrow();
	const unchanged =
		saved.stops.length === stops.length &&
		saved.stops.every(
			(stop, index) =>
				stop.property_id === stops[index]?.propertyId &&
				stop.planned_start_time === stops[index]?.appointmentLocal,
		);
	if (unchanged) return;
	await savePlan(tx, {
		deal_id: deal,
		tour_id: plan,
		idempotency_key: key,
		revision: saved.revision,
		planned_on: saved.planned_on,
		planned_start_time: saved.planned_start_time,
		notes: saved.notes,
		stops: stops.map(({ propertyId, appointmentLocal }) => ({
			property_id: propertyId,
			planned_start_time: appointmentLocal,
		})),
	});
}

const refusalSchema = z.looseObject({ error: z.string() });

export async function publishTour(
	{ database, user, deal }: Scope,
	bucket: Bucket,
	{ idempotencyKey, target, timeZone }: TourPublish,
) {
	await verifyPacket(bucket, deal, target.pdf);
	const answer = await runNextSave(
		database,
		{
			stamp: { user },
			verb: "publishPresentationTour",
			args: { idempotency_key: idempotencyKey, deal, target, timeZone },
			partnerReceipt: true,
		},
		async (tx) => {
			if (!(await lockWebsiteDeal(tx, deal)))
				throw new SaveRefusal(new Refusal(404, "not_found"));
			const { review, brand, crops, visitMinutes } = await reviewTour(
				tx,
				deal,
				{ pdf: target.pdf, timeZone },
			);
			if (review.target.revision !== target.revision)
				throw new SaveRefusal(
					new Refusal(409, "version_conflict", {
						latestRevision: review.target.revision,
					}),
				);
			if (review.target.digest !== target.digest) throw reviewChanged();
			const plan = review.target.planBase.planId;
			await syncPlanStops(tx, deal, plan, idempotencyKey, review.stops);
			const { revision } = await planSnapshot(
				tx,
				deal,
				plan,
			).executeTakeFirstOrThrow();
			const durations = Object.fromEntries(
				visitMinutes.flatMap((minutes, index) =>
					minutes ? [[String(index + 1), { duration_minutes: minutes }]] : [],
				),
			);
			const published = await publishItinerary(
				tx,
				deal,
				plan,
				tourItineraryInput.parse({
					time_zone: review.timeZone,
					revision,
					...(Object.keys(durations).length && {
						planning: { stops: durations },
					}),
				}),
			);
			if ("refused" in published)
				throw reviewChanged({
					reason: refusalSchema.parse(await published.refused.json()).error,
				});
			let releaseId = published.release_id;
			if (!published.created) {
				await tx
					.updateTable("portal_release")
					.set({ withdrawn_at: sql<string>`statement_timestamp()` })
					.where("id", "=", releaseId)
					.execute();
				({ id: releaseId } = await tx
					.insertInto("portal_release")
					.values({
						deal_id: deal,
						kind: "tour_revision",
						subject_id: published.tour_revision_id,
						released_by: await userId(tx, user),
					})
					.returning("id")
					.executeTakeFirstOrThrow());
			}
			const projection = tourProjection(
				review.candidates,
				brand,
				crops,
				published.tour_revision_id,
				target.pdf,
			);
			await tx
				.insertInto("portal_presentation_release")
				.values({
					release_id: releaseId,
					deal_id: deal,
					kind: "tour_revision",
					draft_revision: target.revision,
					projection: JSON.stringify(projection),
					pdf_sha256: target.pdf,
					pdf_object_key: packetObjectKey(deal, target.pdf),
				})
				.execute();
			return {
				kind: "tour",
				releaseId,
				itineraryId: published.tour_revision_id,
				planId: plan,
				planRevision: published.plan_revision,
				pdf: target.pdf,
			} satisfies PresentationPublication;
		},
	);
	return answer;
}
