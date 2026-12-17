import { sql, type Transaction } from "kysely";
import {
	type Presentation,
	presentationSchema,
} from "../../../shared/presentation.ts";
import type { PresentationGuidanceReader } from "../../../shared/presentation-guidance.ts";
import { Refusal } from "../../answer.ts";
import {
	type GuidanceBody,
	guidanceBodySchema,
	type PresentationGuidance,
	presentationGuidanceReviews,
	stagePresentationGuidance,
} from "../../knowledge/presentation.ts";
import type { DB } from "../../next-database.d.ts";
import { SaveRefusal } from "../../save.ts";
import { readPresentation } from "./store.ts";

type Alias = Extract<GuidanceBody, { kind: "heading_alias" }>;
type Field = Alias["field"];
type Unit = Alias["unit"];

// An alias can only name a unit its field already accepts.
const fieldUnits: Record<Field, readonly Unit[]> = {
	buildingArea: ["sq_ft", "acre"],
	offeredArea: ["sq_ft", "acre"],
	leasedArea: ["sq_ft", "acre"],
	landArea: ["sq_ft", "acre"],
	salePrice: ["USD"],
	leaseRate: ["USD_per_sq_ft", "USD"],
	operatingExpenses: ["USD_per_sq_ft", "USD"],
	tenantAllowance: ["USD", "USD_per_sq_ft"],
	yearBuilt: ["year"],
	use: ["text"],
	parking: ["text"],
	availability: ["text"],
	parcelId: ["text"],
	ownerOfRecord: ["text"],
	assessedValue: ["USD"],
	marketValue: ["USD"],
	taxableValue: ["USD"],
	landUse: ["text"],
	zoning: ["text"],
};

const fits = (field: Field, unit: Unit) => fieldUnits[field].includes(unit);

export function resolveHeadingAlias(
	guidance: readonly PresentationGuidance[],
	{ provider, heading }: { provider: string; heading: string },
) {
	const matches = guidance.flatMap((rule) =>
		rule.kind === "heading_alias" &&
		rule.provider === provider &&
		rule.heading === heading &&
		fits(rule.field, rule.unit)
			? [rule]
			: [],
	);
	const [first] = matches;
	if (
		!first ||
		matches.some(
			({ field, unit }) => field !== first.field || unit !== first.unit,
		)
	)
		return null;
	return {
		field: first.field,
		unit: first.unit,
		itemId: first.itemId,
		version: first.version,
	};
}

// A reviewed change applies only while every guidance revision it used is still in force.
export async function requireCurrentGuidance(
	read: PresentationGuidanceReader,
	scope: Parameters<PresentationGuidanceReader>[0],
	bound: readonly Pick<PresentationGuidance, "itemId" | "version">[],
) {
	const current = await read(scope);
	const stale = bound.filter(
		(ref) =>
			!current.some(
				({ itemId, version }) =>
					itemId === ref.itemId && version === ref.version,
			),
	);
	if (stale.length)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { guidance: stale }),
		);
	return current;
}

type Correction = { deal: string; alias: Alias };

const units = new Set<unknown>(Object.values(fieldUnits).flat());
const isUnit = (unit: unknown): unit is Unit => units.has(unit);

function factUnit(value: unknown): Unit {
	if (typeof value === "number") return "year";
	if (value && typeof value === "object" && "unit" in value)
		return isUnit(value.unit) ? value.unit : "text";
	return "text";
}

// A correction is a changed sourced fact on a candidate the previous revision already held.
function corrections(
	deal: string,
	previous: Presentation,
	current: Presentation,
) {
	return Object.values(current.candidates).flatMap((candidate) => {
		const before = previous.candidates[candidate.id];
		if (!before) return [];
		const prior = new Map(Object.entries(before.facts));
		return Object.entries(candidate.facts).flatMap(([field, fact]) => {
			if (
				fact?.state !== "sourced" ||
				JSON.stringify(fact) === JSON.stringify(prior.get(field))
			)
				return [];
			return fact.evidence.flatMap((evidence): Correction[] => {
				if (evidence.kind !== "listing") return [];
				const alias = guidanceBodySchema.safeParse({
					kind: "heading_alias",
					provider: evidence.provider,
					heading: evidence.anchor.split(" · ").at(-1),
					field,
					unit: factUnit(fact.value),
				}).data;
				return alias?.kind === "heading_alias" ? [{ deal, alias }] : [];
			});
		});
	});
}

