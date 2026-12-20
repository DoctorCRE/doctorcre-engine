import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dispatchStandingJobs } from "./doc.ts";
import { copyTest } from "./test-copy.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${first}', 'person', 'Example One'), ('${second}', 'person', 'Example Two');
		insert into app_user (id, slug, is_account_partner) values
			('${first}', 'first', true), ('${second}', 'second', true);
		commit;
		insert into doc_draft_rewrite (id, owner_user_id, created_at, target, input, state)
		select gen_random_uuid(), owner, now() - interval '2 days',
			jsonb_build_object('kind', 'local', 'editor_id', gen_random_uuid()),
			'{"subject": "Plan", "body": "Thursday works.", "instruction": "Shorten"}', 'failed'
		from unnest(array['${first}', '${second}']::uuid[]) owner;
		create function fail_first_partner() returns trigger language plpgsql as $$
		begin
			if current_setting('engine.user_id', true) = '${first}' then
				raise exception 'Example private detail';
			end if;
			return null;
		end $$;
		create trigger fail_first_partner before insert on doc_deal_decision
			for each statement execute function fail_first_partner();`);
});
after(cleanup);

test("one partner's failed sweep still runs the other partner's standing work", async (t) => {
	const warn = t.mock.method(console, "warn", () => {});
	await dispatchStandingJobs(connectionString, Date.now());
	const { rows } = await db.query<{ owner_user_id: string }>(
		"select owner_user_id from doc_draft_rewrite",
	);
	assert.deepEqual(rows, [{ owner_user_id: first }]);
	assert.deepEqual(
		warn.mock.calls.map(({ arguments: logged }) => logged),
		[["Doc partner sweep failed:", "P0001"]],
	);
});
