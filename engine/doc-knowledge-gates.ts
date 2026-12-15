import { sql, type Transaction } from "kysely";
import {
	readRepresentation,
	readRepresentations,
} from "./deals/representation.ts";
import {
	type ActiveConcept,
	knowledgeKey,
	matchingDealScope,
	phaseOfDeal,
} from "./doc-knowledge.ts";
import {
	checkMandatoryEmailTemplate,
	type TemplateTarget,
} from "./email-templates/draft.ts";
import { dealKnowledgeTraits } from "./knowledge/market.ts";
import type { DB } from "./next-database.d.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

type MandatoryAction =
	| "email_draft"
	| "save_plan"
	| "deal_save"
	| "document_draft";
type Rule = {
	item_id: string;
	version: number;
	title: string;
	gate_on: string[];
	concept: string | null;
};
type RuleRef = Omit<Rule, "gate_on">;
type MandatoryTemplate = {
	kind: "email" | "document";
	key: string;
	name: string;
	role: string | null;
	phase: string | null;
	concept: string;
};

const dealContext = (ids: string[]) => sql`
	traits as (
		select traits.*, (${phaseOfDeal}) as phase
		from unnest(${ids}::uuid[]) selected(id)
		cross join lateral (${dealKnowledgeTraits(sql.ref("selected.id"))}) traits
	), active as (
		select distinct posture.* from unnest(${ids}::uuid[]) selected(id)
		cross join lateral deal_active_concepts(selected.id) posture
	)`;

async function applicableRules(
	db: Transaction<DB>,
	deals: string[],
	gate:
		| {
				actions: MandatoryAction[] | null;
				concepts?: readonly string[];
				packageScope?: true;
		  }
		| { questionConcepts: string[] },
) {
	const advisory = "questionConcepts" in gate;
	const concepts = advisory ? gate.questionConcepts : (gate.concepts ?? []);
	const actions = advisory ? null : gate.actions;
	const packageScope = !advisory && gate.packageScope === true;
	const { rows } = await sql<Rule>`
		with ${dealContext(deals)}, matched as (
			select concept from active where not ${packageScope} union select unnest(${[...concepts]}::text[])
		)
		select r.item_id, r.version, r.title, r.gate_on,
			coalesce(scope.concept, linked.concept) as concept
		from knowledge_item i
		cross join lateral live_knowledge_revision(i.id) r
		cross join lateral (
			select count(*) as matches, min(s.concept) as concept
			from knowledge_scope s
			where (s.item_id, s.version) = (r.item_id, r.version)
				and (s.concept is null or s.concept in (select concept from matched))
				and (exists (select from traits where ${matchingDealScope} and (s.phase is null or s.phase = traits.phase))
					or (${advisory} and cardinality(${deals}::uuid[]) = 0 and s.concept is not null
						and num_nonnulls(s.deal_id, s.client_party_id, s.deal_kind, s.practice_type,
							s.practice_stage, s.market_id, s.market_city, s.phase, s.workflow_id, s.todo_key) = 0))
		) scope
		cross join lateral (
			select min(l.concept) as concept from knowledge_concept_link l
			where l.knowledge_item_id = i.id and l.concept in (select concept from matched)
				and (l.enforcement = 'mandatory_read' or (${advisory} and l.enforcement = 'advisory'))
		) linked
		where i.kind = 'company_rule'
			and (scope.matches > 0 or not exists (
				select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
			))
			and ${
				advisory
					? sql`'advisory' = any(r.gate_on) and coalesce(scope.concept, linked.concept) is not null`
					: sql`(r.gate_on && coalesce(${actions}::text[], array['email_draft', 'save_plan', 'deal_save', 'document_draft'])
					or (linked.concept is not null and cardinality(r.gate_on) = 0))`
			}
		order by r.item_id, r.version
	`.execute(db);
	return rows;
}

