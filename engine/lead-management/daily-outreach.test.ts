import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import {
	leadCampaignRostersSchema,
	leadDailyOutreachSchema,
} from "../../shared/lead-management.ts";
import type {
	LeadCampaignRosters,
	LeadDailyOutreach,
} from "../../shared/lead-management-wire.ts";
import {
	claimRewrite,
	draftRewriteRoutes,
	finishRewrite,
} from "../doc-draft-rewrites.ts";
import { nextTransaction } from "../next-connection.ts";
import { jobStamp, type NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import { copyTest } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";
import { balancedPicks } from "./daily-outreach.ts";
import { leadManagementJobs } from "./jobs.ts";
import { validateOutreachDraft } from "./outreach-text.ts";

const owner = "00000000-0000-4000-8000-000000000101";
const other = "00000000-0000-4000-8000-000000000102";
const dnc = "00000000-0000-4000-8000-000000000105";
const worked = "00000000-0000-4000-8000-000000000106";
const api = "/api/engine/lead-management";
// Tuesday 7:00 AM Central, before the morning send window opens.
const tuesday = Date.parse("2026-12-15T13:00:00Z");
const DAY = 24 * 60 * 60_000;

const candidateId = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

type Prospect = {
	n: number;
	name: string;
	play: string;
	vertical?: string;
	email: string;
	check?: "verified" | "mx_ok" | "role_address";
	city?: boolean;
	practice?: boolean;
	signals?: number;
};

const prospects: Prospect[] = [
	{
		n: 301,
		name: "Avery Dental",
		play: "associate",
		email: "avery@example.test",
		check: "verified",
		city: true,
		practice: true,
		signals: 2,
	},
	{
		n: 302,
		name: "Blair Dental",
		play: "associate",
		email: "blair@example.test",
		check: "mx_ok",
		city: true,
	},
	{
		n: 303,
		name: "Casey Dental",
		play: "associate",
		email: "casey@example.test",
		check: "mx_ok",
		city: true,
	},
	{
		n: 304,
		name: "Devon Dental",
		play: "associate",
		email: "devon@example.test",
		check: "mx_ok",
	},
	{
		n: 305,
		name: "Emery Medical",
		play: "associate",
		vertical: "medical",
		email: "emery@example.test",
		check: "mx_ok",
		city: true,
	},
	{
		n: 306,
		name: "Finley Transition",
		play: "transition",
		email: "finley@example.test",
		check: "verified",
		city: true,
	},
	{
		n: 307,
		name: "Gray Startup",
		play: "startup",
		email: "gray@example.test",
		check: "mx_ok",
		city: true,
	},
	{
		n: 308,
		name: "Harper Expansion",
		play: "expansion",
		email: "shared@example.test",
		check: "verified",
		city: true,
	},
	{
		n: 309,
		name: "Indy Expansion",
		play: "expansion",
		email: "shared@example.test",
		check: "verified",
		city: true,
	},
	{
		n: 310,
		name: "Held Prospect",
		play: "associate",
		email: "dnc@example.test",
		check: "verified",
		city: true,
		practice: true,
	},
	{
		n: 311,
		name: "Known Party",
		play: "associate",
		email: "worked@example.test",
		check: "verified",
		city: true,
		practice: true,
	},
	{
		n: 312,
		name: "Already Enrolled",
		play: "associate",
		email: "enrolled@example.test",
		check: "verified",
		city: true,
		practice: true,
	},
	{
		n: 313,
		name: "Shared Mailbox",
		play: "associate",
		email: "office@example.test",
		check: "role_address",
		city: true,
		practice: true,
	},
	{
		n: 314,
		name: "Unchecked Prospect",
		play: "associate",
		email: "unchecked@example.test",
		city: true,
		practice: true,
	},
	{
		n: 315,
		name: "Moving Prospect",
		play: "relocating",
		email: "moving@example.test",
		check: "verified",
		city: true,
		practice: true,
	},
];

async function setup(t: TestContext) {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	const row = (p: Prospect) =>
		JSON.stringify({
			play: p.play,
			vertical: p.vertical ?? "dental",
			email: p.email,
			...(p.city && { city: "Example City" }),
			...(p.practice && { practice_name: `${p.name} Studio` }),
		});
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into party (id, name, kind) values
			('${owner}', 'Example Partner', 'person'), ('${other}', 'Example Colleague', 'person'),
			('${dnc}', 'Example Opt-out', 'person'), ('${worked}', 'Example Worked', 'person');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'example_partner', true), ('${other}', 'example_colleague', true);
		insert into party_email (party_id, address, label, is_primary) values
			('${dnc}', 'dnc@example.test', 'work', true), ('${worked}', 'worked@example.test', 'work', true);
		insert into do_not_contact (party_id, reason) values ('${dnc}', 'Example opt-out');
		insert into candidate (id, source, source_key, source_row, name, qualification) values
		${prospects.map((p) => `('${candidateId(p.n)}', 'nppes-weekly', '${p.n}', '${row(p)}', '${p.name}', 'Example')`).join(",\n")};
		insert into candidate_email_check (email, status, provider, checked_at)
		select distinct email, status, case status when 'verified' then 'millionverifier' else 'local-mx' end, now()
		from (values ${prospects.flatMap((p) => (p.check ? [`('${p.email}', '${p.check}')`] : [])).join(", ")}) v(email, status);
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary)
		select '${candidateId(301)}', 'nppes-weekly', 'example_signal', date '2026-12-01' + n, 'Example signal'
		from generate_series(1, 2) n;
		set engine.job = 'lead_outreach';
		insert into lead_sequence_enrollment (sequence_id, candidate_id, owner_user_id, recipient_email, status,
			approved_by_user_id, approved_at, batch_id)
		select id, '${candidateId(312)}', '${other}', 'enrolled@example.test', 'completed', '${other}', now(), gen_random_uuid()
		from lead_sequence where slug = 'dental-opto-associates';
	`);
	t.mock.timers.enable({ apis: ["Date"], now: tuesday });
	const router = new Hono<NextSaveEnv>();
	router.use("/api/*", async (c, next) => {
		const slug = c.req.header("Example-Partner");
		if (slug) c.set("partner", { slug, display: slug });
		await next();
	});
	router.route("/", partnerApi);
	router.route("/api/engine/doc", draftRewriteRoutes);
	router.use("/jobs/*", jobStamp);
	router.route("/jobs", leadManagementJobs);
	const binding = { connectionString: database.connectionString };
	const env = {
		DATABASE: binding,
		DATABASE_WRITER: binding,
	};
	const send = (
		path: string,
		headers: Record<string, string>,
		body?: unknown,
	) =>
		router.request(
			path,
			body === undefined
				? { headers }
				: {
						method: "POST",
						headers: { ...headers, "Content-Type": "application/json" },
						body: JSON.stringify(body),
					},
			env,
		);
	const partner = (path: string, body?: unknown) =>
		send(api + path, { "Example-Partner": "example_partner" }, body);
	const job = (path: string, body: unknown, as = "lead_outreach") =>
		send(
			`/jobs${path}`,
			{ "Engine-Job": as, "Engine-For-User": "example_partner" },
			body,
		);
	const daily = async (response: Response | Promise<Response>) =>
		leadDailyOutreachSchema.parse(await expectJson(await response));
	const colleague = (path: string, body?: unknown) =>
		send(api + path, { "Example-Partner": "example_colleague" }, body);
	const rewrite = (path: string, body?: unknown, slug = "example_partner") =>
		send(
			`/api/engine/doc/draft-rewrites${path}`,
			{ "Example-Partner": slug },
			body,
		);
	return { ...database, partner, colleague, job, daily, rewrite };
}

async function expectJson(response: Response, status = 200): Promise<unknown> {
	assert.equal(response.status, status, await response.clone().text());
	return response.json();
}

const names = (batch: LeadDailyOutreach) =>
	batch.drafts.map(({ name }) => name).sort();

test("local outreach resolves only the signed-in partner's unique work CC", async (t) => {
	const { partner, colleague, db } = await setup(t);
	const route = "/outreach/partner-cc";
	assert.deepEqual(await expectJson(await partner(route)), { cc: null });
	await db.query(
		`
		insert into party_email (party_id, address, label, is_primary) values
			($1, 'sender@example.test', 'work', true),
			($2, 'partner+copy@example.test', 'work', true)
	`,
		[owner, other],
	);
	assert.deepEqual(await expectJson(await partner(route)), {
		cc: "partner+copy@example.test",
	});
	assert.deepEqual(await expectJson(await colleague(route)), {
		cc: "sender@example.test",
	});
});

test("the daily batch drafts the likeliest prospects once, one campaign at a time, clear of every safety rail", async (t) => {
	const { partner, daily, db } = await setup(t);
	await expectJson(await partner("/outreach/control", { allow_mx_only: true }));
	const enrollments = async () =>
		Number(
			(await db.query("select count(*) from lead_sequence_enrollment")).rows[0]
				?.count,
		);

	const unprepared = await daily(partner("/outreach/daily-batch"));
	assert.equal(unprepared.state, "unprepared");
	assert.deepEqual(unprepared.drafts, []);
	assert.equal(await enrollments(), 1, "a read never drafts");

	const ready = await daily(partner("/outreach/daily-batch/prepare", {}));
	assert.equal(ready.state, "ready");
	assert.equal(ready.date, "2026-12-15");
	assert.deepEqual(names(ready), [
		"Avery Dental",
		"Emery Medical",
		"Finley Transition",
		"Gray Startup",
		"Moving Prospect",
	]);
	const avery = ready.drafts.find(({ name }) => name === "Avery Dental");
	assert.equal(avery?.sequence_name, "Dental and Optometry Associates");
	assert.equal(
		avery?.reason,
		"Associate planning a first office · verified email · practice on file",
	);
	assert.equal(avery?.city, "Example City");
	assert.equal(avery?.profile_id, candidateId(301));
	assert.deepEqual(
		avery?.touches.map(({ step_order }) => step_order),
		[1, 2, 3],
	);
	const averyIntro = avery?.touches[0]?.body ?? "";
	assert.match(averyIntro, /^Confidential\n\nAvery,\n\n/);
	assert.match(
		averyIntro,
		/\.\n\nIf you prefer no further emails, reply and I will close the loop\.$/,
	);
	assert.doesNotMatch(averyIntro, /\*|Best regards|Example Partner/);
	assert.equal(
		ready.drafts.find(({ name }) => name === "Emery Medical")?.sequence_name,
		"Medical and APRN Associates",
	);
	assert.deepEqual(
		await daily(partner("/outreach/daily-batch/prepare", {})),
		ready,
	);
	assert.deepEqual(await daily(partner("/outreach/daily-batch")), ready);
	assert.equal(await enrollments(), 6);

	const finley = ready.drafts.find(({ name }) => name === "Finley Transition");
	assert.ok(finley);
	const skipped = await daily(
		partner("/outreach/daily-batch/skip", {
			enrollment_id: finley.enrollment_id,
		}),
	);
	assert.equal(skipped.drafts.length, 4);
	assert.deepEqual(
		(
			await db.query(
				"select signal,source_action_id from doc_preference_signal",
			)
		).rows,
		[
			{
				signal: "daily_skip",
				source_action_id: `daily_skip/${finley.enrollment_id}`,
			},
		],
	);
	assert.notEqual(skipped.preview_fingerprint, ready.preview_fingerprint);
	await expectJson(
		await partner("/outreach/daily-batch/skip", {
			enrollment_id: finley.enrollment_id,
		}),
		404,
	);
	assert.deepEqual(
		await expectJson(
			await partner("/outreach/daily-batch/approve", {
				preview_fingerprint: ready.preview_fingerprint,
			}),
			409,
		),
		{ error: "batch_preview_changed" },
	);
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner("/outreach/daily-batch/approve", {
				preview_fingerprint: skipped.preview_fingerprint,
			}),
		),
		{ approved: 4, sends_queued: 12, excluded: [] },
	);
	const { rows: queued } = await db.query<{ body: string }>(`
		select s.body from lead_outreach_send s
		join lead_sequence_enrollment e on e.id = s.enrollment_id
		where e.candidate_id = '${candidateId(301)}' and s.step_order = 1
	`);
	assert.deepEqual(queued, [{ body: averyIntro }]);
	const { rows: firstTouches } = await db.query<{ local: string }>(`
		select to_char(scheduled_for at time zone 'America/Chicago', 'YYYY-MM-DD HH24:MI') as local
		from lead_outreach_send where step_order = 1 order by scheduled_for
	`);
	assert.equal(firstTouches.length, 4);
	const minutes = firstTouches.map(({ local }) => {
		assert.equal(local.slice(0, 10), "2026-12-15");
		return Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
	});
	for (const [index, minute] of minutes.entries()) {
		assert.ok(
			(minute >= 465 && minute <= 675) || (minute >= 810 && minute <= 1260),
		);
		const previous = minutes[index - 1];
		if (previous !== undefined) assert.ok(minute - previous >= 22);
	}
	const settled = await daily(partner("/outreach/daily-batch"));
	assert.equal(settled.state, "settled");
	assert.equal(settled.approved, 4);
	assert.deepEqual(
		await daily(partner("/outreach/daily-batch/prepare", {})),
		settled,
	);

	t.mock.timers.setTime(tuesday + DAY);
	await expectJson(await partner("/outreach/control", { daily_cap: 15 }));
	assert.deepEqual(
		names(await daily(partner("/outreach/daily-batch/prepare", {}))),
		["Blair Dental", "Casey Dental", "Devon Dental", "Harper Expansion"],
	);
});

test("a partner's saved Touch 1 wording replaces the draft, changes the fingerprint and is what approval queues", async (t) => {
	const { partner, colleague, daily, db } = await setup(t);
	await expectJson(await partner("/outreach/control", { allow_mx_only: true }));
	const ready = await daily(partner("/outreach/daily-batch/prepare", {}));
	const avery = ready.drafts.find(({ name }) => name === "Avery Dental");
	const finley = ready.drafts.find(({ name }) => name === "Finley Transition");
	assert.ok(avery && finley);
	const subject = "A suite near Example City";
	const body =
		"Avery,\n\nA *suite* just opened near you.\n\nBest regards,\nExample Partner";
	const editDraft = (patch: Record<string, unknown>) =>
		partner("/outreach/daily-batch/edit", {
			enrollment_id: avery.enrollment_id,
			subject,
			body,
			...patch,
		});

	for (const invalid of [
		{ subject: "  " },
		{ body: "\n " },
		{ subject: "Two\nlines" },
		{ enrollment_id: "not-a-uuid" },
		{ step_order: 2 },
	])
		await expectJson(await editDraft(invalid), 400);
	await expectJson(
		await colleague("/outreach/daily-batch/edit", {
			enrollment_id: avery.enrollment_id,
			subject,
			body,
		}),
		404,
	);

	const edited = await daily(
		editDraft({ subject: `  ${subject} `, body: `${body}\n` }),
	);
	const saved = edited.drafts.find(({ name }) => name === "Avery Dental");
	assert.deepEqual(
		saved?.touches.map(({ step_order, subject, body }) => [
			step_order,
			subject,
			body,
		]),
		[
			[1, subject, body],
			...avery.touches
				.slice(1)
				.map(({ step_order, subject, body }) => [step_order, subject, body]),
		],
		"only Touch 1 takes the partner's wording, exactly as typed",
	);
	assert.notEqual(edited.preview_fingerprint, ready.preview_fingerprint);
	assert.deepEqual(
		await daily(partner("/outreach/daily-batch")),
		edited,
		"the saved wording survives a reload",
	);

	await daily(
		partner("/outreach/daily-batch/skip", {
			enrollment_id: finley.enrollment_id,
		}),
	);
	await expectJson(
		await partner("/outreach/daily-batch/edit", {
			enrollment_id: finley.enrollment_id,
			subject,
			body,
		}),
		404,
	);
	const current = await daily(partner("/outreach/daily-batch"));
	assert.deepEqual(
		await expectJson(
			await partner("/outreach/daily-batch/approve", {
				preview_fingerprint: ready.preview_fingerprint,
			}),
			409,
		),
		{ error: "batch_preview_changed" },
	);
	assert.partialDeepStrictEqual(
		await expectJson(
			await partner("/outreach/daily-batch/approve", {
				preview_fingerprint: current.preview_fingerprint,
			}),
		),
		{ approved: 4, sends_queued: 12, excluded: [] },
	);
	const { rows: queued } = await db.query(`
		select s.step_order, s.subject, s.body from lead_outreach_send s
		where s.enrollment_id = '${avery.enrollment_id}' order by s.step_order
	`);
	assert.deepEqual(
		queued,
		saved?.touches.map(({ step_order, subject, body }) => ({
			step_order,
			subject,
			body,
		})),
	);
	await expectJson(await editDraft({}), 404);
});

for (const scenario of [
	"guarded edit",
	"legacy middle edit",
	"audit ID rollover",
]) {
	test(`restoring saved outreach wording needs a fresh approval (${scenario})`, async (t) => {
		const { partner, daily, db } = await setup(t);
		const route = "/outreach/daily-batch";
		const ready = await daily(partner(`${route}/prepare`, {}));
		const enrollment_id = ready.drafts[0]?.enrollment_id;
		assert.ok(enrollment_id && ready.preview_fingerprint);
		const wording = {
			subject: "Example subject A",
			body: "Example wording A.",
		};
		const intent = (preview_fingerprint: string | null) => ({
			enrollment_id,
			idempotency_key: crypto.randomUUID(),
			preview_fingerprint,
			...wording,
		});
		const edit = (body: unknown) => partner(`${route}/edit`, body);
		const approve = (preview_fingerprint: string | null) =>
			partner(`${route}/approve`, { preview_fingerprint });

		await expectJson(
			await edit({
				enrollment_id,
				...wording,
				idempotency_key: crypto.randomUUID(),
			}),
			400,
		);
		await expectJson(
			await edit({
				enrollment_id,
				...wording,
				preview_fingerprint: ready.preview_fingerprint,
			}),
			400,
		);
		if (scenario === "audit ID rollover") {
			await db.query(
				"select setval(pg_get_serial_sequence('next.change', 'id'), 99999999, false)",
			);
		}
		const attributed = {
			...intent(ready.preview_fingerprint),
			rewrite_id: null,
		};
		const first = await daily(edit(attributed));
		await daily(edit(attributed));
		await expectJson(
			await edit({ ...attributed, rewrite_id: crypto.randomUUID() }),
			409,
		);
		assert.deepEqual(
			(
				await db.query(
					`select signal,source_action_id='daily/'||$1||'/'||c.id as exact from doc_preference_signal cross join change c where c.table_name='lead_outreach_draft_edit'`,
					[enrollment_id],
				)
			).rows,
			[{ signal: "shorter_drafts_for", exact: true }],
		);
		const middle = await daily(
			edit({
				...(scenario === "legacy middle edit"
					? { enrollment_id, ...wording }
					: intent(first.preview_fingerprint)),
				body: "Example wording B.",
			}),
		);
		const restore = intent(middle.preview_fingerprint);
		const last = await daily(edit(restore));
		assert.deepEqual(
			await expectJson(await approve(first.preview_fingerprint), 409),
			{ error: "batch_preview_changed" },
		);
		assert.equal(
			new Set([
				first.preview_fingerprint,
				middle.preview_fingerprint,
				last.preview_fingerprint,
			]).size,
			3,
		);
		assert.deepEqual(last.drafts, first.drafts);
		assert.deepEqual(await daily(edit(restore)), last);
		assert.deepEqual(await daily(partner(route)), last);
		assert.equal(
			(
				await db.query(
					"select from change where table_name = 'lead_outreach_draft_edit' and record = jsonb_build_object('enrollment_id', $1::uuid, 'step_order', 1)",
					[enrollment_id],
				)
			).rowCount,
			3,
		);
		await expectJson(await edit({ ...restore, body: "Changed intent." }), 409);
		const staleEdit = await edit(intent(first.preview_fingerprint));
		assert.equal(staleEdit.status, 409);
		assert.partialDeepStrictEqual(await staleEdit.json(), {
			error: "batch_preview_changed",
		});
		assert.equal(
			(
				await db.query(
					"select from lead_sequence_enrollment where owner_user_id = $1 and approved_at is not null",
					[owner],
				)
			).rowCount,
			0,
		);
		assert.equal(
			(await db.query("select from lead_outreach_send")).rowCount,
			0,
		);

		await expectJson(await approve(last.preview_fingerprint));
		assert.deepEqual(
			(
				await db.query(
					"select subject, body from lead_outreach_send where enrollment_id = $1 and step_order = 1",
					[enrollment_id],
				)
			).rows,
			[wording],
		);
		assert.equal((await daily(edit(restore))).state, "settled");
	});
}

for (const transition of [
	"restore wording",
	"skip",
	"hold",
	"next Central day",
] as const) {
	test(`daily rewrites lose authorization after ${transition}`, async (t) => {
		const { partner, daily, db, rewrite, connectionString } = await setup(t);
		const route = "/outreach/daily-batch";
		const ready = await daily(partner(`${route}/prepare`, {}));
		const enrollment_id = ready.drafts[0]?.enrollment_id;
		assert.ok(enrollment_id);
		const wording = { subject: "Example subject", body: "Example wording." };
		const save = (body: string) =>
			daily(partner(`${route}/edit`, { enrollment_id, ...wording, body }));
		const first = await save(wording.body);
		const request = {
			idempotency_key: crypto.randomUUID(),
			target: {
				kind: "daily",
				enrollment_id,
				preview_fingerprint: first.preview_fingerprint,
			},
			instruction: "Please shorten.",
			...wording,
		};
		const path = `/${request.idempotency_key}`;
		const onMac = <Result>(
			run: Parameters<typeof nextTransaction<Result>>[2],
		) =>
			nextTransaction(connectionString, "save", async (tx) => {
				await stampNextSave(tx, { user: "example_partner" });
				return run(tx);
			});
		await expectJson(await rewrite("", request, "example_colleague"), 404);
		await expectJson(await rewrite("", request), 202);
		const answeredId = crypto.randomUUID();
		await expectJson(
			await rewrite("", { ...request, idempotency_key: answeredId }),
			202,
		);
		const claim = (id: string) =>
			onMac((tx) =>
				claimRewrite(
					tx,
					id,
					{ provider: "claude", model: null, effort: null },
					connectionString,
				),
			);
		const complete = (claim: string) =>
			onMac((tx) =>
				finishRewrite(
					tx,
					owner,
					claim,
					{ kind: "answered", result: wording },
					connectionString,
				),
			);
		const answered = await claim(answeredId);
		assert.ok(answered);
		assert.equal(await complete(answered.claim_id), 204);
		assert.deepEqual(await expectJson(await rewrite(`/${answeredId}`)), {
			state: "answered",
			...wording,
		});
		const job = await claim(request.idempotency_key);
		assert.ok(job);
		switch (transition) {
			case "restore wording":
				await save("Different wording.");
				await save(wording.body);
				break;
			case "skip":
				await daily(partner(`${route}/skip`, { enrollment_id }));
				break;
			case "hold":
				await db.query(
					`
					insert into party_email (party_id, address, label, is_primary)
					select $1, recipient_email, 'work', false from lead_sequence_enrollment where id = $2
				`,
					[dnc, enrollment_id],
				);
				break;
			case "next Central day":
				t.mock.timers.setTime(tuesday + DAY);
				break;
		}
		assert.equal(await complete(job.claim_id), 404);
		const status =
			transition === "skip" || transition === "next Central day" ? 404 : 409;
		await expectJson(await rewrite(path), status);
		await expectJson(await rewrite(`/${answeredId}`), status);
		await expectJson(await rewrite("", request), status);
		await expectJson(
			await rewrite("", { ...request, idempotency_key: crypto.randomUUID() }),
			status,
		);
	});
}

test("a paused partner, a weekend and the daily cap bound the daily batch", async (t) => {
	const { partner, job, daily, db } = await setup(t);
	await expectJson(await partner("/outreach/control", { paused: true }));
	assert.equal(
		(await daily(partner("/outreach/daily-batch/prepare", {}))).state,
		"paused",
	);
	await expectJson(
		await partner("/outreach/control", { paused: false, daily_cap: 2 }),
	);
	t.mock.timers.setTime(tuesday + 4 * DAY);
	assert.equal(
		(await daily(partner("/outreach/daily-batch"))).state,
		"settled",
	);
	assert.equal(
		(await daily(partner("/outreach/daily-batch/prepare", {}))).drafts.length,
		0,
	);

	t.mock.timers.setTime(tuesday);
	await expectJson(
		await job("/lead-outreach/daily-batch", {}, "lead_radar"),
		403,
	);
	const drafted = leadDailyOutreachSchema.parse(
		await expectJson(await job("/lead-outreach/daily-batch", {})),
	);
	assert.deepEqual(names(drafted), ["Avery Dental", "Moving Prospect"]);
	const { rows } = await db.query(
		"select distinct changed_by_job, changed_for_user_id from lead_sequence_enrollment where owner_user_id = $1",
		[owner],
	);
	assert.deepEqual(rows, [
		{ changed_by_job: "lead_outreach", changed_for_user_id: owner },
	]);
});

test("campaign rosters show each enrolled person's touch and the campaign counts", async (t) => {
	const { partner, job, daily, db } = await setup(t);
	await expectJson(await partner("/outreach/control", { allow_mx_only: true }));
	const batch = await daily(partner("/outreach/daily-batch/prepare", {}));
	await expectJson(
		await partner("/outreach/daily-batch/approve", {
			preview_fingerprint: batch.preview_fingerprint,
		}),
	);
	const {
		rows: [first],
	} = await db.query<{ id: string; body_sha256: string }>(`
		select s.id, s.body_sha256 from lead_outreach_send s
		join lead_sequence_enrollment e on e.id = s.enrollment_id
		where e.candidate_id = '${candidateId(301)}' and s.step_order = 1
	`);
	assert.ok(first);
	await expectJson(
		await job(`/lead-outreach/sends/${first.id}/receipt`, {
			status: "sent",
			sent_item_id: "example-sent-item",
			sent_at: "2026-12-15T14:00:00Z",
			body_sha256: first.body_sha256,
		}),
	);
	await db.query(`
		set engine.job = 'lead_outreach';
		update lead_sequence_enrollment set status = 'stopped_reply', stopped_at = '2026-12-15T15:00:00Z'
		where candidate_id = '${candidateId(305)}';
	`);
	const rosters: LeadCampaignRosters = leadCampaignRostersSchema.parse(
		await expectJson(await partner("/campaigns/rosters")),
	);
	const campaign = (name: string) =>
		rosters.sequences.find((sequence) => sequence.name === name);
	const dental = campaign("Dental and Optometry Associates");
	assert.deepEqual(dental?.counts, {
		active: 1,
		replied: 0,
		completed: 1,
		stopped: 0,
		touches: [
			{ step_order: 1, count: 1 },
			{ step_order: 2, count: 0 },
			{ step_order: 3, count: 0 },
		],
	});
	const [avery, enrolledElsewhere] = dental?.people ?? [];
	assert.partialDeepStrictEqual(avery, {
		profile_id: candidateId(301),
		name: "Avery Dental",
		partner: "Example",
		status: "active",
		last_sent: { step_order: 1, at: "2026-12-15T14:00:00Z" },
		next_send: { step_order: 2 },
	});
	assert.partialDeepStrictEqual(enrolledElsewhere, {
		name: "Already Enrolled",
		status: "completed",
	});
	const medical = campaign("Medical and APRN Associates");
	assert.partialDeepStrictEqual(medical?.counts, { active: 0, replied: 1 });
	assert.partialDeepStrictEqual(medical?.people[0], {
		name: "Emery Medical",
		status: "replied",
		stopped_at: "2026-12-15T15:00:00Z",
		last_sent: null,
	});
	assert.partialDeepStrictEqual(
		campaign("Startups and New Formations")?.people[0],
		{
			status: "active",
			last_sent: null,
			next_send: { step_order: 1 },
		},
	);
});

test("balanced picks take the best of each campaign before a second from any", () => {
	const sequence = (
		id: string,
		play_category: "associate" | "transition",
		slug = id,
	) => ({
		id,
		slug,
		name: id,
		play_category,
		vertical: null,
		description: "",
		active: true,
		updated_at: "2026-12-15T13:00:00Z",
		steps: [],
	});
	const available = [
		sequence("dental", "associate", "dental-opto-associates"),
		sequence("medical", "associate", "medical-aprn-associates"),
		sequence("transition", "transition"),
	];
	const row = (
		id: string,
		play_category: "associate" | "transition" | "startup",
		vertical: "dental" | "medical" | "aprn" | "veterinary",
	) => ({
		id,
		play_category,
		vertical,
	});
	const picks = balancedPicks(
		[
			row("a", "associate", "dental"),
			row("b", "associate", "dental"),
			row("c", "transition", "dental"),
			row("d", "associate", "aprn"),
			row("e", "startup", "dental"),
			row("f", "associate", "veterinary"),
		],
		available,
	);
	assert.deepEqual(
		picks.map(({ id, sequence }) => [id, sequence.id]),
		[
			["a", "dental"],
			["c", "transition"],
			["d", "medical"],
			["b", "dental"],
		],
	);
});

// Only the kept prospects stay email-ready.
const keepOnly = (
	db: { query: (sql: string) => Promise<unknown> },
	keep: number[],
) =>
	db.query(`
		set engine.job = 'lead_radar';
		delete from candidate_email_check where email <> all(array[${prospects
			.filter(({ n }) => keep.includes(n))
			.map(({ email }) => `'${email}'`)
			.join(", ")}]);
	`);

test("a relocating owner is drafted into the second-location campaign", async (t) => {
	const { partner, daily, db } = await setup(t);
	await keepOnly(db, [315]);
	const batch = await daily(partner("/outreach/daily-batch/prepare", {}));
	assert.equal(batch.state, "ready");
	assert.deepEqual(
		batch.drafts.map(({ name, sequence_name, reason }) => [
			name,
			sequence_name,
			reason.split(" · ")[0],
		]),
		[
			[
				"Moving Prospect",
				"Practice Owners and Second Locations",
				"Relocating to the area",
			],
		],
	);
});

// A candidate row for an associate dentist, by key.
const fresh = (n: number, key: string, row: object) =>
	`('${candidateId(n)}', 'nppes-weekly', '${key}', '${JSON.stringify({ play: "associate", vertical: "dental", email: `${key}@example.test`, ...row })}', 'Example ${key}', 'Example')`;

test("a dated reason to write today outranks a merely complete row and leads the draft's reason", async (t) => {
	const { partner, daily, db } = await setup(t);
	await expectJson(
		await partner("/outreach/control", { allow_mx_only: true, daily_cap: 3 }),
	);
	await keepOnly(db, [301]);
	await db.query(`
		set engine.job = 'lead_radar';
		insert into candidate (id, source, source_key, source_row, name, qualification) values
			${fresh(401, "lease", {})}, ${fresh(402, "license", {})},
			${fresh(403, "corridor", { city: "Pensacola", county: "Escambia", state: "FL" })},
			${fresh(404, "checked", {})}, ${fresh(405, "fuller", { city: "Example City" })};
		update candidate set estimated_lease_on = '2027-03-01', lease_estimate_source = 'Example lease record'
		where id = '${candidateId(401)}';
		insert into candidate_email_check (email, status, provider, checked_at)
		select key || '@example.test', case key when 'checked' then 'verified' else 'mx_ok' end, 'local-mx', now()
		from unnest(array['lease', 'license', 'corridor', 'checked', 'fuller']) key;
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url) values
			('${candidateId(402)}', 'fl-doh-licensure', 'license_issued', '2026-05-12', 'Example license', null),
			('${candidateId(301)}', 'fl-doh-licensure', 'license_issued', null, 'Unsourced example license', null);
		set engine.job = 'territory_radar';
		with run as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', now(), now(), repeat('b', 64), 1) returning id
		)
		insert into territory_radar_item (fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance,
			title, summary, source_url, source_name, detected_at, updated_at)
		select repeat('a', 64), repeat('b', 64), 'civicclerk-escambiacofl', id, id,
			'example', 'pensacola', 'Example', 'medical', 'filed', 1, 'official', 75,
			'Clinic expansion filed for Another Example Client', '', 'https://example.test/notice', 'Example',
			'2026-12-10T18:00Z', now()
		from run
	`);
	const ranked = (batch: LeadDailyOutreach) =>
		batch.drafts.map(({ name, reason }) => [name, reason]);
	const play = "Associate planning a first office";
	const batch = await daily(partner("/outreach/daily-batch/prepare", {}));
	assert.deepEqual(ranked(batch), [
		["Example lease", `Lease ending within the next 12 months · ${play}`],
		[
			"Example license",
			`New professional license (dated May 12, 2026) · ${play}`,
		],
		[
			"Example corridor",
			`Medical project (filed, recorded December 10, 2026) · ${play}`,
		],
	]);
	const intro = (name: string) =>
		batch.drafts
			.find((draft) => draft.name === name)
			?.touches.find(({ step_order }) => step_order === 1);
	for (const { touches } of batch.drafts)
		for (const touch of touches)
			assert.equal(validateOutreachDraft(touch).ok, true, touch.body);
	assert.match(
		intro("Example license")?.body ?? "",
		/\n\nI saw a new professional license \(dated May 12, 2026\) in public records and wanted to reach out\.\n\n/,
	);
	assert.match(
		intro("Example corridor")?.body ?? "",
		/\n\nWe are following a medical project \(filed, recorded December 10, 2026\) nearby, /,
	);
	assert.doesNotMatch(
		intro("Example lease")?.body ?? "",
		/public records|nearby/,
	);

	await expectJson(await partner("/outreach/control", { daily_cap: 6 }));
	await db.query(`
		set engine.job = 'lead_outreach';
		update lead_sequence_step set body_template = 'Plain words for {{first_name}}.' where step_order = 1;
	`);
	t.mock.timers.setTime(tuesday + DAY);
	const plain = await daily(partner("/outreach/daily-batch/prepare", {}));
	assert.deepEqual(
		ranked(plain).map(([name]) => name),
		[
			"Example lease",
			"Example license",
			"Example corridor",
			"Avery Dental",
			"Example checked",
			"Example fuller",
		],
		"a nearby development ranks a draft ahead of a merely complete one, and a verified address ahead of a fuller row",
	);
	assert.deepEqual(
		ranked(plain).map(([, reason]) => reason),
		[
			...ranked(batch).map(([, reason]) => reason),
			`${play} · verified email · practice on file`,
			`${play} · verified email`,
			`${play} · mail server checked`,
		],
		"templates without fact slots still show the facts behind each draft",
	);
});

test("a lease estimate already past ranks below a fresh dated filing and says so", async (t) => {
	const { partner, daily, db } = await setup(t);
	await expectJson(
		await partner("/outreach/control", { allow_mx_only: true, daily_cap: 1 }),
	);
	await db.query(`
		set engine.job = 'lead_radar';
		delete from candidate_email_check;
		insert into candidate (id, source, source_key, source_row, name, qualification) values
			${fresh(401, "lapsed", {})}, ${fresh(402, "license", {})};
		update candidate set estimated_lease_on = '2015-06-01', lease_estimate_source = 'Example lease record'
		where id = '${candidateId(401)}';
		insert into candidate_email_check (email, status, provider, checked_at)
		select key || '@example.test', 'mx_ok', 'local-mx', now() from unnest(array['lapsed', 'license']) key;
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary) values
			('${candidateId(402)}', 'fl-doh-licensure', 'license_issued', '2026-12-13', 'Example license'),
			('${candidateId(402)}', 'sunbiz-fl-daily', 'entity_formed', '2026-06-01', 'Example registration');
	`);
	const ranked = (batch: LeadDailyOutreach) =>
		batch.drafts.map(({ name, reason }) => [name, reason]);
	const play = "Associate planning a first office";
	const license = [
		"Example license",
		`New professional license (dated December 13, 2026) · ${play}`,
	];
	assert.deepEqual(
		ranked(await daily(partner("/outreach/daily-batch/prepare", {}))),
		[license],
	);
	await expectJson(await partner("/outreach/control", { daily_cap: 2 }));
	t.mock.timers.setTime(tuesday + DAY);
	assert.deepEqual(
		ranked(await daily(partner("/outreach/daily-batch/prepare", {}))),
		[license, ["Example lapsed", `Estimated lease window passed · ${play}`]],
	);
});

test("with equal facts a verified address outranks a fuller row checked only for a mail server, then fuller rows lead", async (t) => {
	const { partner, daily, db } = await setup(t);
	await expectJson(
		await partner("/outreach/control", { allow_mx_only: true, daily_cap: 1 }),
	);
	await db.query(`
		set engine.job = 'lead_radar';
		delete from candidate_email_check;
		insert into candidate (id, source, source_key, source_row, name, qualification) values
			${fresh(400, "bare", { practice_name: "Example Bare Studio" })},
			${fresh(401, "fuller", { city: "Example City", practice_name: "Example Fuller Studio" })},
			${fresh(402, "sparse", {})};
		insert into candidate_email_check (email, status, provider, checked_at) values
			('bare@example.test', 'mx_ok', 'local-mx', now()),
			('fuller@example.test', 'mx_ok', 'local-mx', now()),
			('sparse@example.test', 'verified', 'millionverifier', now());
	`);
	const names = async () =>
		(await daily(partner("/outreach/daily-batch/prepare", {}))).drafts.map(
			({ name }) => name,
		);
	assert.deepEqual(await names(), ["Example sparse"]);
	for (const cap of [2, 3]) {
		await expectJson(await partner("/outreach/control", { daily_cap: cap }));
		t.mock.timers.setTime(tuesday + (cap - 1) * DAY);
		assert.deepEqual(
			await names(),
			["Example sparse", "Example fuller", "Example bare"].slice(0, cap),
		);
	}
});

test("blocked prospects ranked first do not use up the daily cap", async (t) => {
	const { partner, daily, db } = await setup(t);
	await expectJson(await partner("/outreach/control", { allow_mx_only: true }));
	await keepOnly(db, [301, 302, 310, 311]);
	await db.query(`
		insert into party (id, name, kind) values ('00000000-0000-4000-8000-000000000107', 'Example Client', 'person');
		insert into party_email (party_id, address, label, is_primary)
		values ('00000000-0000-4000-8000-000000000107', 'avery@example.test', 'work', true);
		insert into do_not_contact (party_id, reason) values ('00000000-0000-4000-8000-000000000107', 'Example opt-out');
	`);
	await expectJson(await partner("/outreach/control", { daily_cap: 1 }));
	assert.deepEqual(
		names(await daily(partner("/outreach/daily-batch/prepare", {}))),
		["Blair Dental"],
	);
});

test("one address listed many times takes one place under the daily cap", async (t) => {
	const { partner, daily, db } = await setup(t);
	await expectJson(await partner("/outreach/control", { allow_mx_only: true }));
	await keepOnly(db, [302]);
	await db.query(`
		set engine.job = 'lead_radar';
		insert into candidate (id, source, source_key, source_row, name, qualification)
		select ('00000000-0000-4000-8000-' || lpad((400 + n)::text, 12, '0'))::uuid, 'nppes-weekly', 'twin-' || n,
			'{"play": "associate", "vertical": "dental", "email": "twin@example.test", "city": "Example City"}',
			'Twin Dental ' || n, 'Example'
		from generate_series(1, 6) n;
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('twin@example.test', 'verified', 'millionverifier', now());
	`);
	await expectJson(await partner("/outreach/control", { daily_cap: 2 }));
	assert.deepEqual(
		names(await daily(partner("/outreach/daily-batch/prepare", {}))),
		["Blair Dental", "Twin Dental 1"],
	);
});

test("today's batch fits the sends already booked today and says when a late approval goes out", async (t) => {
	const { partner, daily, db } = await setup(t);
	await db.query(`
		set engine.job = 'lead_outreach';
		with booked as (
			insert into lead_sequence_enrollment (sequence_id, candidate_id, owner_user_id, recipient_email, status,
				approved_by_user_id, approved_at, batch_id)
			select s.id, c.id, '${owner}', c.source_row ->> 'email', 'active', '${owner}', now(), gen_random_uuid()
			from lead_sequence s, candidate c
			where s.slug = 'dental-opto-associates'
				and c.id in ('${candidateId(302)}', '${candidateId(303)}', '${candidateId(304)}')
			returning id, recipient_email
		)
		insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email, subject, body,
			scheduled_for, body_sha256)
		select id, 2, '${owner}', recipient_email, 'Example follow-up', 'Example follow-up note.',
			timestamptz '2026-12-15 14:00Z' + (row_number() over (order by id)) * interval '1 hour', repeat('a', 64)
		from booked;
	`);
	const batch = await daily(partner("/outreach/daily-batch/prepare", {}));
	assert.equal(batch.drafts.length, 2, "five a day, three already booked");
	const approval = await expectJson(
		await partner("/outreach/daily-batch/approve", {
			preview_fingerprint: batch.preview_fingerprint,
		}),
	);
	assert.partialDeepStrictEqual(approval, { approved: 2 });
	const firstTouchDays = async () =>
		(
			await db.query<{ day: string }>(`
				select distinct to_char(scheduled_for at time zone 'America/Chicago', 'YYYY-MM-DD') as day
				from lead_outreach_send where step_order = 1
			`)
		).rows.map(({ day }) => day);
	assert.deepEqual(await firstTouchDays(), ["2026-12-15"]);
	assert.match(
		String((approval as { first_scheduled_at?: unknown }).first_scheduled_at),
		/^2026-12-15T/,
	);

	t.mock.timers.setTime(Date.parse("2026-12-17T03:01:00Z"));
	const late = await daily(partner("/outreach/daily-batch/prepare", {}));
	assert.ok(late.drafts.length > 0);
	const lateApproval = await expectJson(
		await partner("/outreach/daily-batch/approve", {
			preview_fingerprint: late.preview_fingerprint,
		}),
	);
	const first = String(
		(lateApproval as { first_scheduled_at?: unknown }).first_scheduled_at,
	);
	assert.ok(
		Date.parse(first) >= Date.parse("2026-12-17T13:45:00Z") &&
			Date.parse(first) <= Date.parse("2026-12-17T17:15:00Z"),
		first,
	);
});

for (const [centralTime, approvedAt] of [
	["6:00 PM", "2026-12-16T00:00:00Z"],
	["8:59 PM", "2026-12-16T02:59:00Z"],
] as const) {
	test(`an approval at ${centralTime} Central starts Touch 1 that evening`, async (t) => {
		const { partner, daily } = await setup(t);
		await expectJson(await partner("/outreach/control", { daily_cap: 1 }));
		const batch = await daily(partner("/outreach/daily-batch/prepare", {}));
		t.mock.timers.setTime(Date.parse(approvedAt));
		const approval = await expectJson(
			await partner("/outreach/daily-batch/approve", {
				preview_fingerprint: batch.preview_fingerprint,
			}),
		);
		assert.partialDeepStrictEqual(approval, { approved: 1 });
		const first = String(
			(approval as { first_scheduled_at?: unknown }).first_scheduled_at,
		);
		assert.ok(
			Date.parse(first) >= Date.parse(approvedAt) &&
				Date.parse(first) <= Date.parse("2026-12-16T02:59:00Z"),
			first,
		);
	});
}

test("a campaign roster past one page reports its true size and loads the rest", async (t) => {
	const { partner, db } = await setup(t);
	await db.query(`
		set engine.job = 'lead_radar';
		insert into candidate (id, source, source_key, source_row, name, qualification)
		select ('00000000-0000-4000-8000-' || lpad((1000 + n)::text, 12, '0'))::uuid, 'nppes-weekly', 'roster-' || n,
			jsonb_build_object('play', 'transition', 'vertical', 'dental', 'email', 'roster' || n || '@example.test'),
			'Roster Person ' || n, 'Example'
		from generate_series(1, 201) n;
		set engine.job = 'lead_outreach';
		insert into lead_sequence_enrollment (sequence_id, candidate_id, owner_user_id, recipient_email, status,
			approved_by_user_id, approved_at, batch_id)
		select s.id, c.id, '${owner}', c.source_row ->> 'email', 'completed', '${owner}', now(), gen_random_uuid()
		from lead_sequence s, candidate c
		where s.slug = 'practice-transitions' and c.source_key like 'roster-%';
	`);
	const rosters = async (query = "") =>
		leadCampaignRostersSchema.parse(
			await expectJson(await partner(`/campaigns/rosters${query}`)),
		);
	const first = (await rosters()).sequences.find(
		({ name }) => name === "Practice Transitions and Exits",
	);
	assert.ok(first);
	assert.equal(first.counts.completed, 201);
	assert.equal(first.enrolled, 201);
	assert.equal(first.people.length, 200);
	const rest = await rosters(
		`?sequence_id=${first.sequence_id}&offset=${first.people.length}`,
	);
	assert.deepEqual(
		rest.sequences.map(({ sequence_id, enrolled }) => [sequence_id, enrolled]),
		[[first.sequence_id, 201]],
	);
	const everyone = [...first.people, ...(rest.sequences[0]?.people ?? [])];
	assert.equal(everyone.length, 201);
	assert.equal(
		new Set(everyone.map(({ enrollment_id }) => enrollment_id)).size,
		201,
	);
	await expectJson(await partner("/campaigns/rosters?offset=-1"), 400);
});

test("a retained daily rewrite must match the saved preview fingerprint", async (t) => {
	const { partner, daily, db } = await setup(t);
	const route = "/outreach/daily-batch";
	let current = await daily(partner(`${route}/prepare`, {}));
	for (const match of [false, true]) {
		const enrollment_id = current.drafts[match ? 1 : 0]?.enrollment_id;
		assert.ok(enrollment_id);
		const preview_fingerprint = current.preview_fingerprint;
		const rewrite_id = crypto.randomUUID();
		const target = {
			kind: "daily",
			enrollment_id,
			preview_fingerprint: match ? preview_fingerprint : "0".repeat(64),
		};
		const result = { subject: "Plan", body: "Can we meet?" };
		await db.query(
			`insert into doc_draft_rewrite(id,owner_user_id,state,target,input,result)
 values($1,$2,'answered',$3,$4,$5)`,
			[
				rewrite_id,
				owner,
				target,
				{
					subject: "Plan",
					body: "Can we meet next week to review the options together?",
					instruction: "shorter",
				},
				result,
			],
		);
		current = await daily(
			partner(`${route}/edit`, {
				...result,
				enrollment_id,
				preview_fingerprint,
				rewrite_id,
				idempotency_key: crypto.randomUUID(),
			}),
		);
		assert.deepEqual(
			(
				await db.query(
					"select signal from doc_preference_signal where source_action_id like $1",
					[`daily/${enrollment_id}/%/${rewrite_id}`],
				)
			).rows,
			match ? [{ signal: "shorter_drafts_for" }] : [],
		);
	}
});
