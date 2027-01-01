import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { bulkMailSender } from "./activity/filing-evidence.ts";
import { Refusal, refuse } from "./answer.ts";
import { attachmentKind } from "./attachment-filing.ts";
import { autoReply } from "./commitments.ts";
import { activeOpenDeal } from "./deals/attention.ts";
import { threadSubject } from "./doc-events.ts";
import { docLinkRecentlySeen } from "./doc-link.ts";
import { judgmentRun } from "./doc-queue-judgment.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";

type Tx = Transaction<DB>;

async function unfiledThreadEmails(tx: Tx) {
	const { rows } = await sql<{ sender: string; count: number }>`
		select count(*)::int, e.sender from email e join activity a on a.id = e.activity_id
		where a.happened_at >= now() - interval '14 days' and a.happened_at < now() - interval '1 hour'
			and e.conversation_id is not null and not ${autoReply("e")}
			and not exists (select from activity_about where activity_id = e.activity_id and deal_id is not null)
			and not exists (select from proposal where activity_id = e.activity_id and status = 'pending')
			and exists (
				select from email filed join activity_about using (activity_id)
				join deal_state state using (deal_id)
				where filed.conversation_id = e.conversation_id and ${activeOpenDeal}
			)
		group by e.sender`.execute(tx);
	return rows.reduce(
		(sum, row) => (bulkMailSender(row.sender) ? sum : sum + row.count),
		0,
	);
}

// Previews have no conversation ID. Match a filed subject or a participant on an active deal.
const droppedReplies = sql<string[]>`array(
	with active as (select deal_id from deal_state state where ${activeOpenDeal}),
	previews as (
		select message_id, sender, ${threadSubject("p.subject")} as subject
		from first_time_sender_email p
		where state = 'new' and received_at >= now() - interval '14 days'
			and not exists (select from email where message_id = p.message_id)
	)
	select message_id from previews
	where sender in (select address from active join deal_party using (deal_id) join party_email using (party_id))
		or (length(subject) >= 6 and subject in (
			select ${threadSubject("e.subject")} from active
			join activity_about using (deal_id) join email e using (activity_id)
		))
)`;

async function partnerHealth(tx: Tx, owner: string) {
	await sql`select set_config('engine.user_id', ${owner}, true)`.execute(tx);
	const waiting = sql`owner_user_id = ${owner}
		and (state = 'queued' or (state = 'working' and claim_until <= now()))`;
	return tx
		.selectNoFrom([
			droppedReplies.as("messages"),
			sql<boolean>`exists (select from doc_link where owner_user_id = ${owner} and not ${docLinkRecentlySeen})`.as(
				"stale",
			),
			sql<boolean>`exists (select from doc_judgment_job j where ${waiting} and coalesce((
			select max(r.finished_at) from job_run r where r.job_name = ${judgmentRun(sql`j.id`)}
		), j.created_at) < now() - interval '2 hours')`.as("judgment"),
			sql<boolean>`exists (select from doc_work where ${waiting} and created_at < now() - interval '24 hours')`.as(
				"work",
			),
		])
		.executeTakeFirstOrThrow();
}

async function partnerCounts(tx: Tx) {
	const {
		rows: [partners],
	} = await sql<{ ids: string[] | null }>`
		select array_agg(id) as ids from app_user where is_account_partner`.execute(
		tx,
	);
	const health = [];
	for (const id of partners?.ids ?? [])
		health.push(await partnerHealth(tx, id));
	return {
		dropped_thread_replies: new Set(health.flatMap((row) => row.messages)).size,
		stale_doc_links_with_aged_queue: health.filter(
			(row) => row.stale && (row.judgment || row.work),
		).length,
		aged_judgment_queues_over_2h: health.filter((row) => row.judgment).length,
		aged_work_queues_over_24h: health.filter((row) => row.work).length,
	};
}

const duplicateSteps = sql<number>`(
	select count(*)::int from (
		select from proposal join deal_state using (deal_id)
		where status = 'pending' and kind = 'next_step' and cohort = 'open'
		group by deal_id, owner_party_id, activity_id having count(*) > 1
	) duplicates
)`;

const websitesWithoutPresentation = sql<string[]>`array(
	select r.deal_id from portal_release r
	join deal_client_website w on (w.slug, w.deal_id) = (r.website_slug, r.deal_id)
	join deal_client_website_revision v on (v.slug, v.revision) = (w.slug, r.website_revision)
	where r.kind = 'website_revision' and r.withdrawn_at is null and v.published_at is not null
		and not exists (select from portal_presentation_release where release_id = r.id)
)`;

const contracts = new Set([
	"loi",
	"purchase_agreement",
	"lease",
	"amendment",
	"representation_agreement",
	"signed_representation_agreement",
]);

async function misclassifiedPdfs(tx: Tx) {
	const { rows } = await sql<{ name: string; count: number }>`
		select count(*)::int, name from document where kind = 'other' and changed_by_job = 'mail_capture'
			and created_at >= now() - interval '14 days' and name ilike '%.pdf'
		group by name`.execute(tx);
	return rows.reduce(
		(sum, row) =>
			contracts.has(attachmentKind(row.name)) ? sum + row.count : sum,
		0,
	);
}

async function snapshot(tx: Tx) {
	const { websites, duplicates } = await tx
		.selectNoFrom([
			websitesWithoutPresentation.as("websites"),
			duplicateSteps.as("duplicates"),
		])
		.executeTakeFirstOrThrow();
	return {
		websites,
		invariants: {
			unfiled_thread_emails: await unfiledThreadEmails(tx),
			duplicate_pending_next_steps: duplicates,
			misclassified_contract_pdfs: await misclassifiedPdfs(tx),
			...(await partnerCounts(tx)),
		},
	};
}

type Env = NextSaveEnv & {
	Bindings: { DEAL_DOCUMENTS?: Pick<R2Bucket, "head"> };
};
export const dataInvariantsJobs = new Hono<Env>().get(
	"/data-invariants",
	async (c) => {
		if (c.get("stamp").job !== "job_health")
			return refuse(c, new Refusal(403, "unknown_job"));
		const writer = c.env.DATABASE_WRITER?.connectionString;
		if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
		const { websites, invariants } = await nextTransaction(
			writer,
			"job",
			snapshot,
		);
		const bundles = await Promise.all(
			websites.map((id) =>
				c.env.DEAL_DOCUMENTS?.head(`website-bundles/${id}/index.html`),
			),
		);
		return c.json({
			schema_version: "data-invariants.v1",
			observed_at: new Date().toISOString(),
			invariants: {
				...invariants,
				unpresented_published_websites: bundles.filter((bundle) => !bundle)
					.length,
			},
		});
	},
);
