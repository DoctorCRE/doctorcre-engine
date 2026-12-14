import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { agreementId, readAgreement } from "../deals/representation.ts";
import type { DocPendingDecision } from "../doc-continuity.ts";
import { docText } from "../doc-text.ts";
import type { DB } from "../next-database.d.ts";
import { isUuid } from "../uuid.ts";
import {
	readVendorOutreach,
	vendorOutreachReadiness,
} from "../vendors/read.ts";
import {
	type DealFacts,
	fillTemplate,
	partFromRow,
	pickVariant,
	TemplateDraftError,
	type VariantFacts,
	variantAxes,
	variantFromRow,
} from "./template.ts";

const slug = z.string().regex(/^[a-z][a-z0-9_]*$/);
const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
export const templateDraftInput = z.strictObject({
	template_key: slug.optional(),
	deal_id: uuid.optional(),
	event: slug.optional(),
	vendor_party_id: uuid.optional(),
	answers: z
		.strictObject({
			property_type: z.enum(variantAxes.property_type).optional(),
			financing: z.enum(variantAxes.financing).optional(),
			space: z.enum(variantAxes.space).optional(),
			tone: z.enum(variantAxes.tone).optional(),
		})
		.optional(),
	resolved_choices: z
		.array(
			z.strictObject({
				field: z.enum(["subject", "body"]).optional(),
				index: z.number().int().nonnegative().optional(),
				chosen: z.string().min(1).max(500),
			}),
		)
		.max(20)
		.optional(),
	custom_blocks: z
		.strictObject({
			after_opening: docText.optional(),
			before_signoff: docText.optional(),
			ps: docText.optional(),
		})
		.optional(),
});

const partyEmail = sql<
	string | null
>`(select coalesce(min(e.address) filter (where e.is_primary),
	case when count(*) = 1 then min(e.address) end)
	from party_email e where e.party_id = p.id)`;

function readDeal(db: Transaction<DB>, dealId: string) {
	return db
		.selectFrom("deal as d")
		.leftJoin("party as owner", "owner.id", "d.owner_user_id")
		.innerJoin("deal_state as state", "state.deal_id", "d.id")
		.select([
			"d.name",
			"d.kind",
			"owner.name as partner_name",
			"state.phase",
			sql<string | null>`(select case when count(*) = 1 then min(p.address) end
				from deal_property dp join property p on p.id = dp.property_id where dp.deal_id = d.id)`.as(
				"property_address",
			),
		])
		.where("d.id", "=", dealId)
		.executeTakeFirst();
}

async function readDealFacts(
	db: Transaction<DB>,
	dealId: string,
	deal: NonNullable<Awaited<ReturnType<typeof readDeal>>>,
): Promise<DealFacts> {
	const parties = await db
		.selectFrom("deal_party as dp")
		.innerJoin("party as p", "p.id", "dp.party_id")
		.select(["dp.role", "p.kind", "p.name", partyEmail.as("email")])
		.where("dp.deal_id", "=", dealId)
		.orderBy("dp.role")
		.orderBy("p.id")
		.execute();
	const confirmed_dates = await db
		.selectFrom("critical_date")
		.select(["kind", sql<string>`due_on::text`.as("due_on")])
		.where("deal_id", "=", dealId)
		.where("status", "in", ["open", "done", "passed"])
		.orderBy("due_on")
		.execute();
	return {
		name: deal.name,
		property_address: deal.property_address,
		partner_name: deal.partner_name,
		parties: parties.map((party) => ({
			...party,
			kind: party.kind === "person" ? "person" : "company",
		})),
		confirmed_dates,
	};
}

async function readTemplateVendor(db: Transaction<DB>, id: string) {
	const vendor = await db
		.selectFrom("party as p")
		.select([
			"p.name",
			"p.kind",
			partyEmail.as("email"),
			sql<string | null>`(select case when count(*) = 1 then min(r.slug) end
				from party_role pr join role r on r.slug = pr.role
				where pr.party_id = p.id and r.category_of = 'vendor')`.as("category"),
		])
		.where("p.id", "=", id)
		.where(({ exists, selectFrom }) =>
			exists(
				selectFrom("party_role")
					.whereRef("party_id", "=", "p.id")
					.where("role", "in", ["vendor", "corporate_vendor"]),
			),
		)
		.executeTakeFirst();
	if (!vendor) return null;
	const outreach =
		vendor.email === null ? await readVendorOutreach(db, id) : undefined;
	const recipient =
		outreach && vendorOutreachReadiness(outreach).eligible_contacts[0];
	return {
		...vendor,
		contact_id: recipient?.contact_id ?? null,
		contact_name: recipient?.name ?? null,
		email: vendor.email ?? recipient?.email ?? null,
	};
}

