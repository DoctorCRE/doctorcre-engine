import { sql, type Transaction } from "kysely";
import {
	knowledgeKey,
	readDocStandingGuidance,
	readTaskGuidance,
} from "./doc-knowledge.ts";
import {
	checkMandatoryActionRules,
	emailDeals,
} from "./doc-knowledge-gates.ts";
import { playbookChoice } from "./doc-playbook-choice.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

type Tx = Transaction<DB>;
type Revision = { item_id: string; version: number };

async function forMessage(tx: Tx, id: string, draft: boolean, topic: string) {
	const activity = draft
		? (
				await tx
					.selectFrom("reply_draft")
					.select("email_activity_id")
					.where("id", "=", id)
					.executeTakeFirst()
			)?.email_activity_id
		: id;
	if (
		!activity ||
		!(await tx
			.selectFrom("email_mailbox")
			.select("activity_id")
			.where("user_id", "=", ACTING_USER)
			.where("activity_id", "=", activity)
			.executeTakeFirst())
	)
		return;
	const deals = await emailDeals(tx, activity);
	if (deals.length <= 1) return readTaskGuidance(tx, topic, deals[0]);

	const tasks: Awaited<ReturnType<typeof readTaskGuidance>>[] = [];
	for (const deal of deals) tasks.push(await readTaskGuidance(tx, topic, deal));
	const status = ["review", "ambiguous", "stale", "narrow", "missing"].find(
		(state) => tasks.some((task) => task.status === state),
	);
	return {
		topic,
		status: status ?? "current",
		deals: tasks.map(({ deal_id, status }) => ({ deal_id, status })),
		choices: tasks.flatMap(({ deal_id, choices }) =>
			choices.map((choice) => ({ ...choice, deal_id })),
		),
		guidance: tasks.flatMap(({ deal_id, guidance }) =>
			guidance.map((item) => ({ ...item, deal_id })),
		),
	};
}

function dealTopic(skill: unknown, workflow: unknown) {
	if (workflow === "deal_follow_up") return "deal_follow_up";
	switch (skill) {
		case "compare_lois":
			return "negotiation";
		case "requirement_email":
			return "client_intake";
		case "client_website":
			return "client_education";
		case "catch_me_up":
			return "deal_workflow";
		case "clause_comments":
			return "legal_and_due_diligence";
	}
}

export async function taskGuidance(tx: Tx, context: unknown) {
	if (!isArguments(context) || !isUuid(context.id)) return;
	const { kind, id, skill, workflow } = context;
	if (isArguments(context.email_workbench)) {
		if (kind === "deal") return readTaskGuidance(tx, "deal_follow_up", id);
		if (kind === "lead") return readTaskGuidance(tx, "prospecting");
		if (kind === "vendor") return readTaskGuidance(tx, "vendor_relationships");
	}
	if (kind === "lead" && skill === "lead_outreach")
		return readTaskGuidance(tx, "prospecting");
	if (kind === "vendor" && skill === "vendor_outreach")
		return readTaskGuidance(tx, "vendor_relationships");
	if (kind === "deal") {
		const topic = dealTopic(skill, workflow);
		if (topic) return readTaskGuidance(tx, topic, id);
	}
	if (kind === "reply_draft") return forMessage(tx, id, true, "email_reply");
	if (
		kind === "email" &&
		(workflow === "email_reply" || workflow === "email_filing")
	)
		return forMessage(tx, id, false, workflow);
}

export async function claimGuidance(tx: Tx, context: unknown) {
	const standing_guidance = await readDocStandingGuidance(tx);
	const task_guidance = await taskGuidance(tx, context);
	const packet = {
		...(standing_guidance.length > 0 && { standing_guidance }),
		...(task_guidance && { task_guidance }),
	};
	const revisions = [
		...standing_guidance,
		...(task_guidance?.guidance ?? []),
		...(task_guidance?.choices ?? []),
	];
	const observed_knowledge = [
		...revisions.map(({ item_id, version }) => ({
			kind: "knowledge" as const,
			id: item_id,
			version,
		})),
		...(task_guidance?.guidance ?? []).flatMap(({ source_ids }) =>
			source_ids.map((id) => ({ kind: "knowledge_source" as const, id })),
		),
	];
	return { packet, observed_knowledge, digest: sortedHash(packet) };
}

// A tool read may include other playbooks and rules beyond the initial packet.
// Recheck their approval as well as newly applicable gates on the actual save target.
export async function currentProposalGuidance(
	tx: Tx,
	turnId: string,
	context: unknown,
	proposal: unknown,
	digest: unknown,
) {
	const current = await claimGuidance(tx, context);
	if (typeof digest === "string" && current.digest !== digest) return false;
	const task = current.packet.task_guidance;
	if (task?.status === "review") return false;
	if (task?.status === "ambiguous") {
		// Only the partner's request can name the playbook, and the turn must have
		// read exactly that revision.
		const chosen = isArguments(context)
			? playbookChoice.safeParse(context.playbook_choice).data
			: undefined;
		const same = (a: Revision, b: Revision) =>
			a.item_id === b.item_id && a.version === b.version;
		if (!chosen) return false;
		const reads = await tx
			.selectFrom("doc_knowledge_revision")
			.select(["item_id", "version"])
			.where("turn_id", "=", turnId)
			.execute();
		const selected = reads.filter((read) =>
			task.choices.some((choice) => same(read, choice)),
		);
		const [only] = selected;
		if (selected.length !== 1 || !only || !same(only, chosen)) return false;
	}
	const { rows } = await sql<{
		item_id: string;
		version: number;
		current: boolean;
	}>`
		select p.item_id, p.version, exists (
			select from live_knowledge_revision(p.item_id) r where r.version=p.version
		) as current
		from (
			select item_id, version from doc_knowledge_revision where turn_id = ${turnId}
			union
			select (ref->>'id')::uuid, (ref->>'version')::int from doc_turn t
			cross join lateral jsonb_array_elements(t.share_sources) ref
			where t.id = ${turnId} and ref->>'kind'='knowledge' and ref ? 'version'
		) p left join knowledge_item i on i.id=p.item_id
		where i.id is null or i.kind in ('company_rule','playbook','procedure','doctrine','rubric','rule_of_thumb')
	`.execute(tx);
	if (rows.some((row) => !row.current)) return false;
	const sources = Object.fromEntries(
		rows.map(({ item_id, version }) => [knowledgeKey(item_id, version), true]),
	);
	return (
		(await checkMandatoryActionRules(tx, proposal, context, sources)).length ===
		0
	);
}
