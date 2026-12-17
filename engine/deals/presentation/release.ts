import { createHash } from "node:crypto";
import type { Transaction } from "kysely";
import type {
	Presentation,
	PresentationPublicationState,
	PresentationReview,
} from "../../../shared/presentation.ts";
import { approvedBrandSchema } from "../../../shared/presentation-release.ts";
import { Refusal } from "../../answer.ts";
import type { DB } from "../../next-database.d.ts";
import { SaveRefusal } from "../../save.ts";
import { tourCandidates, websiteProjection } from "./client-projection.ts";
import { invalidPresentation } from "./contract.ts";
import { DEFAULT_PRACTICE_BRAND } from "./packet/model.ts";
import { readPresentation } from "./store.ts";

type Tx = Transaction<DB>;
type WebsiteReview = Extract<PresentationReview, { kind: "website" }>;
type TourReview = Extract<PresentationReview, { kind: "tour" }>;

export const reviewChanged = (extra: Record<string, unknown> = {}) =>
	new SaveRefusal(new Refusal(409, "target_changed", extra));

const digestOf = (value: unknown) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const websiteUrl = (origin: string, redirect: string) =>
	new URL(`/w/${redirect}`, origin).href;

async function brandOf(tx: Tx, { brand }: Presentation) {
	if (brand.kind === "practice") {
		const { name, primaryColor, accentColor } = DEFAULT_PRACTICE_BRAND;
		return { name, primaryColor, accentColor };
	}
	const row = await tx
		.selectFrom("presentation_approved_brand")
		.select("profile")
		.where("id", "=", brand.brandId)
		.executeTakeFirst();
	return approvedBrandSchema.parse(row?.profile);
}

async function cropDigests(tx: Tx, deal: string, presentation: Presentation) {
	const ids = [
		...new Set(
			Object.values(presentation.candidates).flatMap(({ media }) =>
				media.map(({ cropId }) => cropId),
			),
		),
	];
	if (!ids.length) return new Map<string, string>();
	const rows = await tx
		.selectFrom("deal_presentation_crop")
		.select(["id", "sha256"])
		.where("deal_id", "=", deal)
		.where("id", "in", ids)
		.execute();
	return new Map(rows.map(({ id, sha256 }) => [id, sha256]));
}

function audienceOf(tx: Tx, deal: string) {
	return tx
		.selectFrom("portal_enrollment as e")
		.innerJoin("portal_contact as c", "c.party_id", "e.party_id")
		.innerJoin("party as p", "p.id", "e.party_id")
		.select(["e.party_id as partyId", "p.name"])
		.where("e.deal_id", "=", deal)
		.where("e.revoked_at", "is", null)
		.where("c.revoked_at", "is", null)
		.orderBy("p.name")
		.orderBy("e.party_id")
		.execute();
}

function liveWebsite(tx: Tx, deal: string) {
	return tx
		.selectFrom("portal_release")
		.select(["id", "website_revision", "website_slug"])
		.where("deal_id", "=", deal)
		.where("kind", "=", "website_revision")
		.where("withdrawn_at", "is", null)
		.executeTakeFirst();
}

async function websiteRedirect(tx: Tx, deal: string) {
	const row = await tx
		.selectFrom("portal_website_redirect")
		.select("id")
		.where("deal_id", "=", deal)
		.where("disabled_at", "is", null)
		.executeTakeFirst();
	return row?.id;
}

function sharedProperties(tx: Tx, deal: string) {
	return tx
		.selectFrom("portal_release")
		.select(["subject_id", "id"])
		.where("deal_id", "=", deal)
		.where("kind", "=", "property")
		.where("withdrawn_at", "is", null)
		.orderBy("subject_id")
		.execute();
}

export function propertiesById(tx: Tx, ids: readonly string[]) {
	return tx
		.selectFrom("property")
		.select(["id", "name", "address"])
		.where("id", "in", ids)
		.limit(ids.length)
		.execute();
}

export async function reviewWebsite(tx: Tx, deal: string, origin: string) {
	const { revision, presentation } = await readPresentation(tx, deal);
	const projection = websiteProjection(
		presentation,
		await brandOf(tx, presentation),
		await cropDigests(tx, deal, presentation),
	);
	const propertyIds = projection.compatibility.map(
		({ propertyId }) => propertyId,
	);
	if (!revision || !propertyIds.length) invalidPresentation("propertyId");
	const properties = await propertiesById(tx, propertyIds);
	const shared = new Set(
		(await sharedProperties(tx, deal)).map(({ subject_id }) => subject_id),
	);
	const sharing = propertyIds.map((propertyId) => {
		const property = properties.find(({ id }) => id === propertyId);
		if (!property) return invalidPresentation("propertyId");
		return {
			propertyId,
			label: property.name ?? property.address,
			alreadyShared: shared.has(propertyId),
		};
	});
	const audience = await audienceOf(tx, deal);
	const live = await liveWebsite(tx, deal);
	const websiteBase =
		live?.website_revision != null
			? { releaseId: live.id, revision: live.website_revision }
			: null;
	const redirect = live && (await websiteRedirect(tx, deal));
	const digest = digestOf({
		revision,
		projection,
		websiteBase,
		audience: audience.map(({ partyId }) => partyId),
		sharing: propertyIds,
	});
	return {
		kind: "website",
		target: { kind: "website", revision, digest, websiteBase },
		projection,
		audience,
		sharing,
		url: redirect ? websiteUrl(origin, redirect) : null,
	} satisfies WebsiteReview;
}

