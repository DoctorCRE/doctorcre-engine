import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type RfpLoiBlocker,
	type RfpLoiConstruction,
	type RfpLoiEconomics,
	type RfpLoiPreview,
	type RfpLoiReview,
	type RfpLoiSelection,
	type RfpLoiTarget,
	rfpLoiKinds,
	rfpLoiReviewComplete,
} from "../../shared/rfp-loi.ts";
import { heldEmails } from "../contact-holds.ts";
import type { JsonValue } from "../database.d.ts";
import { docFileBytes } from "../doc-file-binding.ts";
import {
	documentTemplateSchemaSpec,
	preparePackageWord,
	readTemplateClauseSources,
	templateMime,
} from "../doc-file-templates.ts";
import { readPackageKnowledge } from "../doc-knowledge-gates.ts";
import type { DocSkillBindings } from "../doc-skill-results.ts";
import { draftRfpLoiEmail } from "../email-templates/draft.ts";
import type { DealFacts } from "../email-templates/template.ts";
import { failureKind } from "../failure.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { sortedHash } from "../save.ts";
import { isUuid } from "../uuid.ts";
import { readRepresentation } from "./representation.ts";

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const selection = {
	kind: z.enum(rfpLoiKinds),
	property_id: uuid,
	counterparty_id: uuid,
	offer_id: uuid.optional(),
};
const command = z.union([
	z.strictObject({ ...selection, action: z.literal("preview") }),
	z.strictObject({
		...selection,
		action: z.enum(["word", "email"]),
		fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
		review: z.strictObject({ partner: z.boolean(), professional: z.boolean() }),
	}),
]);

const counterpartyRoles = [
	"listing_agent",
	"landlord_rep",
	"landlord",
	"property_owner",
	"seller",
	"seller_broker",
];
const eligibleTargets = (deal: string) => sql`
	select dp.property_id, owner.party_id
	from deal_property dp join building_ownership owner using (property_id)
	where dp.deal_id = ${deal}::uuid and owner.kind in ('owner', 'listing_agent', 'landlord_rep')
		and coalesce(owner.started_on, '-infinity'::date) <= knowledge_business_day()
		and coalesce(owner.ended_on, 'infinity'::date) > knowledge_business_day()
	union
	select property_id, from_party_id from offer
	where deal_id = ${deal}::uuid and from_role = any(${counterpartyRoles}::text[])
`;

async function readTargets(db: Transaction<DB>, deal: string) {
	const { rows } = await sql<RfpLoiTarget>`
		with target as (${eligibleTargets(deal)})
		select target.property_id, p.address as property_address,
			target.party_id as counterparty_id, c.name as counterparty_name,
			(select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'round', o.round) order by o.round desc), '[]')
				from offer o where (o.deal_id, o.property_id, o.from_party_id) = (${deal}::uuid, p.id, c.id)
				and o.from_role = any(${counterpartyRoles}::text[])
				and o.status in ('open', 'countered', 'accepted')) as offers
		from target join property p on p.id = target.property_id join party c on c.id = target.party_id
		where not exists (select from deal_party client where (client.deal_id, client.party_id, client.role) = (${deal}::uuid, c.id, 'client'))
		order by p.address, c.name, p.id, c.id
	`.execute(db);
	return { targets: rows };
}

type Entity = NonNullable<RfpLoiPreview["client_entity"]> & {
	kind: "person" | "company";
};

type TargetContext = {
	branch: string | null;
	deal_kind: string | null;
	phase: string | null;
	building_type: string | null;
	existing_building: boolean | null;
	client_entity: Entity | null;
	representation_role: string | null;
	property_address: string;
	counterparty_name: string;
	counterparty_kind: "person" | "company";
	email: string | null;
	partner_name: string | null;
};