export async function readBrokerageContext(db: Transaction<DB>, deal: string) {
	const { rows } = await sql<{
		active_concepts: ActiveConcept[];
		mandatory_templates: MandatoryTemplate[];
	}>`
		with ${dealContext([deal])}, templates as (
			select distinct 'email' as kind, e.key, e.name, null::text as role, t.phase, l.concept
			from knowledge_concept_link l join email_template e on e.key = l.email_template_key
			left join email_template_trigger t on t.template_key = e.key
			where l.enforcement = 'mandatory_template' and l.concept in (select concept from active)
				and exists (select from traits where (t.phase is null or t.phase = traits.phase)
					and (t.deal_kind is null or t.deal_kind = traits.deal_kind))
			union
			select 'document', d.key, d.name, d.role, d.phase, l.concept
			from knowledge_concept_link l join company_document_template d on d.key = l.document_template_key
			where l.enforcement = 'mandatory_template' and l.concept in (select concept from active)
				and d.retired_on is null
				and exists (select from traits where (d.phase is null or d.phase = traits.phase)
					and (d.deal_kind is null or d.deal_kind = traits.deal_kind)
					and (d.todo_key is null or exists (select from workflow_steps_for_deal(traits.deal_id) step where step.todo_key = d.todo_key)))
		)
		select
			(select coalesce(jsonb_agg(active order by concept, matched_by), '[]') from active) as active_concepts,
			(select coalesce(jsonb_agg(templates order by kind, key, concept), '[]') from templates) as mandatory_templates
	`.execute(db);
	return {
		...rows[0],
		mandatory_rules: await applicableRules(db, [deal], { actions: null }),
		representation: await readRepresentation(db, deal),
	};
}

const counterpartyRoles = [
	"listing_agent",
	"landlord",
	"property_owner",
	"landlord_rep",
];

// Refuses a draft to a deal's counterparty until a signed agreement or a partner's waiver settles who we represent.
export async function checkRepresentationBeforeOutreach(
	db: Transaction<DB>,
	proposal: unknown,
	context: unknown,
) {
	if (!isArguments(proposal) || !Array.isArray(proposal.recipients))
		return null;
	const recipients = proposal.recipients.filter(
		(address): address is string => typeof address === "string",
	);
	const deals = [...(await actionTargets(db, proposal, context))].flatMap(
		([deal, actions]) =>
			deal && actions.includes("email_draft") ? [deal] : [],
	);
	if (!deals.length) return null;
	const { rows } = await sql<{ deal_id: string }>`
		select distinct dp.deal_id from deal_party dp
		where dp.deal_id = any(${deals}::uuid[]) and dp.role = any(${counterpartyRoles}::text[])
			and exists (
				select from party_email e
				where e.address = any(${recipients}::text[])
					and (e.party_id = dp.party_id
						or e.party_id in (select person_id from party_company where company_id = dp.party_id))
			)
		limit 100
	`.execute(db);
	const reads = await readRepresentations(
		db,
		rows.map(({ deal_id }) => deal_id),
	);
	for (const { agreement, outreach } of reads.values())
		if (outreach === "unconfirmed")
			return {
				error: "representation_unconfirmed",
				agreement: agreement.status,
			};
	return null;
}

function unreadRules(rules: Rule[], sources: object) {
	return rules.flatMap(({ gate_on: _actions, ...rule }) =>
		Object.hasOwn(sources, knowledgeKey(rule.item_id, rule.version))
			? []
			: [rule],
	);
}

function contextDeal(value: unknown) {
	return isArguments(value) && value.kind === "deal" && isUuid(value.id)
		? value.id.toLowerCase()
		: null;
}

const targetRef = (target: unknown) =>
	isArguments(target) ? target.ref : undefined;

export async function emailDeals(db: Transaction<DB>, activity: string | null) {
	const { rows } = await sql<{ deal_id: string }>`
		select distinct about.deal_id
		from activity_about about join deal d on d.id = about.deal_id
		where about.activity_id = ${activity}::uuid
		order by about.deal_id
	`.execute(db);
	return rows.map(({ deal_id }) => deal_id);
}

