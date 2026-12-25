import { sql, type Transaction } from "kysely";
import type { Partner } from "../../shared/directory.ts";
import {
	type CommandReceipt,
	type Evidence,
	type Fact,
	recordId,
} from "../../shared/relationships-core.ts";
import type {
	Claim,
	ReviewDecisionCommand,
	ReviewPage,
	ReviewQuery,
} from "../../shared/relationships-review.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal, sortedHash } from "../save.ts";
import {
	lockMailClaim,
	readMailClaims,
	recordMailClaim,
	undecided,
} from "./next-network-introductions.ts";

type MailClaim = Awaited<ReturnType<typeof readMailClaims>>[number];
type Decided = { confirmed: boolean; dismissed: boolean };

const decidedOf = ({ mail }: MailClaim): Decided => ({
	confirmed: mail.recorded_id !== null,
	dismissed: mail.dismissed,
});

const versionOf = ({ mail, fields }: MailClaim, decided: Decided) =>
	sortedHash({
		job_id: mail.id,
		activity_id: mail.activity_id,
		on: mail.date,
		...fields,
		...decided,
	});

const partnerNames: Record<Partner, string> = { joe: "Joe", dell: "Dell" };

function sentenceOf(
	made_by: Claim["made_by"],
	names: { vendor: string; introduced: string; partner: string },
) {
	switch (made_by) {
		case "vendor":
			return `${names.vendor} introduced ${names.introduced} to us.`;
		case "client":
			return `${names.introduced} introduced ${names.vendor} to us.`;
		case "team":
			return `${names.partner} introduced ${names.introduced} to ${names.vendor}.`;
	}
}

const claimFact = ({ mail, fields }: MailClaim): Fact => ({
	id: `introduction:${mail.id}`,
	text: sentenceOf(fields.made_by, {
		vendor: mail.vendor.name,
		introduced: mail.introduced_party.name,
		partner: mail.sender.name,
	}),
	on: mail.date,
	precision: "day",
	trust: "suggested",
	partner: mail.mailbox_partner,
});

const claimOf = (claim: MailClaim): Claim => {
	const { mail, fields } = claim;
	return {
		id: mail.id,
		activity_id: mail.activity_id,
		vendor: mail.vendor,
		introduced_party: mail.introduced_party,
		made_by: fields.made_by,
		deal: { id: mail.deal_id, name: mail.deal },
		quote: fields.quote,
		on: mail.date,
		mailbox_partner: mail.mailbox_partner,
		facts: [claimFact(claim)],
		version: versionOf(claim, decidedOf(claim)),
	};
};

/**
 * Runs as the Engine for the stamped partner, because the read role cannot see mail judgments.
 * The cursor is the claim just passed, which keeps its place after someone decides it.
 */
export async function readClaimReview(
	tx: Transaction<DB>,
	query: ReviewQuery & { mode: "claims" },
): Promise<ReviewPage | Refusal> {
	const passed = query.cursor ? recordId.safeParse(query.cursor).data : null;
	if (passed === undefined) return new Refusal(400, "invalid_field_value");
	const claims = await readMailClaims(
		tx,
		sql`(${undecided} or j.id = ${passed}::uuid)`,
	);
	const waits = (claim: MailClaim) =>
		!claim.mail.recorded_id && !claim.mail.dismissed;
	const waiting = claims.filter(waits);
	const after = claims
		.slice(claims.findIndex(({ mail }) => mail.id === passed) + 1)
		.filter(waits);
	const [claim, following] = after.length ? after : waiting;
	return {
		mode: "claims",
		item: claim ? claimOf(claim) : null,
		remaining: waiting.length,
		next_cursor: claim && following ? claim.mail.id : null,
	};
}

/** `id` is the claim's. */
export async function saveClaimReview(
	tx: Transaction<DB>,
	{ id, version, decision }: ReviewDecisionCommand & { id: string },
): Promise<CommandReceipt> {
	const notFound = () => new SaveRefusal(new Refusal(404, "not_found"));
	const claim = await lockMailClaim(tx, id);
	if (!claim) throw notFound();
	const decided = decidedOf(claim);
	const current_version = versionOf(claim, decided);
	if (version !== current_version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);
	if (decision === "confirm") {
		if (decided.dismissed) throw notFound();
		await recordMailClaim(tx, claim);
		return { version: versionOf(claim, { ...decided, confirmed: true }) };
	}
	if (decided.confirmed) throw notFound();
	const { vendor_id, introduced_party_id, made_by } = claim.fields;
	await tx
		.insertInto("introduction_dismissal")
		.values({
			activity_id: claim.mail.activity_id,
			vendor_id,
			introduced_party_id,
			made_by,
			changed_at: sql<string>`now()`,
		})
		.onConflict((conflict) => conflict.doNothing())
		.execute();
	return { version: versionOf(claim, { ...decided, dismissed: true }) };
}

const mailboxOf = (partner: Partner) =>
	`Email in ${partnerNames[partner]}'s mailbox`;

type Introduction = {
	made_by: Claim["made_by"];
	on: string | null;
	vendor: string;
	introduced: string;
	introduced_by: Partner | null;
	mailbox_partner: Partner | null;
	recorded_by: Partner | null;
};

async function readRecorded(
	tx: Transaction<DB>,
	id: string,
): Promise<Evidence | undefined> {
	const {
		rows: [row],
	} = await sql<Introduction>`
		select i.made_by, i.introduced_on::text as "on", vendor.name as vendor, introduced.name as introduced,
			maker.slug as introduced_by, mailbox.slug as mailbox_partner, recorder.slug as recorded_by
		from introduction i
		join party vendor on vendor.id = i.vendor_id
		join party introduced on introduced.id = i.introduced_party_id
		left join app_user maker on maker.id = i.introduced_by_user_id
		left join doc_judgment_job j on j.id = i.source_job_id
		left join app_user mailbox on mailbox.id = j.owner_user_id
		left join app_user recorder on recorder.id = coalesce(i.changed_for_user_id, i.changed_by_user_id)
			and recorder.is_account_partner
		where i.id = ${id} and i.confirmed`.execute(tx);
	if (!row) return;
	const { made_by, on, vendor, introduced, introduced_by, mailbox_partner } =
		row;
	return {
		id: `introduction:${id}`,
		sentence: sentenceOf(made_by, {
			vendor,
			introduced,
			partner: introduced_by ? partnerNames[introduced_by] : "Our team",
		}),
		on,
		precision: on ? "day" : "unknown",
		trust: "recorded",
		partner: mailbox_partner ?? row.recorded_by,
		provenance: mailbox_partner
			? mailboxOf(mailbox_partner)
			: "Recorded introduction",
		disagreement: null,
		corrections: [],
	};
}

/** `id` is a recorded introduction's or a waiting claim's. Runs as `readClaimReview` does. */
export async function readIntroductionEvidence(
	tx: Transaction<DB>,
	id: string,
): Promise<Evidence | Refusal> {
	const recorded = await readRecorded(tx, id);
	if (recorded) return recorded;
	const [claim] = await readMailClaims(tx, sql`j.id = ${id} and ${undecided}`);
	if (!claim) return new Refusal(404, "not_found");
	const { text: sentence, ...fact } = claimFact(claim);
	return {
		...fact,
		sentence,
		provenance: mailboxOf(claim.mail.mailbox_partner),
		disagreement: null,
		corrections: [
			{ command: "review", label: "Review introduction", blocked: null },
		],
	};
}