async function liveTour(tx: Tx, deal: string, plan: string) {
	const row = await tx
		.selectFrom("portal_release as r")
		.innerJoin("portal_tour_revision as v", "v.id", "r.subject_id")
		.select(["r.id", "v.id as itinerary"])
		.where("r.deal_id", "=", deal)
		.where("r.kind", "=", "tour_revision")
		.where("r.withdrawn_at", "is", null)
		.where("v.tour_plan_id", "=", plan)
		.executeTakeFirst();
	return row ? { releaseId: row.id, itineraryId: row.itinerary } : null;
}

export async function reviewTour(
	tx: Tx,
	deal: string,
	{ pdf, timeZone }: { pdf: string; timeZone?: string | undefined },
) {
	const { revision, presentation } = await readPresentation(tx, deal);
	const tour = presentation.tour;
	if (!tour?.stops.length || !("planId" in tour.target))
		return invalidPresentation("tour");
	if (!timeZone) return invalidPresentation("timeZone");
	const planBase = {
		planId: tour.target.planId,
		baseRevision: tour.target.baseRevision,
	};
	const plan = await tx
		.selectFrom("tour_plan")
		.select("revision")
		.where("id", "=", planBase.planId)
		.where("deal_id", "=", deal)
		.where("completed_activity_id", "is", null)
		.where("cancelled_at", "is", null)
		.executeTakeFirst();
	if (!plan) return invalidPresentation("tour");
	if (plan.revision !== planBase.baseRevision)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_revision: plan.revision }),
		);
	const stops = tour.stops.map(({ id, candidateId, appointmentLocal }) => {
		const propertyId = presentation.candidates[candidateId]?.propertyId;
		if (!propertyId) return invalidPresentation("propertyId");
		return {
			stopId: id,
			candidateId,
			propertyId,
			appointmentLocal: appointmentLocal ?? null,
		};
	});
	const candidates = tourCandidates(presentation);
	const brand = await brandOf(tx, presentation);
	const tourReleaseBase = await liveTour(tx, deal, planBase.planId);
	const digest = digestOf({
		revision,
		timeZone,
		planBase,
		tourReleaseBase,
		pdf,
		stops,
		candidates,
		brand,
	});
	const review = {
		kind: "tour",
		target: {
			kind: "tour",
			revision,
			digest,
			planBase,
			tourReleaseBase,
			pdf,
		},
		timeZone,
		stops,
		candidates,
		audience: await audienceOf(tx, deal),
	} satisfies TourReview;
	return {
		review,
		brand,
		crops: await cropDigests(tx, deal, presentation),
		visitMinutes: tour.stops.map(({ visitMinutes }) => visitMinutes),
	};
}

export async function publicationState(
	tx: Tx,
	deal: string,
	origin: string | null,
): Promise<PresentationPublicationState> {
	const live = await liveWebsite(tx, deal);
	const frozen = (release: string) =>
		tx
			.selectFrom("portal_presentation_release")
			.select(["draft_revision", "pdf_sha256"])
			.where("release_id", "=", release)
			.executeTakeFirst();
	const redirect = live && (await websiteRedirect(tx, deal));
	const tours = await tx
		.selectFrom("portal_release as r")
		.innerJoin("portal_tour_revision as v", "v.id", "r.subject_id")
		.leftJoin("portal_presentation_release as p", "p.release_id", "r.id")
		.select([
			"v.tour_plan_id",
			"r.id",
			"v.id as itinerary",
			"v.plan_revision",
			"p.draft_revision",
			"p.pdf_sha256",
		])
		.where("r.deal_id", "=", deal)
		.where("r.kind", "=", "tour_revision")
		.where("r.withdrawn_at", "is", null)
		.orderBy("v.tour_plan_id")
		.execute();
	return {
		website:
			live?.website_revision != null
				? {
						releaseId: live.id,
						websiteRevision: live.website_revision,
						draftRevision: (await frozen(live.id))?.draft_revision ?? null,
						url: origin && redirect ? websiteUrl(origin, redirect) : null,
					}
				: null,
		tours: tours.map((row) => ({
			planId: row.tour_plan_id,
			releaseId: row.id,
			itineraryId: row.itinerary,
			planRevision: row.plan_revision,
			draftRevision: row.draft_revision,
			pdf: row.pdf_sha256,
		})),
		sharedProperties: (await sharedProperties(tx, deal)).flatMap(
			({ subject_id, id }) =>
				subject_id ? [{ propertyId: subject_id, releaseId: id }] : [],
		),
	};
}