async function actionTargets(
	db: Transaction<DB>,
	proposal: unknown,
	context: unknown,
) {
	const targets = new Map<string | null, MandatoryAction[]>();
	if (!isArguments(proposal)) return targets;
	const target = targetRef(proposal.target);
	const deal = contextDeal(target);
	switch (proposal.kind) {
		case "note":
		case "next_step":
			if (deal) targets.set(deal, ["deal_save"]);
			break;
		case "new_email":
		case "new_email_revision":
			targets.set(deal ?? contextDeal(context), ["email_draft"]);
			break;
		case "reply_draft":
		case "reply_revision": {
			const id = isArguments(target) && isUuid(target.id) ? target.id : null;
			const activity =
				id && proposal.kind === "reply_revision"
					? ((
							await db
								.selectFrom("reply_draft")
								.select("email_activity_id")
								.where("id", "=", id)
								.executeTakeFirst()
						)?.email_activity_id ?? null)
					: id;
			for (const dealId of await emailDeals(db, activity))
				targets.set(dealId, ["email_draft"]);
			if (!targets.size) targets.set(contextDeal(context), ["email_draft"]);
			break;
		}
		case "debrief": {
			const brokers = isArguments(proposal.lines) && proposal.lines.brokers;
			if (deal)
				targets.set(
					deal,
					Array.isArray(brokers) && brokers.length
						? ["deal_save", "email_draft"]
						: ["deal_save"],
				);
			break;
		}
		case "save_plan":
			if (Array.isArray(proposal.lines)) {
				for (const line of proposal.lines) {
					if (!isArguments(line)) continue;
					const deal = contextDeal(targetRef(line.target));
					if (line.kind === "requirement_email")
						targets.set(deal, ["save_plan", "email_draft"]);
					else if (!targets.has(deal)) targets.set(deal, ["save_plan"]);
				}
			}
			break;
		case "draft_from_file_template":
		case "document_template":
			targets.set(
				isUuid(proposal.deal_id)
					? proposal.deal_id
					: (deal ?? contextDeal(context)),
				["document_draft"],
			);
			break;
	}
	return targets;
}

export async function checkMandatoryActionRules(
	db: Transaction<DB>,
	proposal: unknown,
	context: unknown,
	sources: object,
	concepts?: readonly string[],
) {
	if (
		concepts === undefined &&
		isArguments(proposal) &&
		proposal.kind === "document_template" &&
		typeof proposal.template_key === "string"
	) {
		const links = await db
			.selectFrom("knowledge_concept_link")
			.select("concept")
			.where("document_template_key", "=", proposal.template_key)
			.execute();
		concepts = links.map(({ concept }) => concept);
	}
	const missing = new Map<string, RuleRef>();
	for (const [deal, actions] of await actionTargets(db, proposal, context)) {
		const rules = await applicableRules(db, deal ? [deal] : [], {
			actions,
			...(concepts && { concepts }),
		});
		for (const rule of unreadRules(rules, sources))
			missing.set(knowledgeKey(rule.item_id, rule.version), rule);
	}
	return [...missing.values()];
}

function plannedEmail(proposal: Record<string, unknown>) {
	if (!Array.isArray(proposal.lines)) return;
	const earlier = new Map<string, { phase: string; kind: string | null }>();
	for (const line of proposal.lines) {
		if (!isArguments(line) || !isArguments(line.fields)) continue;
		if (
			line.kind === "new_deal" &&
			typeof line.line_id === "string" &&
			typeof line.fields.phase === "string"
		)
			earlier.set(line.line_id, {
				phase: line.fields.phase,
				kind: typeof line.fields.kind === "string" ? line.fields.kind : null,
			});
		if (line.kind === "requirement_email" && isArguments(line.target)) {
			const line_id =
				typeof line.target.line_id === "string"
					? line.target.line_id
					: undefined;
			return {
				target: targetRef(line.target),
				content: line.fields,
				line_id,
				new_deal:
					typeof line_id === "string" ? earlier.get(line_id) : undefined,
			};
		}
	}
}

