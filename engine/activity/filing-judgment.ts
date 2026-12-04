import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { assignProposalRelease } from "../attention-sweeps.ts";
import { docActionAsks } from "../doc-preferences.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { UUID } from "../uuid.ts";
import {
	eligibleMailLinks,
	filingReceiptKey,
	filingReviewEvidence,
	filingReviewNeeded,
	hasFiledFacts,
} from "./filing-evidence.ts";
import { linkActivity, lockEmail, recordActivity } from "./next-record.ts";

export const filingDestination = z.strictObject({
	kind: z.enum(["deal", "vendor"]),
	id: z.string().regex(UUID),
});
type Destination = z.infer<typeof filingDestination>;
type Fact = { destination: Destination; text: string; quote: string };
type Filing = {
	id: string;
	activity_id: string;
	message_id: string | null;
	destinations: Destination[];
};

const about = ({ kind, id }: Destination) =>
	kind === "deal" ? { deal_id: id } : { party_id: id };

export async function saveFilingJudgment(
	tx: Transaction<DB>,
	job: Filing,
	facts: Fact[],
) {
	const source = job.activity_id;
	await lockEmail(tx, job.message_id ?? source);
	const sourceId = sql.val(source);
	const {
		rows: [email],
	} = await sql<{ happened_at: string }>`
		select to_jsonb(happened_at) #>> '{}' as happened_at
		from activity where id = ${source} and not exists (
			select from lead_email_source where activity_id = ${source}
		)
		and not ${hasFiledFacts(sourceId)} and not exists (
			select from proposal settled where settled.activity_id = ${source}
				and settled.kind in ('file_to_deal', 'possible_new_deal')
				and settled.status in ('accepted', 'dismissed')
		)
	`.execute(tx);
	if (!email) return;

	const allowed = await eligibleMailLinks(
		tx,
		source,
		facts.map(({ destination }) => about(destination)),
		true,
	);
	if (allowed.length !== facts.length) return;
	const deal = facts.find(({ destination }) => destination.kind === "deal");
	const vendors = facts.filter(
		({ destination }) => destination.kind === "vendor",
	);

	const links = allowed.filter((destination) => "party_id" in destination);
	const vendorIds = [
		...new Set(vendors.map(({ destination }) => destination.id)),
	];
	const verifiedVendors =
		!vendorIds.length ||
		(
			await sql`select id from mail_sender_vendors(${source}) as vendor(id)
			where id = any(${vendorIds}::uuid[])`.execute(tx)
		).rows.length === vendorIds.length;
	const autoFileVendors =
		vendors.length > 0 &&
		verifiedVendors &&
		!(await docActionAsks(tx, "filing", false));
	if (deal) {
		await stampMailFiling(tx);
		const {
			rows: [proposal],
		} = await sql<{
			id: string;
			ball_user_id: string | null;
			created_at: string;
		}>`insert into proposal (kind, activity_id, activity_kind, deal_id, evidence, proposed_by_job)
			values ('file_to_deal', ${source}, 'email', ${deal.destination.id}, ${deal.quote}, 'mail_capture')
			on conflict do nothing returning id, ball_user_id, created_at`.execute(
			tx,
		);
		if (proposal) await assignProposalRelease(tx, proposal);
		if (!vendors.length) return;
	}
	if (!autoFileVendors) {
		const destinations = facts.length
			? links
			: await eligibleMailLinks(tx, source, job.destinations.map(about), true);
		if (!destinations.length) return;
		const offersDeal = destinations.some(
			(destination) => "deal_id" in destination,
		);
		const offersVendor = destinations.some(
			(destination) => "party_id" in destination,
		);
		const scope =
			offersDeal && offersVendor ? "both" : offersVendor ? "vendor" : "deal";
		await stampMailFiling(tx);
		const {
			rows: [proposal],
		} = await sql<{
			id: string;
			ball_user_id: string | null;
			created_at: string;
		}>`insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, filing_scope)
			select 'possible_new_deal', ${source}, 'email', ${filingReviewEvidence}, 'mail_capture', ${scope}
			where not exists (select from proposal p where p.activity_id = ${source} and (
				p.kind = 'possible_new_deal' or (not ${offersVendor} and p.kind = 'file_to_deal' and p.status = 'pending'
					and ${filingReviewNeeded(sourceId, sql.ref("p.deal_id"))})
			)) on conflict do nothing returning id, ball_user_id, created_at`.execute(
			tx,
		);
		if (proposal) await assignProposalRelease(tx, proposal);
		return;
	}

	await stampMailFiling(tx);
	await linkActivity(tx, source, links);
	const key = filingReceiptKey(sourceId);
	const saved = [];
	for (const { destination, text, quote } of vendors) {
		const { activity_id } = await recordActivity(tx, {
			idempotency_key: job.id,
			kind: "note",
			happened_at: email.happened_at,
			about: [{ party_id: destination.id }],
			summary: text,
			from_party_id: null,
			reached: null,
			email: null,
		});
		saved.push({ activity_id, destination, quote });
	}
	await tx
		.insertInto("save_receipt")
		.values({
			idempotency_key: key,
			verb: "file-email-facts",
			request_hash: sortedHash({ job_id: job.id, facts: vendors }),
			answer: {
				source_activity_id: source,
				job_id: job.id,
				deal_id: null,
				facts: saved,
			},
		})
		.execute();
}

function stampMailFiling(tx: Transaction<DB>) {
	return sql`select set_config('engine.job', 'mail_capture', true)`.execute(tx);
}
