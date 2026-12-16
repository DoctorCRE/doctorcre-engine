import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { assignProposalRelease } from "../attention-sweeps.ts";
import { docActionAsks } from "../doc-preferences.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { sortedHash } from "../save.ts";
import { UUID } from "../uuid.ts";
import {
	decideAutomaticFiling,
	eligibleMailLinks,
	filingReceiptKey,
	filingReviewEvidence,
	filingReviewNeeded,
	hasFiledFacts,
	storedSelfNote,
} from "./filing-evidence.ts";
import { authoredRanges } from "./mail-task.ts";
import {
	linkActivity,
	lockEmail,
	recordActivity,
	requestDealFiling,
} from "./next-record.ts";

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
	subject: string;
	body: string;
	authored: string | null;
	history: string | null;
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
	} = await sql<{ happened_at: string; vendor_filed: boolean }>`
		select to_jsonb(happened_at) #>> '{}' as happened_at, ${hasFiledFacts(sourceId)} as vendor_filed
		from activity where id = ${source} and not exists (
			select from lead_email_source where activity_id = ${source}
		)
		and not ${storedSelfNote(sourceId, ACTING_USER)}
		and not ${hasFiledFacts(sourceId, true)} and not exists (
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
	const ask = await docActionAsks(tx, "filing", false);
	const autoFileVendors = vendors.length > 0 && verifiedVendors && !ask;
	let answered = false;
	if (!deal && job.destinations.some((d) => d.kind === "deal")) {
		await stampMailFiling(tx);
		const decision = await decideAutomaticFiling(tx, source, null);
		if (decision.outcome === "file") {
			await linkActivity(
				tx,
				source,
				[{ deal_id: decision.dealId }],
				"judgment",
			);
		}
		answered = decision.outcome !== "review";
	}
	if (deal) {
		const original = new Set(
			job.destinations.filter((d) => d.kind === "deal").map((d) => d.id),
		);
		const grounded =
			deal.quote.trim() &&
			(job.subject.includes(deal.quote) ||
				authoredRanges(job.body, job.authored, job.history)?.some(
					({ start, end }) => job.body.slice(start, end).includes(deal.quote),
				));
		await stampMailFiling(tx);
		const target = deal.destination.id;
		const decision =
			!ask && grounded && original.size === 1 && original.has(target)
				? await decideAutomaticFiling(tx, source, target)
				: ({ outcome: "review" } as const);
		if (decision.outcome === "file")
			await linkActivity(
				tx,
				source,
				[{ deal_id: decision.dealId }],
				"judgment",
			);
		else if (decision.outcome === "review")
			await requestDealFiling(tx, source, target, deal.quote);
		if (!vendors.length) return;
	}
	if (email.vendor_filed) return;
	if (!autoFileVendors) {
		const destinations = facts.length
			? links
			: await eligibleMailLinks(
					tx,
					source,
					job.destinations
						.filter((d) => !answered || d.kind !== "deal")
						.map(about),
					true,
				);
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
		await askWhereToFile(tx, source, scope);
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

export async function askWhereToFile(
	tx: Transaction<DB>,
	source: string,
	scope: "deal" | "vendor" | "both",
) {
	const {
		rows: [proposal],
	} = await sql<{
		id: string;
		ball_user_id: string | null;
		created_at: string;
	}>`insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, filing_scope)
		select 'possible_new_deal', ${source}, 'email', ${filingReviewEvidence}, 'mail_capture', ${scope}
		where not exists (select from proposal p where p.activity_id = ${source} and (
			p.kind = 'possible_new_deal' or (${scope === "deal"} and p.kind = 'file_to_deal' and p.status = 'pending'
				and ${filingReviewNeeded(sql.val(source), sql.ref("p.deal_id"))})
		)) on conflict do nothing returning id, ball_user_id, created_at`.execute(
		tx,
	);
	if (proposal) await assignProposalRelease(tx, proposal);
}

function stampMailFiling(tx: Transaction<DB>) {
	return sql`select set_config('engine.job', 'mail_capture', true)`.execute(tx);
}