export async function checkMandatoryProposalTemplate(
	db: Transaction<DB>,
	proposal: unknown,
	context: unknown,
	template_drafts: Parameters<
		typeof checkMandatoryEmailTemplate
	>[1]["template_drafts"],
	question: string,
) {
	if (!isArguments(proposal)) return null;
	const { kind } = proposal;
	if (kind !== "new_email" && kind !== "reply_draft" && kind !== "save_plan")
		return null;
	const email =
		kind === "save_plan"
			? plannedEmail(proposal)
			: {
					target: targetRef(proposal.target),
					content: proposal,
					line_id: undefined,
					new_deal: undefined,
				};
	if (!email) return null;
	const { subject, body } = email.content;
	if (typeof subject !== "string" || typeof body !== "string") return null;
	const ref = email.target;
	const target: TemplateTarget =
		email.line_id !== undefined
			? { kind: "line", id: email.line_id }
			: isArguments(ref) &&
					isUuid(ref.id) &&
					(ref.kind === "deal" ||
						ref.kind === "vendor" ||
						ref.kind === "email" ||
						ref.kind === "lead")
				? { kind: ref.kind, id: ref.id.toLowerCase() }
				: null;
	const deals =
		kind === "reply_draft" ? await emailDeals(db, target?.id ?? null) : [];
	if (!deals.length) {
		const deal =
			contextDeal(ref) ?? (kind === "save_plan" ? null : contextDeal(context));
		if (deal) deals.push(deal);
	}
	const concepts = await matchingQuestionConcepts(db, question);
	const meetingEvent = "partner_asks_to_meet_vendor";
	const event =
		target?.kind === "vendor" && concepts.includes("vendor_meeting_request")
			? meetingEvent
			: undefined;
	for (const deal_id of deals.length ? deals : [undefined]) {
		const refusal = await checkMandatoryEmailTemplate(db, {
			kind: kind === "save_plan" ? "requirement_email" : kind,
			target,
			content: { subject, body },
			deal_id,
			new_deal: email.new_deal,
			event,
			concepts,
			template_drafts,
		});
		if (refusal) return refusal;
	}
	return null;
}

async function matchingQuestionConcepts(db: Transaction<DB>, question: string) {
	const { rows } = await sql<{ concept: string }>`
		with question as (
			select lower(${question}) as text,
				' ' || btrim(regexp_replace(lower(${question}), '[^[:alnum:]]+', ' ', 'g')) || ' ' as phrase
		)
		select distinct concept from knowledge_concept_synonym cross join question
		where alias = question.text
			or (
				btrim(regexp_replace(alias, '[^[:alnum:]]+', ' ', 'g')) <> ''
				and strpos(question.phrase, ' ' || btrim(regexp_replace(alias, '[^[:alnum:]]+', ' ', 'g')) || ' ') > 0
			)
			or (length(alias) >= 5 and public.word_similarity(alias, question.text) >= 0.65)
	`.execute(db);
	return rows.map(({ concept }) => concept);
}

export async function readQuestionAdvisories(
	db: Transaction<DB>,
	question: string,
	deals: string[],
) {
	const questionConcepts = await matchingQuestionConcepts(db, question);
	if (!questionConcepts.length) return [];
	return applicableRules(db, deals, { questionConcepts });
}

export async function unreadAdvisoryRules(
	db: Transaction<DB>,
	question: string,
	deals: string[],
	sources: object,
) {
	return unreadRules(
		await readQuestionAdvisories(db, question, deals),
		sources,
	);
}

export async function readPackageKnowledge(
	db: Transaction<DB>,
	deal: string,
	concepts: string[],
) {
	const rules = await applicableRules(db, [deal], {
		actions: ["document_draft", "email_draft"],
		concepts,
		packageScope: true,
	});
	const { rows: unresolved } = await sql<{ label: string }>`
		select distinct k.label
		from knowledge_concept_link l
		join knowledge_concept k on k.slug = l.concept
		join knowledge_item i on i.id = l.knowledge_item_id
		where l.enforcement = 'mandatory_read' and l.concept = any(${concepts}::text[])
			and not exists (select from live_knowledge_revision(i.id))
		order by k.label
	`.execute(db);
	return {
		rules: rules.map(({ gate_on: _actions, ...rule }) => rule),
		unresolved: unresolved.map(({ label }) => label),
	};
}
