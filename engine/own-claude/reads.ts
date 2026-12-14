import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { readFiledActivity } from "../activity/next-read.ts";
import { nextBoardQuery, selectNextDeals } from "../deals/next-board.ts";
import { selectDealParties } from "../deals/next-detail.ts";
import { criticalDatesOf, stepsOf } from "../deals/plan-read.ts";
import {
	knowledgeFilters,
	knowledgeItemsInput,
	knowledgeSearchInput,
	searchDocKnowledge,
} from "../doc-knowledge.ts";
import { ownClaudeActions, readDocWorkflows } from "../doc-launches.ts";
import { primaryPartyContact } from "../doc-reads.ts";
import { readUnpaidDealPayments } from "../invoices.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { readLocalOpenDeals } from "../ontology/open-deals.ts";
import { searchRecordsQuery } from "../search/records.ts";
import { UUID } from "../uuid.ts";
import {
	dealPlaybookInput,
	dealSaveGuidance,
	quickPartsInput,
	readItems,
	readPlaybook,
	readQuickParts,
	searchKnowledge,
} from "./knowledge.ts";

const text = z
	.string()
	.min(1)
	.max(200)
	.refine((value) => value.trim() !== "" && !value.includes("\0"));
const uuid = z.string().regex(UUID);
const limit = (max: number) => z.number().int().min(1).max(max);
const workspace = z.enum(["team", "national_account", "all"]);

const findInput = z.strictObject({ query: text });
const boardInput = z
	.strictObject({
		workspace: workspace.optional(),
		account_client_id: uuid.optional(),
		limit: limit(100).optional(),
	})
	.refine(
		(args) =>
			args.account_client_id === undefined ||
			args.workspace === "national_account",
	);
const detailInput = z.strictObject({
	deal_id: uuid,
	topic: knowledgeFilters.shape.topic,
});
const actionsInput = z.strictObject({
	kind: z.enum(["deal", "lead", "vendor", "email"]),
	id: uuid.toLowerCase(),
});
const activityInput = z
	.strictObject({
		query: text.optional(),
		ref: text.optional(),
		limit: limit(50).optional(),
	})
	.refine((args) => (args.query === undefined) !== (args.ref === undefined));

type Viewer = {
	db: Transaction<DB>;
	userId: string;
	origin: string;
	canPropose: boolean;
};

const notFound = { status: "not_found" };
const error = (code: string) => ({ status: "error", code });
const ok = <T extends object>(result: T) => ({ status: "ok", ...result });
const page = <T>(rows: T[], limit: number) => ({
	values: rows.slice(0, limit),
	truncated: rows.length > limit,
});

const appLink = (origin: string, path: string, key: string, id: string) =>
	`${origin}/${path}?${new URLSearchParams({ [key]: id })}`;
export const dealLink = (origin: string, id: string) =>
	appLink(origin, "deals", "deal", id);

type Named = { id: string; name: string };
function dealChoice(origin: string, { id, name }: Named) {
	return {
		kind: "deal",
		id,
		name,
		ref: `deal:${id}`,
		href: dealLink(origin, id),
	};
}

type Party = Named & {
	kind: "company" | "person";
	roles: string[];
	lead_id: string | null;
};
function partyChoice(
	origin: string,
	{ id, name, kind, roles, lead_id }: Party,
) {
	const href = roles.includes("client")
		? appLink(origin, "clients", "record", id)
		: roles.includes("vendor")
			? appLink(origin, "vendors", "record", id)
			: lead_id
				? appLink(origin, "leads", "lead", lead_id)
				: appLink(origin, "relationships", "node", `party:${id}`);
	return { kind, id, name, ref: `${kind}:${id}`, href };
}

async function search(
	db: Transaction<DB>,
	query: string,
	limit: number,
	exactRef = false,
) {
	const {
		rows: [result],
	} = await searchRecordsQuery(db, query, { limit, exactRef }).execute(db);
	if (!result) throw new Error("Record search unavailable");
	return result;
}

async function find(
	{ db, origin }: Viewer,
	{ query }: z.infer<typeof findInput>,
) {
	const { parties, deals } = await search(db, query, 21);
	const matches = [
		...deals.map((deal) => dealChoice(origin, deal)),
		...parties.flatMap(({ deals }) =>
			deals.map((deal) => dealChoice(origin, deal)),
		),
		...parties.map((party) => partyChoice(origin, party)),
	];
	const byRef = new Map(matches.map((match) => [match.ref, match]));
	const { values, truncated } = page([...byRef.values()], 20);
	return ok({ matches: values, truncated });
}

type BoardRow = Named & {
	phase: string | null;
	owner: string | null;
	operating_state: string | null;
};
const dealRow = (
	origin: string,
	{ id, name, phase, owner, operating_state }: BoardRow,
) => ({
	id,
	name,
	phase,
	owner,
	state: operating_state,
	href: dealLink(origin, id),
});
const boardFields = [
	"id",
	"name",
	"phase",
	"owner",
	"operating_state",
] as const;