async function readTarget(
	db: Transaction<DB>,
	deal: string,
	input: RfpLoiSelection,
) {
	const {
		rows: [target],
	} = await sql<TargetContext>`
		with target as (${eligibleTargets(deal)})
		select case when d.renews_lease_id is not null then 'renewal'
				when d.kind is null and d.reason in ('start_up', 'relocation', 'expansion', 'additional_office') then 'lease'
				else d.kind end as branch,
			d.kind as deal_kind, state.phase,
			p.address as property_address, p.building_type,
			p.year_built < extract(year from knowledge_business_day()) as existing_building,
			client.entity as client_entity,
			case when client.entity is null then null
				when client.landlord then 'landlord' when client.seller then 'seller'
				when d.renews_lease_id is not null or d.kind = 'lease'
					or (d.kind is null and d.reason in ('start_up', 'relocation', 'expansion', 'additional_office')) then 'tenant'
				when d.kind in ('purchase', 'land') then 'buyer' else 'client' end as representation_role,
			c.name as counterparty_name, c.kind as counterparty_kind, owner.name as partner_name,
			(select coalesce(max(e.address) filter (where e.is_primary),
				case when count(*) = 1 then max(e.address) end)
				from party_email e where e.party_id = c.id and e.label = 'work') as email
		from target
		join property p on p.id = target.property_id
		join party c on c.id = target.party_id
		join deal d on d.id = ${deal}::uuid
		left join deal_state state on state.deal_id = d.id
		left join party owner on owner.id = d.owner_user_id
		cross join lateral (
			select case when count(*) = 1 then (jsonb_agg(jsonb_build_object('id', cp.id, 'name', cp.name, 'kind', cp.kind)) -> 0) end as entity,
				bool_or(exists (select from deal_party actor where (actor.deal_id, actor.party_id, actor.role) = (d.id, cp.id, 'landlord'))) as landlord,
				bool_or(exists (select from deal_party actor where (actor.deal_id, actor.party_id, actor.role) = (d.id, cp.id, 'seller'))) as seller
			from deal_party linked join party cp on cp.id = linked.party_id
			where linked.deal_id = d.id and linked.role = 'client'
		) client
		where (p.id, c.id) = (${input.property_id}::uuid, ${input.counterparty_id}::uuid)
			and not exists (select from deal_party own where (own.deal_id, own.party_id, own.role) = (d.id, c.id, 'client'))
	`.execute(db);
	return target;
}

function constructionOf(target: TargetContext): RfpLoiConstruction | null {
	const type = target.building_type
		?.trim()
		.toLowerCase()
		.replaceAll(/[-_ ]+/g, " ");
	if (
		target.deal_kind === "build_to_suit" ||
		type === "new construction" ||
		type === "build to suit"
	)
		return "new_construction";
	if (
		type === "existing" ||
		type === "existing space" ||
		target.existing_building
	)
		return "existing";
	return null;
}

type ScopedOffer = {
	economics: RfpLoiEconomics;
	expiry: string | null;
	offer_documents: RfpLoiPreview["offer_documents"];
};

async function readOffer(
	db: Transaction<DB>,
	deal: string,
	input: RfpLoiSelection,
) {
	const {
		rows: [offer],
	} = await sql<ScopedOffer>`
		select jsonb_strip_nulls(jsonb_build_object(
			'rent_per_sf_yr', o.rent_per_sf_yr::text, 'nnn_per_sf_yr', o.nnn_per_sf_yr::text,
			'term_months', o.term_months::text, 'ti_per_sf', o.ti_per_sf::text,
			'free_rent_months', o.free_rent_months::text, 'escalation_pct', o.escalation_pct::text,
			'commencement_on', o.commencement_on::text,
			'commencement_days_after_delivery', o.commencement_days_after_delivery::text
		)) as economics,
		case when cd.status = 'open' then cd.due_on::text
			when cd.status is null then o.expires_on::text end as expiry,
		(select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name) order by d.id), '[]')
			from offer_document od join document d on d.id = od.document_id
			where od.offer_id = o.id and coalesce(d.deal_id, o.deal_id) = o.deal_id
				and not exists (
					select from offer_document other join offer offered on offered.id = other.offer_id
					where other.document_id = d.id and (offered.deal_id, offered.property_id, offered.from_party_id)
						<> (o.deal_id, o.property_id, o.from_party_id)
				)) as offer_documents
		from offer o left join critical_date cd on cd.offer_id = o.id and cd.kind = 'loi_expiry'
		where (o.deal_id, o.property_id, o.from_party_id, o.id) =
			(${deal}::uuid, ${input.property_id}::uuid, ${input.counterparty_id}::uuid, ${input.offer_id ?? null}::uuid)
			and o.from_role = any(${counterpartyRoles}::text[]) and o.status in ('open','countered','accepted')
	`.execute(db);
	return offer;
}

type Template = {
	key: string;
	sha256: string;
	bytes: number;
	todo_key: string | null;
	schema_spec: JsonValue;
	concepts: string[];
	clause_concepts: string[];
};

