import { sql, type Transaction } from "kysely";
import type {
	DocLaunchHandoff,
	DocLaunchRecord,
	DocWorkflow,
	DocWorkflowLaunch,
} from "../shared/doc.ts";
import type { DB } from "./next-database.d.ts";

type LaunchName =
	| Extract<DocWorkflowLaunch, { skill: string }>["skill"]
	| Extract<DocWorkflowLaunch, { workflow: string }>["workflow"];
type ClaudeTool = "get_deal" | "recent_activity" | "propose_save";
type OwnClaudeRoute = { tools: ClaudeTool[] } | { reason: string };

const noFiles = (step: string) => ({
	reason: `Claude can't open DoctorCRE files or create drafts through this connection. Ask Doc can ${step} on the signed-in DoctorCRE screen.`,
});

const launchRules = {
	catch_me_up: {
		launch: { kind: "deal", skill: "catch_me_up" },
		ownClaude: { tools: ["get_deal", "recent_activity"] },
	},
	client_website: {
		launch: { kind: "deal", skill: "client_website" },
		ownClaude: noFiles("build the client website"),
	},
	compare_lois: {
		launch: { kind: "deal", skill: "compare_lois" },
		ownClaude: noFiles("compare the LOIs"),
	},
	deal_follow_up: {
		launch: { kind: "deal", workflow: "deal_follow_up" },
		ownClaude: { tools: ["get_deal", "propose_save"] },
	},
	email_reply: {
		launch: { kind: "email", workflow: "email_reply" },
		ownClaude: {
			reason:
				"Only the mailbox owner can review and send a reply. Ask Doc can draft it on the signed-in message.",
		},
	},
	lead_outreach: {
		launch: { kind: "lead", skill: "lead_outreach" },
		ownClaude: noFiles("draft the outreach"),
	},
	requirement_email: {
		launch: { kind: "deal", skill: "requirement_email" },
		ownClaude: noFiles("draft the requirement email"),
	},
	vendor_outreach: {
		launch: { kind: "vendor", skill: "vendor_outreach" },
		ownClaude: noFiles("draft the outreach"),
	},
} satisfies {
	[Name in LaunchName]: {
		launch: DocWorkflowLaunch & ({ skill: Name } | { workflow: Name });
		ownClaude: OwnClaudeRoute;
	};
};

const launchName = (launch: DocWorkflowLaunch): LaunchName =>
	"skill" in launch ? launch.skill : launch.workflow;

const askDocScreens = {
	email: {
		reason: "Open the message in Inbox, then ask Doc to review a reply.",
		href: "/inbox",
	},
	vendor: {
		reason: "Choose a vendor in Vendors to start outreach.",
		href: "/vendors",
	},
};

type WorkflowRow = Omit<DocWorkflow, "launches" | "handoffs"> & {
	live_workflow: boolean;
};

function liveLaunches({ topics, live_workflow }: WorkflowRow) {
	// A playbook can describe a workflow but only a live workflow item starts one.
	return Object.values(launchRules)
		.map(({ launch }): DocWorkflowLaunch => launch)
		.filter(
			(launch) =>
				topics.includes(launchName(launch)) &&
				(!("workflow" in launch) || live_workflow),
		);
}

function askDocHref(launch: DocWorkflowLaunch, id: string) {
	const params = new URLSearchParams({ [launch.kind]: id });
	if ("workflow" in launch) params.set("workflow", launch.workflow);
	else if (launch.kind === "deal" && launch.skill !== "catch_me_up")
		params.set("skill", launch.skill);
	return `/doc-chats?${params}`;
}

function askDocLaunches(
	launches: DocWorkflowLaunch[],
	record: DocLaunchRecord | null,
) {
	if (record)
		return {
			launches: launches.filter(({ kind }) => kind === record.kind),
			handoffs: [],
		};
	const handoffs: DocLaunchHandoff[] = [];
	const available: DocWorkflowLaunch[] = [];
	for (const launch of launches) {
		if (launch.kind === "email" || launch.kind === "vendor")
			handoffs.push({ launch, ...askDocScreens[launch.kind] });
		// Ask Doc lets the partner choose the deal or lead in the composer.
		else available.push(launch);
	}
	return { launches: available, handoffs };
}

export async function readDocWorkflows(
	db: Transaction<DB>,
	owner: string,
	filter: {
		pattern: string | null;
		kind: DocWorkflow["kind"] | null;
		record: DocLaunchRecord | null;
	},
) {
	const { pattern, kind, record } = filter;
	const deal = record?.kind === "deal" ? record.id : null;
	const {
		rows: [menu],
	} = await sql<{ workflows: WorkflowRow[] }>`
		select coalesce((
			select jsonb_agg(item order by lower(item.title) collate "C", item.item_id)
			from (
				select i.id as item_id, r.version, i.kind, r.title, left(r.notes, 240) as summary,
					tags.topics, w.deal_kind, w.selector, i.private_to_user_id is not null as private,
					w.id is not null and (${deal}::uuid is null
						or exists (select from workflow_for_deal(${deal}::uuid) f where f.id = w.id)) as live_workflow
				from knowledge_item i
				cross join lateral live_knowledge_revision(i.id) r
				left join workflow w on w.id = i.id
				cross join lateral (
					select array(
						select t.topic from knowledge_revision_topic t
						where (t.item_id, t.version) = (r.item_id, r.version)
						order by t.topic collate "C"
					) as topics
				) tags
				where i.kind in ('workflow', 'playbook') and (${kind}::text is null or i.kind = ${kind})
					and (i.private_to_user_id is null or i.private_to_user_id = ${owner}::uuid)
					and (${pattern}::text is null or r.title ilike ${pattern} or r.notes ilike ${pattern}
						or exists (
							select from knowledge_topic t where t.slug = any(tags.topics)
								and (t.slug ilike ${pattern} or t.label ilike ${pattern})
						))
			) item
		), '[]') as workflows
		where knowledge_partner() = ${owner}::uuid
	`.execute(db);
	return menu?.workflows.map(({ live_workflow, ...item }) => ({
		item,
		launches: liveLaunches({ ...item, live_workflow }),
	}));
}

export const askDocWorkflows = (
	rows: NonNullable<Awaited<ReturnType<typeof readDocWorkflows>>>,
	record: DocLaunchRecord | null,
): DocWorkflow[] =>
	rows.map(({ item, launches }) => ({
		...item,
		...askDocLaunches(launches, record),
	}));

export function ownClaudeActions(
	rows: NonNullable<Awaited<ReturnType<typeof readDocWorkflows>>>,
	record: DocLaunchRecord,
	{ origin, canPropose }: { origin: string; canPropose: boolean },
) {
	const actions = [];
	const handoffs = [];
	for (const { item, launches } of rows) {
		const guidance = {
			item_id: item.item_id,
			version: item.version,
			title: item.title,
		};
		for (const launch of launches) {
			if (launch.kind !== record.kind) continue;
			const route: OwnClaudeRoute = launchRules[launchName(launch)].ownClaude;
			const href = new URL(askDocHref(launch, record.id), origin).href;
			if ("reason" in route)
				handoffs.push({ ...guidance, launch, reason: route.reason, href });
			else if (!canPropose && route.tools.includes("propose_save"))
				handoffs.push({
					...guidance,
					launch,
					reason:
						"This Claude connection can read but not propose saves. Ask Doc can prepare the follow-up on the signed-in deal.",
					href,
				});
			else actions.push({ ...guidance, launch, tools: route.tools });
		}
	}
	return { actions, handoffs };
}
