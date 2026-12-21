import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { readNextDealPage } from "../deals/next-detail.ts";
import { readHomeUpdates } from "../home-inbox-reviews-updates.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { laneCFixture } from "./uploads.test-support.ts";

const postJson = (body: unknown) => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});

type PublishedBatch = {
	event: {
		notices: { topic: string; audience: unknown }[];
		phonePushDueAt?: number;
	};
};

async function addSecondPartnerAndNonPartner(db: pg.Client) {
	const secondPartner = randomUUID();
	const nonPartner = randomUUID();
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${secondPartner}', 'person', 'Example fellow partner'),
			('${nonPartner}', 'person', 'Example staff reader');
		insert into app_user (id, slug, is_account_partner) values
			('${secondPartner}', 'partner_b', true),
			('${nonPartner}', 'staff_reader', false);
		commit;
	`);
	return { secondPartner, nonPartner };
}

test("property reactions write tour_feedback Home cards and deal activity for both partners without phone push", async (t) => {
	const f = await laneCFixture(t);
	const { secondPartner, nonPartner } = await addSecondPartnerAndNonPartner(
		f.db,
	);
	await f.enablePush();

	const react = (body: unknown) =>
		f.client(
			`/deals/${f.deal}/properties/${f.property}/reaction`,
			postJson(body),
		);

	const saved = await react({
		reaction: "love",
		note: "  Great corner visibility\nand easy patient parking  ",
		tags: ["Parking", "Natural light"],
	});
	assert.equal(saved.status, 200);
	assert.deepEqual(await saved.json(), { reaction: "love" });
	await f.pending();

	const expectedSummary =
		"Loved Example property (Parking, Natural light) — Great corner visibility and easy patient parking";

	const updates = (
		await f.db.query<{
			user_id: string;
			kind: string;
			what: string;
			property_id: string | null;
		}>(
			`select user_id, kind, what, property_id
			from home_update where deal_id = $1 order by user_id`,
			[f.deal],
		)
	).rows;
	assert.equal(updates.length, 2);
	assert.deepEqual(
		updates.map(({ user_id }) => user_id).sort(),
		[f.owner, secondPartner].sort(),
	);
	assert.ok(!updates.some(({ user_id }) => user_id === nonPartner));
	for (const row of updates) {
		assert.equal(row.kind, "tour_feedback");
		assert.equal(row.what, expectedSummary);
		assert.equal(row.property_id, f.property);
	}

	const activities = (
		await f.db.query<{
			kind: string;
			from_party_id: string;
			summary: string;
			deal_id: string;
		}>(
			`select a.kind, a.from_party_id, a.summary, aa.deal_id
			from activity a join activity_about aa on aa.activity_id = a.id
			where aa.deal_id = $1`,
			[f.deal],
		)
	).rows;
	assert.deepEqual(activities, [
		{
			kind: "note",
			from_party_id: f.member,
			summary: expectedSummary,
			deal_id: f.deal,
		},
	]);

	// LIVE_DOOR emits to both partners' tabs and admits zero phone push events.
	const batches = f.notices as PublishedBatch[];
	assert.equal(batches.length, 1);
	const firstBatch = batches[0];
	assert.ok(firstBatch);
	assert.equal(firstBatch.event.phonePushDueAt, undefined);
	for (const partnerId of [f.owner, secondPartner]) {
		assert.ok(
			firstBatch.event.notices.some(
				({ topic, audience }) =>
					topic === "home_update" &&
					JSON.stringify(audience) ===
						JSON.stringify({ kind: "user_tabs", userId: partnerId }),
			),
			`expected live home_update notice for ${partnerId}`,
		);
	}
	assert.ok(
		firstBatch.event.notices.some(({ topic }) => topic === "activity"),
		"expected live activity notice",
	);
	assert.equal(
		(
			await f.db.query<{ count: number }>(
				"select count(*)::int as count from partner_push_event",
			)
		).rows[0]?.count,
		0,
	);

	// Identical repeat reaction is a no-op (no duplicate activity, home_update, or live notice).
	const repeat = await react({
		reaction: "love",
		note: "Great corner visibility\nand easy patient parking",
		tags: ["Parking", "Natural light"],
	});
	assert.equal(repeat.status, 200);
	await f.pending();
	assert.equal(
		(
			await f.db.query<{ count: number }>(
				"select count(*)::int as count from home_update where deal_id = $1",
				[f.deal],
			)
		).rows[0]?.count,
		2,
	);
	assert.equal(batches.length, 1);

	// Editing the reaction with a long note writes a bounded tour_feedback update for both partners.
	const longNote = `${"Tight turn into the garage ".repeat(20)}end`;
	const edited = await react({
		reaction: "pass",
		note: longNote,
		tags: [],
	});
	assert.equal(edited.status, 200);
	await f.pending();
	assert.equal(batches.length, 2);

	const latestUpdates = (
		await f.db.query<{ user_id: string; what: string }>(
			`select distinct on (user_id) user_id, what
			from home_update where deal_id = $1
			order by user_id, created_at desc, id desc`,
			[f.deal],
		)
	).rows;
	assert.equal(latestUpdates.length, 2);
	for (const row of latestUpdates) {
		assert.match(
			row.what,
			/^Passed Example property — Tight turn into the garage/,
		);
		assert.ok(row.what.length <= 400);
		assert.ok(row.what.endsWith("…"));
	}

	// Fallback to property address when name is null, with Maybe reaction.
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query("update property set name = null where id = $1", [
		f.property,
	]);
	await f.db.query("commit");
	const maybe = await react({ reaction: "maybe", note: null, tags: [] });
	assert.equal(maybe.status, 200);
	await f.pending();
	assert.equal(batches.length, 3);
	const fallbackRows = (
		await f.db.query<{ user_id: string; what: string }>(
			`select distinct on (user_id) user_id, what
			from home_update where deal_id = $1
			order by user_id, created_at desc, id desc`,
			[f.deal],
		)
	).rows;
	assert.deepEqual(
		fallbackRows.map(({ what }) => what),
		["Maybe 1 Example Way", "Maybe 1 Example Way"],
	);
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"update property set name = 'Example property' where id = $1",
		[f.property],
	);
	await f.db.query("commit");

	// Home inbox and deal detail read the written tour_feedback rows cleanly for both partners.
	for (const [slug, partnerId] of [
		["partner_a", f.owner],
		["partner_b", secondPartner],
	] as const) {
		const cards = await nextPartnerRead(f.connectionString, slug, (tx) =>
			readHomeUpdates(tx, partnerId, 20, "inbox"),
		);
		assert.equal(cards.length, 3);
		for (const card of cards) {
			assert.equal(card.kind, "tour_feedback");
			assert.equal(card.kind_label, "Tour feedback");
			assert.equal(card.tile, "inbox");
			assert.equal(card.primary_action, "Review feedback");
			assert.equal(
				card.title,
				"Tour feedback — Example property (Example deal)",
			);
			assert.equal(
				card.open_url,
				`/deals?deal=${f.deal}&property=${f.property}`,
			);
		}
		assert.ok(
			cards.some((card) => card.why?.includes("Loved Example property")),
		);

		const page = await nextPartnerRead(f.connectionString, slug, (tx) =>
			readNextDealPage(tx, f.deal, partnerId),
		);
		assert.ok(!("error" in page));
		const propertyEntry = page.properties.find(
			(item) => item.id === f.property,
		);
		assert.ok(propertyEntry);
		assert.ok(
			propertyEntry.tour_feedback?.includes(expectedSummary),
			`expected deal detail tour_feedback for ${slug}`,
		);
	}
});

test("tour confirmation, reschedule, note, and stop comments write tour_feedback for both partners without duplicate plain updates", async (t) => {
	const f = await laneCFixture(t);
	const { secondPartner, nonPartner } = await addSecondPartnerAndNonPartner(
		f.db,
	);
	await f.enablePush();

	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values ($1, $2, 2, '11:00')",
		[f.plan, f.property],
	);
	await f.db.query("commit");

	const published = await (
		await f.partner(
			`tours/${f.plan}/publish`,
			postJson({ time_zone: "America/Chicago" }),
		)
	).json<{ tour_revision_id: string }>();

	const respond = (body: Record<string, unknown>) =>
		f.client(
			`/deals/${f.deal}/tours/${f.plan}/response`,
			postJson({ tour_revision_id: published.tour_revision_id, ...body }),
		);

	// 1. Confirm with stop comments.
	const confirm = await respond({
		response: "confirmed",
		stop_notes: { "2": "  Meet at north entrance  ", "1": "Ready on time" },
	});
	assert.equal(confirm.status, 200);
	assert.deepEqual(await confirm.json(), { response: "confirmed" });
	await f.pending();

	const confirmedSummary =
		"Confirmed the tour — Stop 1: Ready on time; Stop 2: Meet at north entrance";

	const afterConfirm = (
		await f.db.query<{
			user_id: string;
			kind: string;
			what: string;
			property_id: string | null;
		}>(
			`select user_id, kind, what, property_id
			from home_update where deal_id = $1 order by user_id`,
			[f.deal],
		)
	).rows;
	assert.equal(afterConfirm.length, 2);
	assert.deepEqual(
		afterConfirm.map(({ user_id }) => user_id).sort(),
		[f.owner, secondPartner].sort(),
	);
	assert.ok(!afterConfirm.some(({ user_id }) => user_id === nonPartner));
	for (const row of afterConfirm) {
		assert.equal(row.kind, "tour_feedback");
		assert.equal(row.what, confirmedSummary);
		assert.equal(row.property_id, null);
	}

	// 2. Identical repeat confirm is a no-op.
	assert.equal(
		(
			await respond({
				response: "confirmed",
				stop_notes: { "1": "Ready on time", "2": "Meet at north entrance" },
			})
		).status,
		200,
	);
	await f.pending();
	const batches = f.notices as PublishedBatch[];
	assert.equal(batches.length, 1);

	// 3. Switch to needs_reschedule with note + stop comment -> writes ONLY tour_feedback (no plain 'update').
	const reschedule = await respond({
		response: "needs_reschedule",
		note: "Afternoon works better",
		stop_notes: { "1": "Move stop 1 after noon" },
	});
	assert.equal(reschedule.status, 200);
	assert.deepEqual(await reschedule.json(), { response: "needs_reschedule" });
	await f.pending();

	const rescheduleSummary =
		"Needs to reschedule the tour — Afternoon works better (Stop 1: Move stop 1 after noon)";

	const allUpdates = (
		await f.db.query<{ user_id: string; kind: string; what: string }>(
			"select user_id, kind, what from home_update where deal_id = $1",
			[f.deal],
		)
	).rows;
	assert.equal(
		allUpdates.filter(({ kind }) => kind === "update").length,
		0,
		"needs_reschedule must not write a duplicate plain update row",
	);
	assert.equal(
		allUpdates.filter(({ what }) => what === rescheduleSummary).length,
		2,
	);
	assert.equal(batches.length, 2);
	for (const batch of batches) {
		assert.equal(batch.event.phonePushDueAt, undefined);
		for (const partnerId of [f.owner, secondPartner]) {
			assert.ok(
				batch.event.notices.some(
					({ topic, audience }) =>
						topic === "home_update" &&
						JSON.stringify(audience) ===
							JSON.stringify({ kind: "user_tabs", userId: partnerId }),
				),
			);
		}
	}
	assert.equal(
		(
			await f.db.query<{ count: number }>(
				"select count(*)::int as count from partner_push_event",
			)
		).rows[0]?.count,
		0,
	);

	// Home inbox renders the tour response feedback cards cleanly for both partners.
	for (const [slug, partnerId] of [
		["partner_a", f.owner],
		["partner_b", secondPartner],
	] as const) {
		const cards = await nextPartnerRead(f.connectionString, slug, (tx) =>
			readHomeUpdates(tx, partnerId, 20, "inbox"),
		);
		assert.equal(cards.length, 2);
		assert.ok(
			cards.some(
				(card) =>
					card.kind === "tour_feedback" &&
					card.title === "Tour feedback — Example deal" &&
					card.open_url === `/deals?deal=${f.deal}` &&
					card.why?.includes(rescheduleSummary),
			),
			`expected reschedule tour_feedback card for ${slug}`,
		);
	}
});

test("client_portal role cannot directly insert into home_update or activity and preview stays read-only", async (t) => {
	const f = await laneCFixture(t);
	const portalUrl = new URL(f.connectionString);
	portalUrl.username = "engine_client_portal";
	portalUrl.password = "";
	const portalClient = new pg.Client(portalUrl.href);
	await portalClient.connect();
	try {
		await portalClient.query(
			"begin; set local role client_portal; set local search_path = next, pg_temp",
		);
		try {
			await portalClient.query("savepoint direct_home_update");
			await assert.rejects(
				portalClient.query(
					"insert into home_update (user_id, deal_id, kind, what) values ($1, $2, 'tour_feedback', 'Direct insert')",
					[f.owner, f.deal],
				),
				{ code: "42501" },
			);
			await portalClient.query("rollback to savepoint direct_home_update");

			await portalClient.query("savepoint direct_activity");
			await assert.rejects(
				portalClient.query(
					"insert into activity (kind, happened_at, summary) values ('note', now(), 'Direct insert')",
				),
				{ code: "42501" },
			);
			await portalClient.query("rollback to savepoint direct_activity");

			// Calling the RPCs with no matching portal.session returns zero rows and writes nothing.
			assert.equal(
				(
					await portalClient.query(
						"select * from portal_record_reaction($1, $2, $3, 'love', 'Hi', true, '{}'::text[], true)",
						["wrong-session", f.deal, f.property],
					)
				).rowCount,
				0,
			);
			assert.equal(
				(
					await portalClient.query(
						"select * from portal_record_tour_response($1, $2, 'confirmed', 'Hi', '{}'::jsonb)",
						["wrong-session", randomUUID()],
					)
				).rowCount,
				0,
			);
		} finally {
			await portalClient.query("rollback");
		}
	} finally {
		await portalClient.end();
	}

	// Preview routes remain 403 read-only for both reaction and tour response.
	const previewReaction = await f.client(
		`/preview/deals/${f.deal}/properties/${f.property}/reaction`,
		postJson({ reaction: "love" }),
	);
	assert.equal(previewReaction.status, 403);
	assert.deepEqual(await previewReaction.json(), {
		error: "preview_read_only",
	});

	const previewTour = await f.client(
		`/preview/deals/${f.deal}/tours/${f.plan}/response`,
		postJson({ tour_revision_id: randomUUID(), response: "confirmed" }),
	);
	assert.equal(previewTour.status, 403);
	assert.deepEqual(await previewTour.json(), { error: "preview_read_only" });

	assert.equal(
		(
			await f.db.query<{ count: number }>(
				"select count(*)::int as count from home_update where deal_id = $1",
				[f.deal],
			)
		).rows[0]?.count,
		0,
	);

	// Security definer execution privileges: only client_portal (not preview or engine_client_portal) can call the RPCs.
	const { rows: rpcGrants } = await f.db.query<{ proname: string }>(`
		select p.proname from pg_proc p
		where p.pronamespace = 'next'::regnamespace
			and p.proname in ('portal_record_reaction', 'portal_record_tour_response')
			and p.prosecdef and p.proconfig @> array['search_path=next, pg_temp']
			and has_function_privilege('client_portal', p.oid, 'EXECUTE')
			and not has_function_privilege('client_portal_preview', p.oid, 'EXECUTE')
			and not has_function_privilege('engine_client_portal', p.oid, 'EXECUTE')
		order by p.proname
	`);
	assert.deepEqual(
		rpcGrants.map(({ proname }) => proname),
		["portal_record_reaction", "portal_record_tour_response"],
	);
});

test("add-portal-tour-feedback.sql double-applies cleanly with zero catalog drift against client-portal.sql", async (t) => {
	const fresh = copyTest();
	const migrated = copyTest();
	await Promise.all([fresh.setup(), migrated.setup()]);
	t.after(async () => {
		await Promise.all([fresh.cleanup(), migrated.cleanup()]);
	});

	const snapshotCatalog = async (database: pg.Client) =>
		(
			await database.query(`
				select 'function' as kind, p.proname as name,
					jsonb_build_array(pg_get_functiondef(p.oid), p.proacl) as definition
				from pg_proc p
				where p.pronamespace = 'next'::regnamespace
					and p.proname in (
						'portal_clip_text',
						'portal_log_feedback',
						'portal_record_reaction',
						'portal_record_tour_response',
						'portal_tour_reschedule'
					)
				union all
				select 'trigger' as kind, t.tgname as name, to_jsonb(pg_get_triggerdef(t.oid)) as definition
				from pg_trigger t
				where t.tgrelid in ('portal_tour_response'::regclass, 'portal_property_reaction'::regclass)
					and not t.tgisinternal
				order by 1, 2, 3
			`)
		).rows;

	const expected = await snapshotCatalog(fresh.db);

	// Rewind migrated DB to the pre-migration state (old reschedule trigger, no new feedback RPCs).
	await migrated.db.query(`
		drop function if exists portal_record_reaction(text, uuid, uuid, text, text, boolean, text[], boolean);
		drop function if exists portal_record_tour_response(text, uuid, text, text, jsonb);
		drop function if exists portal_log_feedback(uuid, uuid, text, uuid);
		drop function if exists portal_clip_text(text, integer);
		create or replace function portal_tour_reschedule() returns trigger
		language plpgsql security definer set search_path = next, pg_temp as $$
		begin
			perform set_config('engine.user_id', '', true);
			perform set_config('engine.job', 'client_portal', true);
			insert into home_update (user_id, deal_id, what)
			select d.owner_user_id, d.id, 'A client needs to reschedule a tour'
			from portal_tour_revision r join tour_plan p on p.id = r.tour_plan_id join deal d on d.id = p.deal_id
			where r.id = new.tour_revision_id;
			return null;
		end $$;
		revoke execute on function portal_tour_reschedule() from public;
		create trigger portal_tour_reschedule_insert after insert on portal_tour_response
			for each row when (new.response = 'needs_reschedule') execute function portal_tour_reschedule();
		create trigger portal_tour_reschedule_update after update of response on portal_tour_response
			for each row when (new.response = 'needs_reschedule' and old.response <> new.response) execute function portal_tour_reschedule();
	`);

	const migration = await readSchema("add-portal-tour-feedback.sql");
	await migrated.db.query(migration);
	assert.deepEqual(await snapshotCatalog(migrated.db), expected);

	// Double-apply must be idempotent with zero drift.
	await migrated.db.query(migration);
	assert.deepEqual(await snapshotCatalog(migrated.db), expected);
});

test("the feedback grant migration converges to the fresh portal schema on each run", async (t) => {
	const { db, setup, cleanup } = copyTest();
	t.after(cleanup);
	await setup();

	const snapshotCatalog = async () =>
		(
			await db.query(`
				select 'table' as kind, c.relname as name, to_jsonb(c.relacl) as acl
				from pg_class c
				where c.oid in ('next.portal_property_reaction'::regclass, 'next.portal_tour_response'::regclass,
					'next.portal_message_seen'::regclass)
				union all
				select 'column', a.attrelid::regclass::text || '.' || a.attname, to_jsonb(a.attacl)
				from pg_attribute a
				where a.attrelid in ('next.portal_property_reaction'::regclass, 'next.portal_tour_response'::regclass,
					'next.portal_message_seen'::regclass) and cardinality(a.attacl) > 0
				union all
				select 'policy', tablename || '.' || policyname, to_jsonb(p)
				from pg_policies p where schemaname = 'next'
					and tablename in ('portal_property_reaction', 'portal_tour_response', 'portal_message_seen')
				union all
				select 'function', p.proname, jsonb_build_array(pg_get_functiondef(p.oid), p.proacl)
				from pg_proc p where p.pronamespace = 'next'::regnamespace
					and p.proname in ('portal_record_reaction', 'portal_record_tour_response')
				order by 1, 2
			`)
		).rows;

	await db.query("set search_path = public");
	const expected = await snapshotCatalog();
	await db.query(`
		grant insert (deal_id, property_id, party_id, reaction, note, tags) on next.portal_property_reaction to client_portal;
		grant update (reaction, note, tags, updated_at) on next.portal_property_reaction to client_portal;
		grant insert on next.portal_tour_response to client_portal;
		grant update (response, note, stop_notes) on next.portal_tour_response to client_portal;
		create policy portal_reaction_insert on next.portal_property_reaction for insert to client_portal
			with check (party_id = next.portal_session_party() and next.portal_can_write(deal_id)
				and next.portal_is_released(deal_id, 'property', property_id) and legacy_provenance is null);
		create policy portal_reaction_update on next.portal_property_reaction for update to client_portal
			using (party_id = next.portal_session_party() and next.portal_can_write(deal_id))
			with check (party_id = next.portal_session_party() and next.portal_can_write(deal_id));
		create policy portal_tour_response_insert on next.portal_tour_response for insert to client_portal
			with check (party_id = next.portal_session_party() and next.portal_tour_allowed(tour_revision_id, true));
		create policy portal_tour_response_update on next.portal_tour_response for update to client_portal
			using (party_id = next.portal_session_party() and next.portal_tour_allowed(tour_revision_id, true))
			with check (party_id = next.portal_session_party() and next.portal_tour_allowed(tour_revision_id, true));
	`);
	assert.notDeepEqual(await snapshotCatalog(), expected);

	const migration = await readSchema(
		"revoke-portal-feedback-direct-grants.sql",
	);
	for (const run of [1, 2]) {
		await db.query(migration);
		await db.query("set search_path = public");
		assert.deepEqual(await snapshotCatalog(), expected, `after run ${run}`);
	}
});