async function readPackageConcepts(
	db: Transaction<DB>,
	deal: string,
	target: TargetContext,
	construction: RfpLoiConstruction | null,
) {
	const facts = [
		target.branch,
		target.representation_role,
		construction,
	].flatMap((value) => (value ? [value, value.replaceAll("_", " ")] : []));
	const {
		rows: [row],
	} = await sql<{ concepts: string[] | null }>`
		select array_agg(concept order by concept) as concepts
		from (
		select concept from deal_active_concepts(${deal}::uuid)
		where matched_by = 'structural' and concept in ('renewal_posture', 'de_novo_startup')
		union select concept from knowledge_concept_synonym where alias = any(${facts}::text[])
		union select slug from knowledge_concept where slug = any(${facts}::text[])
		) matched
	`.execute(db);
	return row?.concepts ?? [];
}

async function readPackageTemplates(
	db: Transaction<DB>,
	input: RfpLoiSelection,
	target: TargetContext,
	concepts: string[],
) {
	const { rows } = await sql<
		Template & { mandatory: boolean; applicable: boolean; priority: number }
	>`
		select t.key, t.sha256, t.bytes, t.todo_key, t.schema_spec,
			num_nonnulls(t.deal_kind, t.phase, t.todo_key) as priority,
			t.retired_on is null and t.format = 'docx' as applicable,
			exists (select from knowledge_concept_link l where l.document_template_key = t.key
				and l.enforcement = 'mandatory_template' and l.concept = any(${concepts}::text[])) as mandatory,
			array(select distinct l.concept from knowledge_concept_link l where l.document_template_key = t.key order by l.concept) as concepts,
			array(select distinct l.concept from knowledge_concept_link l join knowledge_concept k on k.slug = l.concept
				where l.document_template_key = t.key and k.kind = 'clause' order by l.concept) as clause_concepts
		from company_document_template t
		where t.role = ${input.kind} and (t.deal_kind is null or t.deal_kind = ${target.deal_kind})
			and (t.phase is null or t.phase = ${target.phase}) and (t.todo_key is null or t.todo_key = 'loi_submission')
		order by priority desc, t.key
	`.execute(db);
	const required = rows.filter(({ mandatory }) => mandatory);
	const [first, second] = rows.filter(({ applicable }) => applicable);
	if (required.length) {
		const [only] = required;
		return required.length === 1 && only?.applicable ? only : undefined;
	}
	return first && first.priority !== second?.priority ? first : undefined;
}

function factsOf(target: TargetContext, expiry: string | null): DealFacts {
	return {
		name: null,
		property_address: target.property_address,
		partner_name: target.partner_name,
		parties: [
			...(target.client_entity
				? [{ ...target.client_entity, role: "client", email: null }]
				: []),
			{
				role: "landlord_or_seller_broker",
				name: target.counterparty_name,
				kind: target.counterparty_kind,
				email: target.email,
			},
		],
		confirmed_dates: expiry ? [{ kind: "loi_expiry", due_on: expiry }] : [],
	};
}

function wordSlots(
	target: TargetContext,
	offer: ScopedOffer | undefined,
	construction: RfpLoiConstruction | null,
) {
	const values = {
		"party.client.name": target.client_entity?.name,
		"deal.property_address": target.property_address,
		"deal.partner_name": target.partner_name,
		"party.landlord_or_seller_broker.name": target.counterparty_name,
		"party.landlord_or_seller_broker.email": target.email,
		"date.loi_expiry": offer?.expiry,
		"deal.construction": construction,
		"deal.branch": target.branch,
		"deal.representation_role": target.representation_role,
		...Object.fromEntries(
			Object.entries(offer?.economics ?? {}).map(([key, value]) => [
				`offer.${key}`,
				value,
			]),
		),
	};
	return new Map(
		Object.entries(values).filter(
			(entry): entry is [string, string] =>
				typeof entry[1] === "string" && entry[1].trim() !== "",
		),
	);
}

function requiredReviews(
	kind: RfpLoiSelection["kind"],
	construction: RfpLoiConstruction | null,
): RfpLoiReview[] {
	return [
		"partner",
		...(kind === "loi" || construction === "new_construction"
			? (["counsel"] as const)
			: []),
		...(construction === "new_construction" ? (["construction"] as const) : []),
	];
}