// A lender on the deal means it is financed; the record never says cash, so the partner answers that.
function recordVariant(facts: DealFacts): VariantFacts {
	return facts.parties.some(({ role }) => role === "lender")
		? { financing: "financed" }
		: {};
}

function templateTriggers(db: Transaction<DB>, kind: string | null) {
	return db
		.selectFrom("email_template_trigger as t")
		.innerJoin("email_template as e", "e.key", "t.template_key")
		.select([
			"e.key",
			"e.name",
			"t.recipients",
			"t.copies",
			"t.event",
			"t.deal_kind",
		])
		.where((eb) =>
			eb.or([
				eb("t.deal_kind", "is", null),
				...(kind === null ? [] : [eb("t.deal_kind", "=", kind)]),
			]),
		)
		.orderBy("e.key");
}

function preferExactKind<T extends { deal_kind: string | null }>(
	triggers: T[],
) {
	const exact = triggers.filter((trigger) => trigger.deal_kind !== null);
	return exact.length ? exact : triggers;
}

async function selectTriggers(
	db: Transaction<DB>,
	{
		template_key,
		event,
	}: Pick<z.infer<typeof templateDraftInput>, "template_key" | "event">,
	phase: string | null,
	kind: string | null,
) {
	if (template_key)
		return db
			.selectFrom("email_template_trigger as t")
			.innerJoin("email_template as e", "e.key", "t.template_key")
			.select(["e.key", "e.name", "t.recipients", "t.copies"])
			.where("e.key", "=", template_key)
			.execute();
	const triggers = templateTriggers(db, kind);
	if (event)
		return triggers
			.where("t.event", "=", event)
			.where((eb) =>
				eb.or([
					eb("t.phase", "is", null),
					...(phase === null ? [] : [eb("t.phase", "=", phase)]),
				]),
			)
			.execute();
	if (phase === null) return [];
	const candidates = await triggers.where("t.phase", "=", phase).execute();
	const stage = candidates.filter(({ event }) => event === null);
	return stage.length ? preferExactKind(stage) : candidates;
}

type TemplateDraftRequest = z.infer<typeof templateDraftInput> & {
	deal?: string;
	vendor?: string;
};

