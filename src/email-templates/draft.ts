import { sql, type Transaction } from "kysely";
import { boardPhase } from "../deals/shared.ts";
import type { DB } from "../next-database.d.ts";
import {
	type DealFacts,
	fillTemplate,
	partFromRow,
	pickVariant,
	type VariantFacts,
	variantFromRow,
} from "./template.ts";

async function readDealFacts(db: Transaction<DB>, dealId: string) {
	const deal = await db
		.selectFrom("deal as d")
		.leftJoin("party as owner", "owner.id", "d.owner_user_id")
		.leftJoin("imported_deal_board as imported", "imported.deal_id", "d.id")
		.leftJoinLateral(
			sql<Pick<DB["deal_phase_change"], "phase" | "happened_at">>`(
				select pc.phase, pc.happened_at from deal_phase_change pc
				where pc.deal_id = d.id order by pc.happened_at desc limit 1
			)`.as<"p">(sql`p`),
			(join) => join.onTrue(),
		)
		.select([
			"d.name",
			"d.kind",
			"owner.name as partner_name",
			boardPhase.as("phase"),
			sql<string | null>`(select case when count(*) = 1 then min(p.address) end
				from deal_property dp join property p on p.id = dp.property_id where dp.deal_id = d.id)`.as(
				"property_address",
			),
		])
		.where("d.id", "=", dealId)
		.executeTakeFirst();
	if (!deal) return null;
	const parties = await db
		.selectFrom("deal_party as dp")
		.innerJoin("party as p", "p.id", "dp.party_id")
		.select([
			"dp.role",
			"p.kind",
			"p.name",
			sql<
				string | null
			>`(select coalesce(min(e.address) filter (where e.is_primary),
				case when count(*) = 1 then min(e.address) end)
				from party_email e where e.party_id = p.id)`.as("email"),
		])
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
	const facts: DealFacts = {
		name: deal.name,
		property_address: deal.property_address,
		partner_name: deal.partner_name,
		parties: parties.map((party) => ({
			...party,
			kind: party.kind === "person" ? "person" : "company",
		})),
		confirmed_dates,
	};
	return { facts, phase: deal.phase, kind: deal.kind };
}

// A lender on the deal means it is financed; the record never says cash, so the partner answers that.
function recordVariant(facts: DealFacts): VariantFacts {
	return facts.parties.some(({ role }) => role === "lender")
		? { financing: "financed" }
		: {};
}

export async function draftFromTemplate(
	db: Transaction<DB>,
	request: { deal: string; template_key?: string; answers?: VariantFacts },
) {
	const deal = await readDealFacts(db, request.deal);
	if (!deal) return null;
	const triggers = await db
		.selectFrom("email_template_trigger as t")
		.innerJoin("email_template as e", "e.key", "t.template_key")
		.select(["e.key", "e.name", "t.recipients", "t.copies"])
		.$if(request.template_key !== undefined, (q) =>
			q.where("e.key", "=", request.template_key ?? ""),
		)
		.$if(request.template_key === undefined, (q) =>
			q
				.where("t.phase", "=", deal.phase ?? "")
				.where((eb) =>
					eb.or([
						eb("t.deal_kind", "is", null),
						eb("t.deal_kind", "=", deal.kind),
					]),
				),
		)
		.orderBy("e.key")
		.execute();
	const [template, other] = triggers;
	if (!template) return { status: "no_template" as const, phase: deal.phase };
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
	const pick = pickVariant(variants.map(variantFromRow), {
		...request.answers,
		...recordVariant(deal.facts),
	});
	const about = { key: template.key, name: template.name };
	if (pick.kind === "ask")
		return {
			status: "choose_variant" as const,
			template: about,
			questions: pick.questions,
		};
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
	return {
		status: "drafted" as const,
		template: about,
		variant,
		recipients: template.recipients,
		copies: template.copies,
		...fillTemplate(rows.map(partFromRow), deal.facts),
	};
}
