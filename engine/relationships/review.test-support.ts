import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { mailRevision } from "../activity/mail-task.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import { claimDocWork, finishDocJudgment } from "../doc-queue.ts";
import { nextTransaction } from "../next-connection.ts";
import { type Caller, doorTest } from "../test-door.ts";

export const [joe, dell, client] = [randomUUID(), randomUUID(), randomUUID()];
export const lender = "12345678-1234-c123-1234-123456789001";
export const deal = "12345678-1234-c123-1234-123456789002";
const address = {
	joe: "joe@example.test",
	dell: "dell@example.test",
	client: "norah@example.test",
	lender: "avery@example.test",
};
export const quote = "Looping in my lender  Avery Reed.";
export const beforeQuote = "Hello 👋\n";
export const body = `${beforeQuote}${quote}\nPlease compare notes.`;
export const officeDay = "2026-11-02";
type Partner = "joe" | "dell";
const job = (for_user: Partner): Caller => ({
	job: "mail_capture",
	for_user,
});

/** One deal, its client and a lender, both partners' mailboxes, and the jobs that file and judge mail. */
export function introductionMail() {
	const door = doorTest();
	const { db, save, writerUrl } = door;
	const setup = async () => {
		await door.setup();
		await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor'), ('client', 'Client');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Joe Example'), ('${dell}', 'person', 'Dell Example'),
			('${lender}', 'person', 'Avery Reed'), ('${client}', 'person', 'Norah Example');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_email (party_id, address, label) values
			('${joe}', '${address.joe}', 'work'), ('${dell}', '${address.dell}', 'work'),
			('${lender}', '${address.lender}', 'work'), ('${client}', '${address.client}', 'work');
		insert into how_found (slug, label) values ('inbound', 'Inbound') on conflict do nothing;
		update party set how_found = 'inbound' where id = '${client}';
		insert into party_role (party_id, role) values ('${lender}', 'vendor'), ('${client}', 'client');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Suite', '${joe}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		commit;`);
	};

	async function file(
		owner: Partner,
		text: string,
		options: {
			sentBy?: keyof typeof address;
			filed?: boolean;
			history?: string;
			recipients?: (keyof typeof address)[];
			day?: string;
			phrase?: string;
			conversation?: string;
		} = {},
	) {
		const {
			sentBy = "joe",
			filed = true,
			history,
			recipients = ["client", "lender"],
			day = officeDay,
			phrase = quote,
			conversation = "example-suite-thread",
		} = options;
		const [status, answer] = await save(job(owner), "activities", {
			idempotency_key: randomUUID(),
			kind: "email",
			happened_at: `${day}T19:00:00.000Z`,
			about: [filed ? { deal_id: deal } : { party_id: client }],
			email: {
				message_id: randomUUID(),
				conversation_id: conversation,
				sender: address[sentBy],
				subject: "Example financing",
				body: history === undefined ? text : `${text}\n\n${history}`,
				...(history !== undefined && { authored: text, history }),
				recipients: recipients.map((who, i) => ({
					address: address[who],
					kind: i === 0 ? "to" : "cc",
				})),
			},
		});
		assert.equal(status, 201, JSON.stringify(answer));
		assert.ok(typeof answer.activity_id === "string");
		const activity = answer.activity_id;
		if (!filed) {
			await db.query("begin");
			await db.query("select set_config('engine.user_id', $1, true)", [joe]);
			await db.query(
				"delete from activity_about where activity_id = $1 and deal_id is not null",
				[activity],
			);
			await db.query("commit");
		}
		const revision = await nextTransaction(
			writerUrl,
			"job",
			async (tx) =>
				(
					await sql<{
						revision: string;
					}>`select ${mailRevision(sql.val(activity), sql.val(owner === "joe" ? joe : dell))} as revision`.execute(
						tx,
					)
				).rows[0]?.revision,
		);
		assert.ok(revision);
		const start = beforeQuote.length + (history === undefined ? 0 : 1);
		return {
			activity_id: activity,
			revision,
			start,
			end: start + phrase.length,
		};
	}

	const judge = (owner: Partner, proof: Awaited<ReturnType<typeof file>>) =>
		save(job(owner), "mail-introductions", {
			...proof,
			idempotency_key: randomUUID(),
		});

	/** Doc's judgment of the owner's waiting mail, saved the way the Mac saves it. */
	const judgeWithDoc = (owner: Partner, introduction: object) => {
		const user = owner === "joe" ? joe : dell;
		return docLinkOwnerTransaction(writerUrl, user, async (tx) => {
			for (;;) {
				const work = await claimDocWork(
					tx,
					user,
					"mac_with_split_and_introduction",
				);
				assert.ok(work, "an introduction to judge");
				const found = work.kind === "introduction";
				const saved = await finishDocJudgment(
					tx,
					user,
					work.claim_id,
					found
						? { kind: "answered", result: { introductions: [introduction] } }
						: { kind: "failed" },
				);
				assert.equal(saved, 204);
				if (found) return;
			}
		});
	};
	return { ...door, setup, file, judge, judgeWithDoc };
}