export async function draftFromTemplate(
	db: Transaction<DB>,
	request: TemplateDraftRequest,
	recordDecision?: (
		key: string,
		decision: Extract<DocPendingDecision, { kind: "template" }> | null,
	) => void,
) {
	const dealId = request.deal_id ?? request.deal;
	const vendorId = request.vendor_party_id ?? request.vendor;
	const deal = dealId === undefined ? undefined : await readDeal(db, dealId);
	if (dealId !== undefined && !deal) return null;
	const vendor =
		vendorId === undefined ? undefined : await readTemplateVendor(db, vendorId);
	if (vendorId !== undefined && !vendor) return null;
	const triggers = await selectTriggers(
		db,
		request,
		deal?.phase ?? null,
		deal?.kind ?? null,
	);
	const [template, other] = triggers;
	if (!template)
		return { status: "no_template" as const, phase: deal?.phase ?? null };
	if (other)
		return {
			status: "choose_template" as const,
			templates: triggers.map(({ key, name }) => ({ key, name })),
		};
	const variants = await db
		.selectFrom("email_template_variant")
		.select(["id", "property_type", "financing", "space", "tone"])
		.where("template_key", "=", template.key)
		.execute();
	const facts =
		deal && dealId !== undefined
			? await readDealFacts(db, dealId, deal)
			: {
					name: null,
					property_address: null,
					partner_name: null,
					parties: [],
					confirmed_dates: [],
				};
	const selectedFacts = {
		...request.answers,
		...recordVariant(facts),
	};
	const pick = pickVariant(variants.map(variantFromRow), selectedFacts);
	const about = { key: template.key, name: template.name };
	const decision = (
		choices: Record<string, string | null | undefined>,
		slot_keys: string[],
	) => ({
		kind: "template" as const,
		key: template.key,
		resolved_choices: Object.entries(choices).flatMap(([key, value]) =>
			value ? [{ key, value }] : [],
		),
		slot_keys,
	});
	if (pick.kind === "ask") {
		recordDecision?.(template.key, decision(selectedFacts, []));
		return {
			status: "choose_variant" as const,
			template: about,
			questions: pick.questions,
		};
	}
	if (pick.kind === "none")
		return { status: "not_loaded" as const, template: about };
	if (pick.kind === "ambiguous")
		return { status: "ambiguous_variant" as const, template: about };
	const rows = await db
		.selectFrom("email_template_part")
		.select(["field", "kind", "text", "label", "fills_from", "options"])
		.where("variant_id", "=", pick.variant.id)
		.orderBy("field", "desc")
		.orderBy("position")
		.execute();
	const { id: _id, ...variant } = pick.variant;
	const agreement =
		dealId === undefined ? undefined : await readAgreement(db, dealId);
	const vendorParties: DealFacts["parties"] = [];
	if (vendor) {
		const party: DealFacts["parties"][number] = {
			role: "vendor",
			kind: vendor.kind === "person" ? "person" : "company",
			name: vendor.name,
			email: vendor.email,
			contact_name: vendor.contact_name,
		};
		facts.parties = [
			...facts.parties.filter(({ role }) => role !== "vendor"),
			party,
		];
		vendorParties.push(party);
		if (
			vendor.category &&
			!facts.parties.some(({ role }) => role === vendor.category)
		) {
			const categorized = { ...party, role: vendor.category };
			facts.parties.push(categorized);
			vendorParties.push(categorized);
		}
	}
	try {
		const slots: string[] = [];
		const filledPartyContacts = new Set<DealFacts["parties"][number]>();
		const filled = fillTemplate(rows.map(partFromRow), facts, {
			...request,
			recordUnfilledSlot: (key) => slots.push(key),
			recordPartyContactFill: (party) => filledPartyContacts.add(party),
		});
		recordDecision?.(
			template.key,
			filled.unfilled.length ? decision(variant, slots) : null,
		);
		return {
			status: "drafted" as const,
			template: about,
			variant,
			recipients: template.recipients,
			copies: template.copies,
			...(agreement && agreement.status !== "none" && { agreement }),
			...(vendor?.contact_id &&
				vendorParties.some((party) => filledPartyContacts.has(party)) && {
					vendor_contact_id: vendor.contact_id,
				}),
			...filled,
		};
	} catch (error) {
		if (!(error instanceof TemplateDraftError)) throw error;
		return { status: 422 as const, error: error.code };
	}
}

export type TemplateTarget = {
	kind: "deal" | "vendor" | "email" | "lead" | "line";
	id: string;
} | null;

type EmailText = { subject: string; body: string };

export function normalizeTemplateEmail({
	subject,
	body,
}: EmailText): EmailText {
	return {
		subject: subject.replace(/\r\n?/g, "\n").trim(),
		body: body.replace(/\r\n?/g, "\n").trim(),
	};
}

export type TemplateDraftRecord = {
	template_key: string;
	template_name: string;
	target: TemplateTarget;
} & (
	| { status: "drafted"; content: EmailText; agreement_id?: string | null }
	| { status: "choose_variant"; unresolved_axes: (keyof VariantFacts)[] }
	| { status: "not_loaded" | "ambiguous_variant" }
);

type MandatoryTemplateRequest = {
	kind: "new_email" | "reply_draft" | "requirement_email";
	target: TemplateTarget;
	content: EmailText;
	deal_id?: string | undefined;
	new_deal?: { phase: string; kind: string | null } | undefined;
	event?: string | undefined;
	concepts?: readonly string[] | undefined;
	template_drafts?: Readonly<Record<string, TemplateDraftRecord>> | undefined;
};

