import { type SqlBool, sql, type Transaction } from "kysely";
import type { Partner } from "../../shared/directory.ts";
import type {
	CommandReceipt,
	Evidence,
} from "../../shared/relationships-core.ts";
import type {
	Milestone,
	OffSystemCommand,
	OutcomeAnswer,
	OutcomeCommand,
} from "../../shared/relationships-ref.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { lockSubject } from "../next-steps.ts";
import { SaveRefusal } from "../save.ts";
import { readOffSystem, readOutcomeVersion } from "./brief.ts";
import { partnerNames } from "./intro-options.ts";

const refuse = (...refusal: ConstructorParameters<typeof Refusal>): never => {
	throw new SaveRefusal(new Refusal(...refusal));
};

function checkVersion({ version }: { version: string }, current: string) {
	if (version !== current)
		refuse(409, "version_conflict", { current_version: current });
}

async function checkSubject(tx: Transaction<DB>, answer: OutcomeAnswer) {
	const [table, id] =
		answer.kind === "thanked"
			? (["deal", answer.deal_id] as const)
			: (["party", answer.about_party_id] as const);
	const found = await tx
		.selectFrom(table)
		.select("id")
		.where("id", "=", id)
		.executeTakeFirst();
	if (!found) refuse(404, "not_found");
}

export async function saveReferralOutcome(
	tx: Transaction<DB>,
	command: OutcomeCommand,
): Promise<CommandReceipt> {
	const { party_id, happened_on } = command;
	await lockSubject(tx, { kind: "party", id: party_id });
	await checkSubject(tx, command);
	checkVersion(command, await readOutcomeVersion(tx, party_id));

	const saved = { party_id, happened_on, changed_at: sql<string>`now()` };
	if (command.kind === "thanked") {
		const { kind, deal_id, milestone } = command;
		await tx
			.insertInto("referral_outcome")
			.values({ ...saved, kind, deal_id, milestone })
			.onConflict((conflict) =>
				conflict
					.columns(["deal_id", "milestone"])
					.where(sql<SqlBool>`kind = 'thanked'`)
					.doNothing(),
			)
			.execute();
	} else {
		const { kind, about_party_id } = command;
		await tx
			.insertInto("referral_outcome")
			.values({ ...saved, kind, about_party_id })
			.onConflict((conflict) =>
				conflict
					.columns(["party_id", "about_party_id"])
					.where(sql<SqlBool>`kind <> 'thanked'`)
					.doUpdateSet({ kind, happened_on }),
			)
			.execute();
	}
	return { version: await readOutcomeVersion(tx, party_id) };
}

const vendorSystem = async (tx: Transaction<DB>, party: string) =>
	(await readOffSystem(tx, party)) ?? refuse(400, "context_mismatch");

export async function saveOffSystem(
	tx: Transaction<DB>,
	command: OffSystemCommand,
): Promise<CommandReceipt> {
	const { party_id, off_system } = command;
	await lockSubject(tx, { kind: "party", id: party_id });
	checkVersion(command, (await vendorSystem(tx, party_id)).version);
	await tx
		.updateTable("party_role")
		.set({ off_system })
		.where("party_id", "=", party_id)
		.where("role", "=", "vendor")
		.execute();
	return { version: (await vendorSystem(tx, party_id)).version };
}

type SavedAnswer = {
	source: string;
	happened_on: string;
	partner: Partner | null;
} & (
	| { kind: "thanked"; about: string; milestone: Milestone }
	| { kind: "interested" | "not_now"; about: string; milestone: null }
);

function sentenceOf(answer: SavedAnswer) {
	const { source, about } = answer;
	switch (answer.kind) {
		case "thanked":
			return `${source} was thanked when ${about} ${answer.milestone}.`;
		case "interested":
			return `${source} answered “Interested” about ${about}.`;
		case "not_now":
			return `${source} answered “Not now” about ${about}.`;
	}
}

export async function readOutcomeEvidence(
	db: Transaction<DB>,
	outcomeId: string,
): Promise<Evidence | Refusal> {
	const {
		rows: [answer],
	} = await sql<SavedAnswer>`
		select o.kind, o.milestone, o.happened_on::text, source.name as source,
			coalesce(d.name, about.name) as about, partner.slug as partner
		from referral_outcome o
		join party source on source.id = o.party_id
		left join deal d on d.id = o.deal_id
		left join party about on about.id = o.about_party_id
		left join app_user partner on partner.id = coalesce(o.changed_for_user_id, o.changed_by_user_id)
			and partner.is_account_partner
		where o.id = ${outcomeId}
	`.execute(db);
	if (!answer) return new Refusal(404, "not_found");
	const { happened_on, partner } = answer;
	return {
		id: `outcome:${outcomeId}`,
		sentence: sentenceOf(answer),
		on: happened_on,
		precision: "day",
		trust: "recorded",
		partner,
		provenance: `${partner ? partnerNames[partner] : "A system job"} recorded this answer.`,
		disagreement: null,
		corrections: [],
	};
}