async function dealBoard(
	{ db, origin }: Viewer,
	{
		workspace = "all",
		account_client_id,
		limit = 50,
	}: z.infer<typeof boardInput>,
) {
	const scope = { workspace, account: account_client_id ?? null };
	const rows: BoardRow[] = [];
	for (const list of ["open", "closed", "lost"] as const) {
		if (rows.length > limit) break;
		rows.push(
			...(await nextBoardQuery(db, scope, list)
				.clearSelect()
				.select(boardFields)
				.orderBy("id")
				.limit(limit + 1 - rows.length)
				.execute()),
		);
	}
	const { values, truncated } = page(rows, limit);
	const count = workspace === "team" ? await readLocalOpenDeals(db) : null;
	return ok({
		deals: values.map((deal) => dealRow(origin, deal)),
		...(count && {
			open_deals:
				"status" in count
					? count
					: {
							count: count.count,
							revision: count.revision,
							business_day: count.business_day,
						},
		}),
		truncated,
	});
}

export const claudeDeal = (db: Transaction<DB>, id: string) =>
	db
		.selectFrom(selectNextDeals(db).where("d.id", "=", id).as("deal"))
		.select(boardFields)
		.executeTakeFirst();

export const claudeDealSteps = (
	db: Transaction<DB>,
	dealId: string,
	userId: string,
) =>
	stepsOf(db, sql.val(dealId))
		.where("s.owner_party_id", "=", userId)
		.where("s.item_title", "is", null);

async function getDeal(
	{ db, origin, userId }: Viewer,
	{ deal_id, topic }: z.infer<typeof detailInput>,
) {
	const deal = await claudeDeal(db, deal_id);
	if (!deal) return notFound;
	const requirements = await dealSaveGuidance(db, userId, deal.id, origin);
	if (!requirements) return error("unavailable");
	const id = sql.val(deal.id);
	const parties = await selectDealParties(db, id)
		.select((eb) => [
			"dp.party_id as id",
			"dp.role",
			"p.name",
			...primaryPartyContact(eb.ref("dp.party_id")),
		])
		.orderBy("dp.party_id")
		.execute();
	const client = parties.find(({ role }) => role === "client");
	const steps = await claudeDealSteps(db, deal.id, userId)
		.where("s.status", "=", "open")
		.execute();
	const action = ({
		id,
		owner,
		description,
		due_on,
		change_id,
	}: (typeof steps)[number]) => ({
		id,
		version: Number(change_id ?? 0),
		owner,
		what: description,
		due_on,
	});
	const current = steps.find(({ kind }) => kind === "ordinary");
	const followUp = steps.find(({ kind }) => kind === "call_follow_up");

	const dates = page(await criticalDatesOf(db, id).limit(21).execute(), 20);
	const payments = page(await readUnpaidDealPayments(db, deal.id, 21), 20);
	return ok({
		deal: dealRow(origin, deal),
		...requirements,
		...(topic && {
			guidance: await searchDocKnowledge(db, {
				deal_id: deal.id,
				topic,
				include_lessons: false,
			}),
		}),
		client: client ? { id: client.id, name: client.name } : null,
		participants: parties.filter(({ role }) => role !== "client"),
		current_step: current ? action(current) : null,
		post_call_actions: followUp ? [action(followUp)] : [],
		critical_dates: dates.values.map(({ id, kind, due_on, status }) => ({
			id,
			kind,
			due_on,
			status,
		})),
		unpaid_payments: payments.values.map(
			({
				commission_id,
				base_version,
				commission_invoiced_on,
				gross_amount,
			}) => ({
				commission_id,
				base_version,
				invoiced_on: commission_invoiced_on,
				amount: gross_amount,
				href: `${origin}/invoices`,
			}),
		),
		truncated: dates.truncated || payments.truncated,
	});
}

async function recentActivity(
	{ db, origin, userId }: Viewer,
	{ query, ref, limit = 20 }: z.infer<typeof activityInput>,
) {
	const term = ref === undefined ? query?.trim() : ref.split(":")[1];
	if (!term || (ref !== undefined && !UUID.test(term))) return notFound;
	const { parties, deals } = await search(db, term, 26, ref !== undefined);
	const matches = [
		...deals.map((deal) => dealChoice(origin, deal)),
		...parties.map((party) => partyChoice(origin, party)),
	];
	let candidates = matches.filter((match) =>
		ref === undefined ? match.id === term : match.ref === ref,
	);
	if (ref === undefined && candidates.length === 0) {
		const named = matches.filter(
			({ name }) => name.toLowerCase() === term.toLowerCase(),
		);
		candidates = named.length ? named : matches;
	}
	const [subject] = candidates;
	if (!subject) return notFound;
	if (candidates.length > 1)
		return {
			status: "needs_disambiguation",
			choices: candidates.slice(0, 25),
			truncated: candidates.length > 25,
		};

	const destinations = new Map<string, string>([[subject.id, subject.href]]);
	const entries = page(
		await readFiledActivity(db, userId, subject, limit + 1),
		limit,
	);
	const partiesToOpen = [
		...new Set(
			entries.values.flatMap(({ parent_party_id }) =>
				parent_party_id && !destinations.has(parent_party_id)
					? [parent_party_id]
					: [],
			),
		),
	];
	for (const id of partiesToOpen) {
		const { parties } = await search(db, id, 1, true);
		const [party] = parties;
		if (party) destinations.set(id, partyChoice(origin, party).href);
	}
	return ok({
		subject,
		entries: entries.values.map(
			({
				kind,
				occurred_at,
				summary,
				body,
				parent_deal_id,
				parent_party_id,
			}) => ({
				kind,
				occurred_at,
				summary: Array.from(summary?.trim() ?? "")
					.slice(0, 240)
					.join(""),
				href: parent_deal_id
					? dealLink(origin, parent_deal_id)
					: (destinations.get(parent_party_id ?? "") ?? subject.href),
				...(body !== null && { body }),
			}),
		),
		truncated: entries.truncated,
	});
}

