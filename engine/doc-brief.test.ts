import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { buildDailyDocBriefs } from "./doc-brief.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { partnerApp } from "./worker.ts";

test("the daily Doc brief and refresh keep partner scope and keep the healthy sources", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const at = new Date("2026-12-16T11:30:00Z");
	t.mock.timers.enable({ apis: ["Date"], now: at.getTime() });
	const origin = "https://app.example.test";
	const secret = randomBytes(32).toString("hex");
	const owner = randomUUID();
	const teammate = randomUUID();
	const firstDeal = randomUUID();
	const secondDeal = randomUUID();
	const paidDeal = randomUUID();
	const firstEvent = randomUUID();
	const secondEvent = randomUUID();
	const firstWork = randomUUID();
	const secondWork = randomUUID();
	const pastDue = randomUUID();

	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example First'), ('${teammate}', 'person', 'Example Second');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${teammate}', 'dell', true);
		insert into deal (id, name, owner_user_id) values
			('${firstDeal}', 'Example First Deal', '${owner}'),
			('${secondDeal}', 'Example Second Deal', '${teammate}'),
			('${paidDeal}', 'Example Invoiced Deal', '${owner}');
		insert into commission (deal_id) values ('${paidDeal}');
		insert into commission_payment (id, deal_id, amount, invoiced_on, due_on) values
			('${pastDue}', '${paidDeal}', 100, '2026-12-01', '2026-12-15');
		insert into critical_date (deal_id, kind, due_on, source) values
			('${firstDeal}', 'other', '2026-12-25', 'Example date'),
			('${firstDeal}', 'other', '2027-02-01', 'Example later date');
		set local engine.job = ''; set local engine.user_id = '${owner}';
		update critical_date set status = 'open' where deal_id = '${firstDeal}';
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version) values
			('${firstEvent}', 'example-first', 'date_ahead', '${owner}', 'deal', '${firstDeal}', '1'),
			('${secondEvent}', 'example-second', 'deal_quiet', '${teammate}', 'deal', '${secondDeal}', '1');
		insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents,
			state, title, why_now, finished_at, decided_at, decided_by_user_id, reject_reason) values
			('${firstWork}', '${firstEvent}', '${owner}', 60, 5,
				'rejected', 'Example first work', 'Example date', now(), now(), '${owner}', 'too_early'),
			('${secondWork}', '${secondEvent}', '${teammate}', 60, 5,
				'ready', 'Example second work', 'Example review', now(), null, null, null);
	`);

	const env = {
		DATABASE_WRITER: { connectionString },
		PARTNER_AUTH_DATABASE: { connectionString },
		PARTNER_APP_ORIGIN: origin,
		PARTNER_AUTH_SECRET: secret,
	};
	const session = async (slug: string, partner: string) => {
		await db.query(
			`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ($1, $2, 'Example Partner', $1 || '@example.test', true, now(), now());
			`.trim(),
			[slug, partner],
		);
		await db.query(
			`insert into doctorcre_auth.account ("id", "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ($1, $1, 'google', $1, now(), now())`,
			[slug],
		);
		const { id, token } = await withPartnerAuth(
			{ appOrigin: origin, connectionString, secret },
			async ({ auth }) =>
				(await auth.$context).internalAdapter.createSession(slug),
		);
		const {
			rows: [stored],
		} = await db.query<{ csrfToken: string }>(
			'select "csrfToken" from doctorcre_auth.session where id = $1',
			[id],
		);
		assert.ok(stored);
		const signature = createHmac("sha256", secret)
			.update(token)
			.digest("base64");
		return {
			Cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
			Origin: origin,
			"Sec-Fetch-Site": "same-origin",
			"x-carr-csrf": stored.csrfToken,
		};
	};
	const first = await session("joe", owner);
	const second = await session("dell", teammate);
	const route = `${origin}/api/engine/doc/brief`;
	assert.equal((await partnerApp.request(route, {}, env)).status, 401);
	const request = async (
		headers: HeadersInit,
		refresh = false,
		requestedOwner?: string,
	) => {
		const url = new URL(refresh ? `${route}/refresh` : route);
		if (requestedOwner) url.searchParams.set("owner_user_id", requestedOwner);
		const response = await partnerApp.request(
			url.href,
			{ headers, method: refresh ? "POST" : "GET" },
			env,
		);
		assert.equal(response.status, 200, await response.clone().text());
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		return (
			await response.json<{
				brief: {
					id: string;
					on_date: string;
					body: Record<string, unknown>;
					sources: {
						section: string;
						records: { kind: string; id: string }[];
					}[];
				} | null;
			}>()
		).brief;
	};
	assert.equal(await request(first), null);
	await buildDailyDocBriefs(connectionString, at);
	const initial = await request(first, false, teammate);
	const other = await request(second);
	assert.ok(initial && other);
	assert.equal(initial.on_date, "2026-12-16");
	assert.deepEqual(initial.body.open_deals_by_phase, [
		{ phase: "unassigned", count: 1 },
	]);
	assert.equal(initial.body.upcoming_confirmed_dates, 1);
	assert.equal(initial.body.open_deals_without_next_step, 1);
	assert.equal(initial.body.past_due_invoices, 1);
	assert.equal(initial.body.weekly_opportunities, 0);
	assert.equal(initial.body.undecided_work, 0);
	assert.deepEqual(initial.body.recent_rejections, ["too_early"]);
	assert.equal(other.body.undecided_work, 1);
	assert.deepEqual(other.body.recent_rejections, []);
	assert.deepEqual(
		initial.sources.find(({ section }) => section === "past_due_invoices")
			?.records,
		[{ kind: "commission_payment", id: pastDue }],
	);
	assert.ok(!JSON.stringify(initial.sources).includes(secondDeal));
	assert.ok(!JSON.stringify(initial.sources).includes(secondWork));

	await db.query(
		"alter table critical_date rename to fixture_unavailable_dates",
	);
	await buildDailyDocBriefs(connectionString, at);
	assert.deepEqual(await request(first), initial);
	const refreshed = await request(first, true, teammate);
	assert.ok(refreshed);
	assert.equal(refreshed.id, initial.id);
	assert.deepEqual(refreshed.body, {
		...initial.body,
		upcoming_confirmed_dates: "unavailable",
	});
	assert.deepEqual(await request(second), other);
	const { rows } = await db.query(
		"select octet_length(body::text) <= 6144 as fits from doc_brief",
	);
	assert.deepEqual(rows, [{ fits: true }, { fits: true }]);
});