async function readPackageWording(
	db: Transaction<DB>,
	deal: string,
	input: RfpLoiSelection,
	target: TargetContext,
	construction: RfpLoiConstruction | null,
	expiry: string | null,
) {
	const activeConcepts = await readPackageConcepts(
		db,
		deal,
		target,
		construction,
	);
	const template = await readPackageTemplates(
		db,
		input,
		target,
		activeConcepts,
	);
	const spec = documentTemplateSchemaSpec.safeParse(template?.schema_spec).data;
	const required = [
		...new Set([
			...(spec?.clauses ?? []),
			...(template?.clause_concepts ?? []),
		]),
	].sort();
	const concepts = [
		...new Set([...activeConcepts, ...(template?.concepts ?? []), ...required]),
	];
	const clauses =
		template && spec
			? await readTemplateClauseSources(
					db,
					deal,
					concepts,
					required,
					template.todo_key,
					activeConcepts,
				)
			: [];
	const { rules, unresolved } = await readPackageKnowledge(db, deal, concepts);
	const draft = construction
		? await draftRfpLoiEmail(db, factsOf(target, expiry), construction)
		: null;
	const email = draft && { subject: draft.subject, body: draft.body };
	const blockers: RfpLoiBlocker[] = unresolved.map((label) => ({
		code: "missing_rule",
		label,
	}));
	for (const label of required)
		if (!clauses.some(({ concept }) => concept === label))
			blockers.push({ code: "missing_clause", label });
	if (!template || !spec)
		blockers.push({
			code: "missing_template",
			label: "Applicable company Word template",
		});
	if (!email?.subject.trim() || !email.body.trim())
		blockers.push({
			code: "missing_template",
			label: "Applicable RFP / LOI email template",
		});
	for (const field of draft?.unfilled ?? [])
		blockers.push({
			code: "missing_slot",
			label:
				field.kind === "fill" ? field.label : `Email ${field.field} choice`,
		});
	return {
		template,
		spec,
		clauses,
		rules,
		email,
		blockers,
		variantId: draft?.variant_id,
	};
}

function contextBlockers(
	target: TargetContext,
	construction: RfpLoiConstruction | null,
): RfpLoiBlocker[] {
	const needed = {
		"Deal branch": target.branch,
		"Construction status": construction,
		"Client entity": target.client_entity?.name,
		"Representation role": target.representation_role,
		"Counterparty work email": target.email,
	};
	return Object.entries(needed).flatMap(([label, value]) =>
		value?.trim() ? [] : [{ code: "missing_slot", label }],
	);
}

async function readPackage(
	db: Transaction<DB>,
	deal: string,
	input: RfpLoiSelection,
) {
	const target = await readTarget(db, deal, input);
	if (!target) return null;
	const offer = input.offer_id ? await readOffer(db, deal, input) : undefined;
	if (input.offer_id && !offer) return null;
	const construction = constructionOf(target);
	const { template, spec, clauses, rules, email, variantId, blockers } =
		await readPackageWording(
			db,
			deal,
			input,
			target,
			construction,
			offer?.expiry ?? null,
		);
	blockers.push(...contextBlockers(target, construction));
	const representation = await readRepresentation(db, deal);
	if (representation.outreach !== "clear")
		blockers.push({
			code: "representation_unconfirmed",
			label: "Signed representation agreement or partner waiver",
		});
	if (
		target.email &&
		(await heldEmails([target.email]).execute(db)).rows.length
	)
		blockers.push({
			code: "recipient_on_hold",
			label: "Counterparty work email",
		});
	const preview = {
		kind: input.kind,
		branch: target.branch,
		construction,
		representation_role: target.representation_role,
		client_entity: target.client_entity && {
			id: target.client_entity.id,
			name: target.client_entity.name,
		},
		property_address: target.property_address,
		counterparty_name: target.counterparty_name,
		recipient: target.email
			? { name: target.counterparty_name, email: target.email }
			: null,
		economics: offer?.economics ?? {},
		expiry: offer?.expiry ?? null,
		attachments: template ? [`${input.kind.toUpperCase()} draft.docx`] : [],
		offer_documents: offer?.offer_documents ?? [],
		clauses,
		rules,
		blockers,
		email,
		reviews: requiredReviews(input.kind, construction),
	} satisfies Omit<RfpLoiPreview, "fingerprint">;
	const fingerprint = sortedHash({
		deal,
		selection: {
			kind: input.kind,
			property_id: input.property_id,
			counterparty_id: input.counterparty_id,
			offer_id: input.offer_id ?? null,
		},
		preview,
		template,
		representation,
		target,
		variant: variantId,
	});
	return {
		preview: { ...preview, fingerprint },
		template,
		section: spec?.clauses_section,
		slots: wordSlots(target, offer, construction),
	};
}