async function listActions(
	{ db, userId, origin, canPropose }: Viewer,
	record: z.infer<typeof actionsInput>,
) {
	const read = await readDocWorkflows(db, userId, {
		pattern: null,
		kind: null,
		record,
	});
	if (!read?.recordReadable) return notFound;
	return ok({
		record,
		...ownClaudeActions(read.rows, record, { origin, canPropose }),
	});
}

type Result = Record<string, unknown>;

export function toolResult(result: Result) {
	return {
		structuredContent: result,
		content: [{ type: "text" as const, text: JSON.stringify(result) }],
	};
}
type ReadTool = {
	inputSchema: { type: "object"; [key: string]: unknown };
	parse: (input: unknown) => ((viewer: Viewer) => Promise<Result>) | undefined;
	description: string;
};
function tool<S extends z.ZodType>(
	schema: S,
	description: string,
	read: (viewer: Viewer, input: z.infer<S>) => Promise<Result>,
): ReadTool {
	return {
		inputSchema: { ...z.toJSONSchema(schema, { io: "input" }), type: "object" },
		description,
		parse(input) {
			const parsed = schema.safeParse(input);
			if (parsed.success) return (viewer) => read(viewer, parsed.data);
		},
	};
}

const reads = new Map([
	[
		"find",
		tool(
			findInput,
			"Find records and linked deals by name, reference, or email.",
			find,
		),
	],
	[
		"deal_board",
		tool(
			boardInput,
			"Read the deal board and the team open deal count.",
			dealBoard,
		),
	],
	[
		"get_deal",
		tool(
			detailInput,
			"Read a deal, actions, dates, unpaid payments and required rules for saving. Follow save_requirements and pass requirements_hash to propose_save when present. Supply a Knowledge topic for applicable guidance cards. Read selected cards with read_knowledge_items before citing.",
			getDeal,
		),
	],
	[
		"list_actions",
		tool(
			actionsInput,
			"List the approved actions for a deal, lead, vendor or message. Each action names the tools to use. Each handoff explains a step this connection cannot take and links to the signed-in DoctorCRE screen where the partner can.",
			listActions,
		),
	],
	[
		"recent_activity",
		tool(
			activityInput,
			"Read recent activity for a record or ask which record to use.",
			recentActivity,
		),
	],
	[
		"search_knowledge",
		tool(
			knowledgeSearchInput,
			"Find up to eight ranked brokerage knowledge cards. Pass the partner's question to surface applicable compliance advisories. Read those rules and any selected cards with read_knowledge_items before using them. Historical lessons are labeled separately from current guidance.",
			searchKnowledge,
		),
	],
	[
		"read_knowledge_items",
		tool(
			knowledgeItemsInput,
			"Read one to three brokerage knowledge items with full text, evidence, and any compliance gates. Use historical lessons as historical examples.",
			readItems,
		),
	],
	[
		"read_quickparts",
		tool(
			quickPartsInput,
			"List loaded QuickParts, or read the variants and ordered template parts for one template_key.",
			readQuickParts,
		),
	],
	[
		"read_deal_playbook",
		tool(
			dealPlaybookInput,
			"Read the brokerage deal playbook phases, steps, coaching, resources, and advisory gates. Pass a deal_id for that deal's progress, current phase advisories, template prerequisites and a signed-in file review link.",
			readPlaybook,
		),
	],
]);

export const readTools = [...reads].map(
	([name, { description, inputSchema }]) => ({
		name,
		description,
		inputSchema,
	}),
);

export async function callReadTool(
	name: string,
	input: unknown,
	{
		origin,
		connectionString,
		partner,
	}: {
		origin: string;
		connectionString: string | undefined;
		partner: { id: string; slug: string; scopes: readonly string[] };
	},
) {
	const run = reads.get(name)?.parse(input === undefined ? {} : input);
	let result: Result = error("invalid_input");
	if (run) {
		try {
			result = connectionString
				? await nextPartnerRead(connectionString, partner.slug, (db, userId) =>
						userId === partner.id
							? run({
									db,
									userId,
									origin,
									canPropose: partner.scopes.includes("mcp:propose"),
								})
							: Promise.resolve(notFound),
					)
				: error("unavailable");
		} catch {
			result = error("unavailable");
		}
	}
	return toolResult(result);
}
