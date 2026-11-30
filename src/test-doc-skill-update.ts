import { randomUUID } from "node:crypto";
import type pg from "pg";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { finishDocTurn } from "./doc-queue.ts";

const skills = {
	deal: "requirement_email",
	lead: "lead_outreach",
	vendor: "vendor_outreach",
};

export async function workingDocTurn(
	db: pg.Client,
	connection: string,
	owner: string,
	kind?: keyof typeof skills,
) {
	const conversation_id = randomUUID();
	const turn_id = randomUUID();
	const claim_id = randomUUID();
	const id = randomUUID();
	const label = `Example Record ${id.slice(0, 8)}`;
	const target = kind ? { kind, id } : null;
	const source = target && `${target.kind}:${target.id}`;
	const context = kind ? { kind, id, skill: skills[kind] } : null;
	const claimState = {
		reads: source ? 1 : 0,
		skill_read: source ? true : undefined,
		provider: "claude",
		sources: source
			? { [source]: { ref: target, label, href: "/example" } }
			: {},
	};
	await db.query("begin");
	try {
		await db.query("set local engine.job = 'old_system'");
		if (kind === "deal") {
			await db.query(
				"insert into deal (id, name, owner_user_id) values ($1, $3, $2)",
				[id, owner, label],
			);
		} else if (kind) {
			await db.query(
				"insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing",
			);
			await db.query(
				"insert into party (id, kind, name, how_found) values ($1, 'company', $2, 'referral')",
				[id, label],
			);
			await db.query(
				"insert into role (slug, label) values ($1, $1) on conflict do nothing",
				[kind],
			);
			if (kind === "lead")
				await db.query(
					"insert into stage (role, slug, label) values ('lead', 'qualified', 'Qualified') on conflict do nothing",
				);
			await db.query(
				"insert into party_role (party_id, role, stage) values ($1, $2, $3)",
				[id, kind, kind === "lead" ? "qualified" : null],
			);
		}
		await db.query(
			"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
			[conversation_id, owner],
		);
		if (kind)
			await db.query(
				`insert into doc_skill_session (conversation_id, owner_user_id, skill, ${kind}_id)
				values ($1, $2, $3, $4)`,
				[conversation_id, owner, skills[kind], id],
			);
		await db.query(
			`insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, context, state, claim_id, claim_until, claim_state)
			values ($1, $2, $3, 1, $1, 'example', 'Prepare the next email', $4, 'working',
				$5, clock_timestamp() + interval '1 hour', $6)`,
			[turn_id, conversation_id, owner, context, claim_id, claimState],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}

	return {
		label,
		target,
		conversation_id,
		turn_id,
		finish: (event: "question" | "result", rollBack = false) =>
			docLinkOwnerTransaction(connection, owner, async (tx) => {
				const status = await finishDocTurn(tx, owner, {
					claim_id,
					provider: "claude",
					kind: "answered",
					answer: {
						kind: event === "question" ? "clarification" : "answer",
						text:
							event === "question"
								? "When is the deadline?"
								: "Review the result.",
						sources: source ? [source] : [],
						proposal:
							event === "result" && source
								? {
										kind: "new_email",
										source,
										recipients: ["reader@example.test"],
										subject: "Follow up",
										body: "Can we meet next week?",
									}
								: null,
					},
				});
				if (rollBack) throw new Error(`Roll back after settlement ${status}`);
				return status;
			}),
	};
}