// A draft prepared under one agreement says nothing true once a replacement is on file.
async function replacedAgreementDraft(
	db: Transaction<DB>,
	deal_id: string | undefined,
	template_drafts: MandatoryTemplateRequest["template_drafts"],
) {
	if (deal_id === undefined) return null;
	let current: string | null | undefined;
	for (const [key, recorded] of Object.entries(template_drafts ?? {})) {
		if (
			recorded.status !== "drafted" ||
			recorded.agreement_id == null ||
			recorded.target?.kind !== "deal" ||
			recorded.target.id !== deal_id
		)
			continue;
		current ??= agreementId(await readAgreement(db, deal_id));
		if (recorded.agreement_id !== current)
			return {
				status: 422 as const,
				template_key: key,
				template_name: recorded.template_name,
				error: "template_scope_replaced" as const,
			};
	}
	return null;
}

export async function checkMandatoryEmailTemplate(
	db: Transaction<DB>,
	{
		kind,
		target,
		content,
		deal_id,
		new_deal,
		event,
		concepts = [],
		template_drafts,
	}: MandatoryTemplateRequest,
) {
	const mandatory = await db
		.selectFrom("email_template as e")
		.select(["e.key", "e.name"])
		.where(({ exists, selectFrom }) =>
			exists(
				selectFrom("email_template_variant as v").whereRef(
					"v.template_key",
					"=",
					"e.key",
				),
			),
		)
		.where(({ exists, selectFrom }) =>
			exists(
				selectFrom("knowledge_concept_link as l")
					.whereRef("l.email_template_key", "=", "e.key")
					.where("l.enforcement", "=", "mandatory_template")
					.where(sql<boolean>`(l.concept = any(${[...concepts]}::text[])
				or l.concept in (select concept from deal_active_concepts(${deal_id ?? null})))`),
			),
		)
		.orderBy("e.key")
		.execute();

	const deal =
		new_deal ??
		(deal_id === undefined ? undefined : await readDeal(db, deal_id));
	const triggers = templateTriggers(db, deal?.kind ?? null).where(
		({ exists, selectFrom }) =>
			exists(
				selectFrom("email_template_variant as v").whereRef(
					"v.template_key",
					"=",
					"e.key",
				),
			),
	);
	const phase = deal?.phase;
	if (phase && kind !== "reply_draft") {
		const stage = await triggers
			.where("t.event", "is", null)
			.where("t.phase", "=", phase)
			.execute();
		mandatory.push(...preferExactKind(stage));
	}
	if (event) {
		const vendor = await triggers
			.where("t.event", "=", event)
			.where("e.key", "=", "vendor_meeting_request")
			.where("t.phase", "is", null)
			.executeTakeFirst();
		if (vendor) mandatory.push(vendor);
	}
	const replaced = await replacedAgreementDraft(db, deal_id, template_drafts);
	if (replaced) return replaced;
	for (const { key, name } of mandatory) {
		const recorded = template_drafts?.[key];
		const template = {
			status: 422 as const,
			template_key: key,
			template_name: name,
		};
		if (
			!recorded ||
			recorded.target === undefined ||
			recorded.target?.kind !== target?.kind ||
			recorded.target?.id !== target?.id
		)
			return { ...template, error: "template_required" as const };
		if (recorded.status === "choose_variant")
			return {
				...template,
				error: "template_variant_undecided" as const,
				unresolved_axes: recorded.unresolved_axes,
			};
		const { subject, body } = normalizeTemplateEmail(content);
		if (
			recorded.status !== "drafted" ||
			recorded.content.subject !== subject ||
			recorded.content.body !== body
		)
			return { ...template, error: "template_required" as const };
	}
	return null;
}

export async function draftRfpLoiEmail(
	db: Transaction<DB>,
	facts: DealFacts,
	space: NonNullable<VariantFacts["space"]>,
) {
	const variants = await db
		.selectFrom("email_template_variant")
		.select(["id", "space", "property_type", "financing", "tone"])
		.where("template_key", "=", "rfp_loi")
		.execute();
	const pick = pickVariant(
		variants
			.map(variantFromRow)
			.filter(
				({ property_type, financing, tone }) =>
					property_type === null && financing === null && tone === null,
			),
		{ space },
	);
	if (pick.kind !== "picked") return null;
	const rows = await db
		.selectFrom("email_template_part")
		.select(["field", "kind", "text", "label", "fills_from", "options"])
		.where("variant_id", "=", pick.variant.id)
		.orderBy("field", "desc")
		.orderBy("position")
		.execute();
	const draft = fillTemplate(rows.map(partFromRow), facts);
	return { ...draft, variant_id: pick.variant.id };
}
