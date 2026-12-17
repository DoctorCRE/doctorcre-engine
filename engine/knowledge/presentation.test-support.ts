import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { sql, type Transaction } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import { copyTest } from "../test-copy.ts";

export async function guidanceFixture(t: TestContext) {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const joe = randomUUID();
	const dell = randomUUID();
	const deal = randomUUID();
	const otherDeal = randomUUID();
	await copy.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example One'), ('${dell}', 'person', 'Example Two');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Cedar Lease', '${joe}'), ('${otherDeal}', 'Example Spruce Lease', '${joe}');
		commit`);
	const as = <T>(
		user: "joe" | "dell",
		run: (tx: Transaction<DB>) => Promise<T>,
	) =>
		nextTransaction(copy.connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user });
			return run(tx);
		});
	const today = (
		await copy.db.query<{ day: string }>(
			"select knowledge_business_day()::text as day",
		)
	).rows[0]?.day;
	if (!today) throw new Error("No business day");
	const decide = (
		user: "joe" | "dell",
		key: { itemId: string; version: number },
		from: string,
		to: string,
		day: string | null = today,
	) =>
		as(user, (tx) =>
			sql`select decide_knowledge_revision(${key.itemId}::uuid, ${key.version}, ${from}, ${to},
				${day}::date, ${day}::date)`.execute(tx),
		);
	// A partner's later edit of the same item, as the Knowledge editor writes it.
	const revise = (
		user: "joe" | "dell",
		itemId: string,
		notes: string,
		status: "proposed" | "retired" | "approved" | "declined",
		topic = "doc_behavior",
	) =>
		as(user, async (tx) => {
			const {
				rows: [saved],
			} = await sql<{ version: number }>`
				insert into knowledge_revision (item_id, title, notes)
				values (${itemId}::uuid, 'Example revision', ${notes}) returning version`.execute(
				tx,
			);
			if (!saved) throw new Error("No revision");
			await sql`insert into knowledge_revision_topic (item_id, version, topic)
				values (${itemId}::uuid, ${saved.version}, ${topic})`.execute(tx);
			await sql`insert into knowledge_source (item_id, version, locator, observed_on)
				values (${itemId}::uuid, ${saved.version}, 'Example revision source', ${today}::date)`.execute(
				tx,
			);
			await sql`select decide_knowledge_revision(${itemId}::uuid, ${saved.version}, 'draft', 'proposed')`.execute(
				tx,
			);
			if (status !== "proposed")
				await sql`select decide_knowledge_revision(${itemId}::uuid, ${saved.version}, 'proposed', ${status},
					${today}::date, ${today}::date)`.execute(tx);
			return { itemId, version: saved.version };
		});
	return {
		...copy,
		joe,
		dell,
		deal,
		otherDeal,
		today,
		as,
		decide,
		revise,
	};
}
