import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { ClosingRoom } from "../../shared/deal-closing.ts";
import type { DB } from "../next-database.d.ts";
import { criticalDateLabel } from "./checklist.ts";
import { selectDealParties } from "./next-detail.ts";
import { criticalDatesOf } from "./plan-read.ts";

// Flag instructions even without an explicit change word. A replacement may only list the new account.
const payment =
	/wire|wiring|payment|remittance|bank[\s_-]*(account|details?|instructions?)|routing[\s_-]*number|(^|[^a-z])ach([^a-z]|$)/i;
const statement = /(closing|settlement)[\s_-]*statement/i;

async function closingFacts(db: Transaction<DB>, deal: string, user: string) {
	return db
		.selectFrom("deal as d")
		.innerJoin("deal_state as state", "state.deal_id", "d.id")
		.where("d.id", "=", deal)
		.select((eb) => [
			"d.id as deal_id",
			"d.name",
			sql<ClosingRoom["outcome"]>`state.outcome`.as("outcome"),
			sql<string | null>`state.closed_on::text`.as("closed_on"),
			jsonArrayFrom(
				selectDealParties(db, eb.ref("d.id")).select(["dp.role", "p.name"]),
			).as("parties"),
			jsonArrayFrom(
				criticalDatesOf(db, eb.ref("d.id")).where("cd.status", "in", [
					"open",
					"proposed",
				]),
			).as("dates"),
			jsonArrayFrom(
				eb
					.selectFrom("next_step")
					.whereRef("deal_id", "=", "d.id")
					.where("status", "=", "open")
					.select(["what", "due_on"])
					.orderBy("due_on")
					.orderBy("id"),
			).as("steps"),
			jsonArrayFrom(
				eb
					.selectFrom("deal_todo_progress")
					.whereRef("deal_id", "=", "d.id")
					.select([
						"todo_key",
						"completed_at",
						"skip_reason",
						"result_summary",
						"result_detail",
					])
					.orderBy("todo_key"),
			).as("progress"),
			jsonArrayFrom(
				eb
					.selectFrom("document as f")
					.whereRef("f.deal_id", "=", "d.id")
					.where(
						sql<boolean>`not exists (select from document newer where newer.supersedes_id = f.id)`,
					)
					.select([
						"f.name",
						"f.kind",
						"f.note",
						"f.version",
						sql<boolean>`exists (select from current_lease l where l.document_id = f.id and l.deal_id = d.id and l.executed_on is not null)`.as(
							"executed",
						),
						sql<boolean>`exists (select from document_extraction x where x.document_id = f.id
						and array_to_string(x.pages,' ') ~* ${statement.source})`.as(
							"statement",
						),
					])
					.orderBy("f.created_at", "desc")
					.orderBy("f.id"),
			).as("files"),
			sql<boolean>`exists (
				select from document_extraction x where x.deal_id = d.id and array_to_string(x.pages,' ') ~* ${payment.source}
				union all
				select from activity_about ab join activity a on a.id = ab.activity_id
				left join email e on e.activity_id = a.id
				where ab.deal_id = d.id and (a.kind <> 'email' or exists (
					select from email_mailbox m where m.activity_id = a.id and m.user_id = ${user}))
				and concat_ws(' ', a.summary, e.subject, e.body) ~* ${payment.source}
			)`.as("payment_mentioned"),
		])
		.executeTakeFirst();
}

export async function readClosingRoom(
	db: Transaction<DB>,
	deal: string,
	user: string,
): Promise<ClosingRoom | null> {
	const facts = await closingFacts(db, deal, user);
	if (!facts) return null;
	const {
		deal_id,
		name,
		outcome,
		closed_on,
		parties,
		dates,
		steps,
		progress,
		files,
	} = facts;
	const contacts = (...roles: string[]) =>
		parties.filter((p) => roles.includes(p.role)).map((p) => p.name);
	const todoResults = progress.map((p) => {
		const status = p.skip_reason
			? `Skipped (${p.skip_reason})`
			: p.completed_at
				? "Checked"
				: "Open";
		return {
			key: p.todo_key,
			text: [status, p.result_summary, p.result_detail]
				.filter(Boolean)
				.join(" · "),
		};
	});
	const results = (...keys: string[]) =>
		todoResults
			.filter((p) => keys.includes(p.key) && !payment.test(p.text))
			.map((p) => p.text);
	const evidence = files.map((f) => ({
		text: [f.kind, f.name, f.note].join(" "),
		label: `${f.name} · v${f.version}${f.executed ? " · Executed lease" : ""}`,
		statement: f.statement,
		executed: f.executed,
	}));
	const statements = evidence.filter(
		(f) => f.statement || statement.test(f.text),
	);
	const warnings = [];
	if (
		facts.payment_mentioned ||
		steps.some((s) => payment.test(s.what)) ||
		todoResults.some((p) => payment.test(p.text)) ||
		evidence.some((f) => payment.test(f.text)) ||
		dates.some((d) => payment.test([d.source, d.note].join(" ")))
	) {
		warnings.push(
			"Possible payment or wire instructions. Verify any change independently by calling a known number outside the message. Do not use the contact details in the instructions.",
		);
	}
	if (statements.length)
		warnings.push(
			"Check signatures. An unsigned closing statement does not confirm closing or a win.",
		);
	const fileNames = (matches: typeof evidence) =>
		matches.filter((f) => !payment.test(f.label)).map((f) => f.label);
	const agreements = evidence.filter(
		(f) => f.executed || /lease|amendment|agreement|contract|psa/i.test(f.text),
	);
	const open = steps.filter((s) => !payment.test(s.what));
	const signatures = /\b((counter|un)?sign(atures?|ing|ed|ers?)?|initials?)\b/i;
	const work = (signing: boolean) =>
		open
			.filter((s) => signatures.test(s.what) === signing)
			.map((s) => (s.due_on ? `${s.what} · ${s.due_on}` : s.what));
	const item = (label: string, details: string[]) => ({ label, details });
	return {
		deal_id,
		name,
		outcome,
		closed_on,
		warnings,
		closing_packet: {
			items: [
				item(
					"Final entity to confirm",
					contacts("client", "buyer", "tenant", "final_entity"),
				),
				item("Attorney", contacts("attorney")),
				item(
					"Title contact",
					contacts("title", "title_contact", "title_company", "escrow"),
				),
				item("Outstanding conditions", work(false)),
				item("Required signatures", work(true)),
				item(
					"Critical dates",
					dates.map(
						(d) => `${criticalDateLabel(d.kind)} · ${d.due_on} · ${d.status}`,
					),
				),
				item("CPA or lease-back questions", [
					...contacts("cpa"),
					...results("entity_structure"),
				]),
				item("Possession", results("commencement_letter", "move_in")),
			],
			draft: `For ${name}, please confirm whether the transaction closed, the actual closing date and when possession transfers. Which conditions or signatures remain outstanding?`,
		},
		document_packet: {
			items: [
				item("Closing statements", fileNames(statements)),
				item(
					"Estoppel",
					fileNames(evidence.filter((f) => /estoppel/i.test(f.text))),
				),
				item("Final agreements to verify", [
					...fileNames(agreements),
					...results("executed_lease", "purchase_close"),
				]),
				item("Executed comparable", results("executed_comp")),
			],
			draft: `For ${name}, please confirm which agreements and closing documents are fully signed. Please identify any missing final copies, including the estoppel if required.`,
		},
	};
}