async function prepareWord(
	bucket: DocSkillBindings["DEAL_DOCUMENTS"],
	pkg: NonNullable<Awaited<ReturnType<typeof readPackage>>>,
) {
	const template = pkg.template;
	if (!template || !bucket) return null;
	try {
		const file = await bucket.get(`company-templates/${template.sha256}`);
		if (!file) return null;
		const bytes = Buffer.from(await new Response(file.body).arrayBuffer());
		if (
			bytes.length !== template.bytes ||
			docFileBytes(bytes).sha256 !== template.sha256
		)
			return null;
		return await preparePackageWord(
			bytes,
			pkg.slots,
			new Map(pkg.preview.clauses.map(({ concept, text }) => [concept, text])),
			pkg.section,
		);
	} catch (error) {
		console.warn("package template unavailable:", failureKind(error));
		return null;
	}
}

type Environment = DatabaseEnv & { Bindings: DocSkillBindings };

export const rfpLoi = new Hono<Environment>()
	.use("/deals/:deal/rfp-loi", async (c, next) => {
		c.header("Cache-Control", "private, no-store");
		await next();
	})
	.get("/deals/:deal/rfp-loi", async (c) => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return c.json({ error: "not_found" }, 404);
		const database = c.env.DATABASE;
		if (!database) return c.json({ error: "database_unavailable" }, 503);
		try {
			const data = await nextPartnerRead(
				database.connectionString,
				c.get("partner").slug,
				async (db, user) => (user ? readTargets(db, deal) : null),
			);
			return data ? c.json(data) : c.json({ error: "not_found" }, 404);
		} catch (error) {
			console.warn("package targets unavailable:", failureKind(error));
			return c.json({ error: "database_unavailable" }, 503);
		}
	})
	.post("/deals/:deal/rfp-loi", async (c) => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return c.json({ error: "not_found" }, 404);
		const parsed = command.safeParse(await c.req.json().catch(() => null));
		if (!parsed.success) return c.json({ error: "invalid_arguments" }, 400);
		const database = c.env.DATABASE;
		if (!database) return c.json({ error: "database_unavailable" }, 503);
		const input = parsed.data;
		const read = () =>
			nextPartnerRead(
				database.connectionString,
				c.get("partner").slug,
				async (db, user) => (user ? readPackage(db, deal, input) : null),
			);
		try {
			const pkg = await read();
			if (!pkg) return c.json({ error: "not_found" }, 404);
			const { preview } = pkg;
			if (
				input.action !== "preview" &&
				input.fingerprint !== preview.fingerprint
			)
				return c.json({ error: "target_changed" }, 409);
			const word = await prepareWord(c.env.DEAL_DOCUMENTS, pkg);
			const blockers = [
				...preview.blockers,
				...(word?.blockers ??
					(pkg.template
						? [
								{
									code: "missing_template" as const,
									label: "Usable company Word file and clause anchors",
								},
							]
						: [])),
			];
			if (input.action === "preview")
				return c.json({
					...preview,
					blockers: [
						...new Map(
							blockers.map((item) => [`${item.code}/${item.label}`, item]),
						).values(),
					],
				});
			if (
				!word ||
				blockers.length ||
				!rfpLoiReviewComplete(preview.reviews, input.review)
			)
				return c.json({ error: "package_blocked", blockers }, 422);
			// The object read can outlast a deal edit. Check the reviewed snapshot again before releasing it.
			if ((await read())?.preview.fingerprint !== preview.fingerprint)
				return c.json({ error: "target_changed" }, 409);
			if (input.action === "email")
				return c.json({ recipient: preview.recipient, ...preview.email });
			return c.body(new Uint8Array(word.render()), 200, {
				"Content-Type": templateMime.docx,
				"Content-Disposition": `attachment; filename="${preview.attachments[0]}"`,
			});
		} catch (error) {
			console.warn("package unavailable:", failureKind(error));
			return c.json({ error: "database_unavailable" }, 503);
		}
	});