async function acceptedCorrections(tx: Transaction<DB>) {
	const { rows } = await sql<{
		deal_id: string;
		presentation: unknown;
		previous: unknown;
	}>`
		select deal_id, presentation, previous from (
			select deal_id, revision, presentation, saved_by,
				lag(presentation) over (partition by deal_id order by revision) as previous
			from deal_presentation_revision
			where deal_id in (select deal_id from deal_presentation_revision where saved_by = knowledge_partner())
		) history
		where saved_by = knowledge_partner() and previous is not null
		order by deal_id, revision desc limit 500
	`.execute(tx);
	return rows.flatMap(({ deal_id, presentation, previous }) => {
		const current = presentationSchema.safeParse(presentation).data;
		const before = presentationSchema.safeParse(previous).data;
		return current && before ? corrections(deal_id, before, current) : [];
	});
}

const keyOf = (body: GuidanceBody) => JSON.stringify(body);

export async function readPresentationLessons(tx: Transaction<DB>) {
	const reviews = await presentationGuidanceReviews(tx);
	const known = new Set(reviews.map(({ body }) => keyOf(body)));
	const groups = new Map<
		string,
		{ body: Alias; deals: Set<string>; corrections: number }
	>();
	for (const { deal, alias } of await acceptedCorrections(tx)) {
		const key = keyOf(alias);
		const group = groups.get(key) ?? {
			body: alias,
			deals: new Set(),
			corrections: 0,
		};
		group.deals.add(deal);
		group.corrections++;
		groups.set(key, group);
	}
	const suggestions = [...groups]
		.filter(([key, { deals }]) => deals.size >= 2 && !known.has(key))
		.map(([, { body, deals, corrections }]) => ({
			body,
			deals: deals.size,
			corrections,
		}))
		.sort((a, b) => b.deals - a.deals || b.corrections - a.corrections);
	return { suggestions, reviews };
}

const normalize = (text: string) =>
	text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const numbersIn = (text: string) =>
	(text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) =>
		Number(n.replaceAll(",", "")),
	);

function factValues(value: unknown): (string | number)[] {
	if (typeof value === "string" || typeof value === "number") return [value];
	if (Array.isArray(value)) return value.flatMap(factValues);
	if (!value || typeof value !== "object") return [];
	return Object.entries(value).flatMap(([key, inner]) =>
		["unit", "period", "basis"].includes(key) ? [] : factValues(inner),
	);
}

function clientValues(presentation: Presentation, dealName: string) {
	const candidates = Object.values(presentation.candidates).flatMap(
		({ identity: { address, suite, listingKey }, facts }) => [
			...factValues([address, suite ?? [], listingKey ?? []]),
			...Object.values(facts).flatMap((fact) => {
				if (fact?.state === "sourced") return factValues(fact.value);
				if (fact?.state === "conflict")
					return fact.choices.flatMap(({ value }) => factValues(value));
				return [];
			}),
		],
	);
	return [dealName, ...candidates];
}

function namesClientFact(text: string, values: readonly (string | number)[]) {
	const words = normalize(text);
	const numbers = new Set(numbersIn(text));
	return values.some((value) =>
		typeof value === "number"
			? numbers.has(value)
			: normalize(value).length >= 3 && words.includes(normalize(value)),
	);
}

// Practice rules never carry the deal's client facts, whatever their scope.
export async function stagePresentationLesson(
	tx: Transaction<DB>,
	{
		dealId,
		scope,
		body,
	}: { dealId: string; scope: "personal" | "shared"; body: GuidanceBody },
) {
	const deal = await tx
		.selectFrom("deal")
		.select("name")
		.where("id", "=", dealId)
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
	const { presentation } = await readPresentation(tx, dealId);
	const text =
		body.kind === "heading_alias"
			? `${body.provider} ${body.heading}`
			: body.text;
	if (namesClientFact(text, clientValues(presentation, deal.name)))
		throw new SaveRefusal(
			new Refusal(422, "invalid_field_value", {
				fields: [body.kind === "heading_alias" ? "heading" : "text"],
			}),
		);
	return stagePresentationGuidance(
		tx,
		scope === "shared" ? { body, scope } : { body, scope, dealId },
	);
}
