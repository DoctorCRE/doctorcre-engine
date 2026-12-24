import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import { readCandidates } from "./candidates.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${randomUUID()}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) select id, 'joe', true from party;
		commit;`);
});
after(cleanup);

test("a deal that does not exist offers nobody", async () => {
	const seat = { deal_id: randomUUID(), service: "lender" } as const;
	assert.deepEqual(
		await nextPartnerRead(readerUrl, "joe", (tx) =>
			readCandidates(tx, seat, { people: [], firms: [] }),
		),
		{
			people: 0,
			known_firms: 0,
			uncertain: 0,
			shown: [],
			rest: [],
			check_first: [],
		},
	);
});
