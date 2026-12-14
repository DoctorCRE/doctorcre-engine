import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempDisposable, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import {
	candidateIdentity,
	digest,
} from "../../scripts/deal-data-hydration/reconcile.ts";
import { preflight } from "../../scripts/deal-data-hydration/workflow.ts";
import {
	applyReviewed,
	dryRun,
	prepareHydration,
} from "../../scripts/deal-data-hydration.ts";
import type { DB } from "../next-database.d.ts";
import { withPartnerAuth } from "../partner-auth.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import worker from "../test-worker.ts";
import { partnerApp } from "../worker.ts";
import {
	hydrationBuild,
	portfolioFixture,
	privateLocator,
	privateName,
	seedHydration,
	sourceRecord,
	spaceFact,
} from "./reconcile.test.ts";

test("the integrated fixture projects hydrated facts through mounted partner reads and replays with zero inserts", async (t) => {
	const door = doorTest();
	await door.setup();
	const db = new Kysely<DB>({
		dialect: new PostgresDialect({
			pool: new pg.Pool({
				connectionString: door.connectionString,
				options: "-c search_path=next,pg_temp -c timezone=UTC",
			}),
		}),
	});
	t.after(async () => {
		await db.destroy();
		await door.cleanup();
	});
	const { owner, client, deal, failing, property, step, otherStep } =
		await seedHydration(door.db);
	const otherPartner = randomUUID();
	const closed = randomUUID();
	const paid = randomUUID();
	const unpaid = randomUUID();
	const nationalLocation = randomUUID();
	const nationalAccount = randomUUID();
	const privateMarker = "fixture-hidden-mail-marker-2030";
	await door.db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug,label) values ('national_account','National account');
		insert into party (id,kind,name,how_found) values
			('${otherPartner}','person','Sample Second Partner',null),
			('${nationalLocation}','company','Sample National Location','referral'),
			('${nationalAccount}','company','Sample National Account',null);
		insert into app_user (id, slug, is_account_partner) values ('${otherPartner}','partner_b', true);
		insert into party_role (party_id,role) values ('${nationalLocation}','client'), ('${nationalAccount}','national_account');
		insert into client (party_id) values ('${client}'), ('${nationalLocation}');
		insert into national_account (party_id) values ('${nationalAccount}');
		insert into client_brand (location_id,brand_id,started_on) values ('${nationalLocation}','${nationalAccount}','2000-01-01');
		delete from deal_party where deal_id = '${failing}';
		insert into deal_party (deal_id,party_id,role) values ('${failing}','${nationalLocation}','client');
		insert into property (id,address) values ('${property}','Example Fixture Property');
		insert into outside_id (source,value,party_id) values ('old_system','${owner}','${owner}');
		insert into document_kind (slug,label) values ('lease','Lease');
		insert into phase (slug,label) values ('closed','Closed');
		insert into deal (id,name,owner_user_id) values ('${closed}','Example Closed Deal','${owner}');
		insert into deal_party (deal_id,party_id,role) values ('${closed}','${client}','client');
		insert into deal_phase_change (deal_id,phase,happened_at) values ('${closed}','closed','2031-04-30');
		insert into commission_tier (user_id,from_deal,partner_user_id,closing_share) values ('${owner}',1,'${otherPartner}',0.5);
		insert into commission (deal_id,gross) values ('${closed}',2200);
		insert into commission_payment (id,deal_id,amount,invoiced_on,due_on,received_on) values
			('${paid}','${closed}',1200,'2031-05-01','2031-05-05','2031-05-04'),
			('${unpaid}','${closed}',1000,'2031-05-02','2031-05-08',null);
		commit`);
	await door.db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	const id = () => randomUUID();
	const origin = (kind: string, record: string = id()) => ({
		kind,
		record,
		revision: "snapshot",
	});
	const base = { deal, vacancy: "independent reviewed sample evidence" };
	const amendment = id(),
		currentVersion = id();
	const file = id(),
		lease = id(),
		version = id(),
		tour = id(),
		milestone = id(),
		need = id();
	const bytes = Buffer.from("Example signed lease");
	const exact = {
		bytes: bytes.length,
		sha256: digest(bytes),
		contentType: "application/pdf",
	};
	const wording = "Confirm the sample layout";
	const tourDay = "2031-05-20";
	const facts = [
		{
			...base,
			kind: "legacy_action",
			id: step,
			legacyDeal: deal,
			legacyOwner: owner,
			what: wording,
			dueOn: "2031-05-08",
			status: "open",
			holdUntil: null,
			itemTitle: null,
			source: origin("next_action", step),
		},
		{
			...base,
			deal: failing,
			kind: "legacy_action",
			id: otherStep,
			legacyDeal: failing,
			legacyOwner: owner,
			what: "Confirm the sample national layout",
			dueOn: "2031-05-09",
			status: "open",
			holdUntil: null,
			itemTitle: null,
			source: origin("next_action", otherStep),
		},
		{
			...base,
			kind: "property_link",
			source: origin("premises_space"),
			legacyDeal: deal,
			premises: id(),
			space: id(),
			buildings: [{ id: property, merged_into: null }],
		},
		{
			...base,
			kind: "file",
			id: file,
			source: origin("attachment", file),
			fileKind: "lease",
			name: "Sample lease",
			key: "example/lease",
			...exact,
			version: 1,
			supersedes: null,
			note: null,
		},
		{
			...base,
			kind: "lease",
			id: lease,
			source: origin("lease", lease),
			tenant: client,
			property,
		},
		{
			...base,
			kind: "lease_version",
			id: version,
			source: origin("lease_version", version),
			lease,
			version: 1,
			file,
			executionProof: "sample execution",
			executedOn: "2031-05-04",
			commencementOn: "2031-06-01",
			expirationOn: "2032-04-01",
			terms: {},
		},
		{
			...base,
			kind: "file",
			id: amendment,
			source: origin("attachment", amendment),
			fileKind: "lease",
			name: "Sample amendment",
			key: "example/amendment",
			sha256: digest("Example signed amendment"),
			bytes: 24,
			contentType: "application/pdf",
			version: 2,
			supersedes: file,
			note: null,
		},
		{
			...base,
			kind: "lease_version",
			id: currentVersion,
			source: origin("lease_version", currentVersion),
			lease,
			version: 2,
			file: amendment,
			executionProof: "sample amendment execution",
			executedOn: "2031-05-05",
			commencementOn: "2031-06-01",
			expirationOn: "2032-05-01",
			terms: {},
		},
		{
			...base,
			kind: "lease_option",
			source: origin("option"),
			leaseVersion: currentVersion,
			number: 1,
			optionKind: "renewal",
			noticeOn: "2032-04-01",
			terms: "Example option terms",
		},

		{
			...base,
			kind: "critical_date",
			id: milestone,
			source: origin("critical_date", milestone),
			dateKind: "lease_end",
			dueOn: "2032-04-01",
			label: "Sample signed lease",
			offer: null,
			leaseVersion: version,
			option: null,
			file: null,
			note: null,
		},
		{
			...base,
			kind: "commission",
			source: origin("commission", deal),
			expected: 2300.5,
			gross: null,
		},
		{
			...base,
			kind: "space_need",
			id: need,
			source: origin("deal_client_need", need),
			mappedDeal: deal,
			name: "Sample treatment rooms",
			minSf: 900,
			maxSf: 1500,
			spaceType: null,
			market: null,
			rate: null,
			mustHaves: null,
			vendor: null,
		},
		{
			...base,
			kind: "tour",
			id: tour,
			source: origin("itinerary", tour),
			approved: "reviewed agenda",
			plannedOn: tourDay,
			start: null,
			timeZone: null,
			notes: null,
			stops: [{ property, start: null }],
		},
		{
			deal,
			kind: "mail_action",
			source: origin("mail", privateMarker),
			vacancy: null,
			email: id(),
			mailbox: owner,
		},
	];
	const { runner: build } = await hydrationBuild(door, {
		deals: [deal, failing, closed],
		facts,
		sources: [...new Set(facts.map(({ source }) => source.kind))],
		prepare: prepareHydration(async (key) =>
			key === "example/lease"
				? exact
				: key === "example/amendment"
					? { ...exact, bytes: 24, sha256: digest("Example signed amendment") }
					: null,
		),
		check: preflight,
	});
	const before = await dryRun(db, build);
	assert.equal(before.scope[deal]?.client, client);
	assert.equal(before.scope[failing]?.client, nationalLocation);
	assert.equal(before.scope[failing]?.account, nationalAccount);
	assert.equal(
		before.candidates.filter((entry) => entry.state === "unresolved").length,
		1,
	);
	const outcomes = await applyReviewed(db, build, before);
	assert.deepEqual(
		outcomes.map(({ status }) => status),
		["committed", "committed"],
	);
	const after = await dryRun(db, build);
	assert.deepEqual(
		after.candidates
			.filter(
				({ table, state }) =>
					table === "next_step" && state === "already_present",
			)
			.map(({ deal }) => deal)
			.sort(),
		[deal, failing].sort(),
	);
	assert.equal(
		after.candidates.filter((entry) => entry.state === "insert").length,
		0,
	);
	const changes = () => door.db.query("select max(id) as head from change");
	const saved = (await changes()).rows;
	assert.deepEqual(
		(await applyReviewed(db, build, before)).map(({ status }) => status),
		["already_committed", "already_committed"],
	);
	assert.deepEqual((await changes()).rows, saved);

	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2031-05-06T17:00:00Z"),
	});
	const paths = [
		"deals?workspace=team",
		"deals?workspace=national_account",
		`deals/${deal}`,
		`clients/${client}/leases`,
		"leases-ending",
		"invoices",
		`deals/${deal}/tours/${tour}`,
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		"home/today",
	];
	for (const user of ["partner_a", "partner_b"]) {
		const responses = await Promise.all(
			paths.map(async (entry) => {
				const result = await door.request(
					{ user },
					entry,
					{ method: "GET" },
					{
						INVOICES_READ_SCHEMA: "next",
						DEALS_READ_SCHEMA: "next",
						HOME_INBOX_READ_SCHEMA: "next",
					},
				);
				return { entry, status: result.status, raw: await result.text() };
			}),
		);
		const payloads = responses.map(({ entry, status, raw }) => {
			assert.equal(status, 200, `${entry}: ${raw}`);
			assert.ok(!raw.includes(privateMarker));
			return JSON.parse(raw);
		});
		assert.match(JSON.stringify(payloads[0]), new RegExp(deal));
		assert.match(JSON.stringify(payloads[1]), new RegExp(failing));
		const detail = z
			.object({
				next_actions: z.array(
					z.object({ id: z.string(), due_on: z.string().nullable() }),
				),
			})
			.parse(payloads[2]);
		assert.deepEqual(
			detail.next_actions.find((action) => action.id === step),
			{ id: step, due_on: "2031-05-08" },
		);
		assert.match(JSON.stringify(payloads[2]), new RegExp(property));
		assert.match(JSON.stringify(payloads[3]), new RegExp(lease));
		assert.match(JSON.stringify(payloads[4]), new RegExp(currentVersion));
		assert.match(JSON.stringify(payloads[4]), /2032-04-01/);
		const tracker = z
			.object({
				entries: z.array(
					z.object({
						commission_id: z.string().nullable(),
						status: z.string().nullable(),
						received_on: z.string().nullable(),
					}),
				),
			})
			.parse(payloads[5]);
		assert.deepEqual(
			tracker.entries.find((item) => item.commission_id === paid),
			{ commission_id: paid, status: "received", received_on: "2031-05-04" },
		);
		assert.deepEqual(
			tracker.entries.find((item) => item.commission_id === unpaid),
			{ commission_id: unpaid, status: "invoiced", received_on: null },
		);
		assert.match(JSON.stringify(payloads[6]), new RegExp(tourDay));
	}
	const signedOut = await worker.request(
		`https://engine.example.test/api/engine/deals/${deal}`,
	);
	assert.equal(signedOut.status, 401);
});

const cliFailure =
	"Deal hydration failed. No raw evidence or database error was printed.\n";

async function cliPreview(dir: string, url: string, manifest: unknown) {
	const manifestPath = join(dir, "manifest.json");
	const reportPath = join(dir, "report.json");
	const connections = join(dir, "connections");
	await writeFile(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
	await writeFile(connections, "");
	// Supply build metadata in the subprocess so preview exercises the working files.
	// Count actual connection attempts while forwarding to the disposable PostgreSQL.
	const probe = `
		import cp from "node:child_process";
		import { appendFileSync } from "node:fs";
		import { syncBuiltinESMExports } from "node:module";
		import pg from ${JSON.stringify(import.meta.resolve("pg"))};
		const exec = cp.execFileSync;
		cp.execFileSync = (command, args, ...options) => {
			if (command === "git" && args[0] === "diff") return Buffer.alloc(0);
			if (command === "git" && args[0] === "rev-parse") return "synthetic_run_revision\\n";
			return exec(command, args, ...options);
		};
		syncBuiltinESMExports();
		const connect = pg.Pool.prototype.connect;
		pg.Pool.prototype.connect = function (...args) {
			appendFileSync(${JSON.stringify(connections)}, "connect\\n");
			return connect.apply(this, args);
		};
	`;
	const entry = fileURLToPath(
		new URL("../../scripts/deal-data-hydration.ts", import.meta.url),
	);
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			`data:text/javascript,${encodeURIComponent(probe)}`,
			entry,
			"preview",
			manifestPath,
			reportPath,
		],
		{
			encoding: "utf8",
			timeout: 15_000,
			env: {
				...process.env,
				DEAL_HYDRATION_DATABASE_URL: url,
				R2_ACCOUNT_ID: "",
			},
		},
	);
	assert.ifError(result.error);
	return {
		...result,
		reportPath,
		connections: await readFile(connections, "utf8"),
	};
}

test("portfolio manifest rejects missing and unlisted pins and the legacy review list before connecting", async (t) => {
	const { fixture, open, build } = await portfolioFixture(t);
	const fact = spaceFact(open);
	const gap = {
		deal: open,
		source: "old_system",
		reason: "unreadable" as const,
		locator: privateLocator,
	};
	const { manifest } = await build([fact], [gap]);
	const { cutoff, rules, sources, unavailable, ...legacy } = manifest;
	const invalid = [
		["missing cutoff", { ...legacy, rules, sources, unavailable }],
		["missing rules", { ...legacy, cutoff, sources, unavailable }],
		["missing sources", { ...legacy, cutoff, rules, unavailable }],
		["duplicate source", { ...manifest, sources: [...sources, ...sources] }],
		[
			"unlisted fact source",
			{
				...manifest,
				facts: [{ ...fact, source: { ...fact.source, kind: "other_export" } }],
			},
		],
		[
			"unlisted gap source",
			{ ...manifest, unavailable: [{ ...gap, source: "other_export" }] },
		],
		["extra legacy deals list", { ...manifest, deals: [open] }],
		["old manifest", { ...legacy, deals: [open] }],
	] as const;
	await using dir = await mkdtempDisposable(
		join(tmpdir(), "hydration-manifest-"),
	);
	for (const [label, value] of invalid) {
		const result = await cliPreview(dir.path, fixture.connectionString, value);
		assert.equal(result.connections, "", `${label} reached PostgreSQL`);
		assert.equal(result.status, 1, label);
		assert.equal(result.stderr, cliFailure, label);
		assert.equal(result.stdout, "", label);
		await assert.rejects(stat(result.reportPath), { code: "ENOENT" });
	}
	const control = await cliPreview(
		dir.path,
		fixture.connectionString,
		manifest,
	);
	assert.equal(control.status, 0, control.stderr);
	assert.notEqual(control.connections, "");
	const report = JSON.parse(await readFile(control.reportPath, "utf8"));
	assert.equal(report.candidates[0]?.state, "insert");
});

test("one read-only repeatable-read preview writes the private report and only prints its summary and digest", async (t) => {
	const { db, fixture, open, outside, dealIds, build } =
		await portfolioFixture(t);
	const refused = { ...spaceFact(open), mappedDeal: null };
	const unknown = spaceFact(outside, "sample-outside-record");
	const gap = {
		deal: open,
		source: "old_system",
		reason: "unreadable" as const,
		locator: privateLocator,
	};
	const { manifest, runner } = await build([refused, unknown], [gap]);
	const observations: Awaited<ReturnType<typeof observe>>[] = [];
	const observe = async (tx: Transaction<DB>) =>
		(
			await sql<{
				mode: string;
				isolation: string;
				began: string;
				name: string;
			}>`
			select current_setting('transaction_read_only') as mode,
				current_setting('transaction_isolation') as isolation,
				transaction_timestamp()::text as began, name from deal where id = ${open}::uuid
		`.execute(tx)
		).rows[0];
	const initial = await dryRun(db, {
		...runner,
		preflight: async (tx) => {
			await runner.preflight(tx);
			observations.push(await observe(tx));
			await fixture.db.query(`begin; set local engine.job = 'old_system';
				update deal set name = 'Sample renamed deal' where id = '${open}'; commit`);
		},
		prepare: async (tx, facts) => {
			observations.push(await observe(tx));
			return runner.prepare(tx, facts);
		},
	});
	assert.equal(observations.length, 2);
	assert.partialDeepStrictEqual(observations[0], {
		mode: "on",
		isolation: "repeatable read",
		name: "Sample Deal A",
	});
	assert.deepEqual(observations[1], observations[0]);
	assert.deepEqual(
		(await fixture.db.query("select name from deal where id = $1", [open]))
			.rows,
		[{ name: "Sample renamed deal" }],
	);

	assert.ok(
		"summary" in initial,
		"preview report includes the portfolio summary",
	);
	await using dir = await mkdtempDisposable(
		join(tmpdir(), "hydration-preview-"),
	);
	const result = await cliPreview(dir.path, fixture.connectionString, manifest);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stderr, "");
	const text = await readFile(result.reportPath, "utf8");
	const report = JSON.parse(text);
	assert.equal((await stat(result.reportPath)).mode & 0o777, 0o600);
	assert.deepEqual(
		Object.keys(report).sort(),
		[
			"sourceSnapshot",
			"sourceDigest",
			"revision",
			"destination",
			"businessDate",
			"cutoff",
			"rules",
			"scope",
			"candidates",
			"unavailable",
			"exceptions",
			"summary",
			"rawFacts",
			"rawCandidates",
		].sort(),
	);
	assert.partialDeepStrictEqual(report, {
		sourceSnapshot: manifest.sourceSnapshot,
		sourceDigest: digest(JSON.stringify(manifest)),
		destination: manifest.destination,
		businessDate: manifest.businessDate,
		cutoff: manifest.cutoff,
		rules: manifest.rules,
		unavailable: [gap],
		rawFacts: 2,
		rawCandidates: 2,
	});
	assert.deepEqual(report.scope, initial.scope);
	assert.deepEqual(report.candidates, initial.candidates);
	assert.deepEqual(report.exceptions.unavailable, [
		{
			deal: open,
			cohort: "open",
			parked: false,
			sources: [
				{ source: "old_system", reason: "unreadable", locator: privateLocator },
			],
		},
	]);
	assert.equal(report.exceptions.groups.length, 1);
	assert.equal(report.exceptions.groups[0].items.length, 1);
	assert.partialDeepStrictEqual(report.exceptions.groups[0], {
		deal: open,
		cohort: "open",
		parked: false,
		issue: "ambiguous_match",
		owner: "partner",
		items: [
			{
				id: candidateIdentity("space_need", refused.source),
				evidence: "space_need",
				source: refused.source,
				reason: "space need requires exactly one applicable deal",
				alternatives: [{ id: refused.id, name: privateName }],
			},
		],
	});
	const summary = {
		deals: [
			{ cohort: "open", parked: false, count: 1 },
			{ cohort: "open", parked: true, count: 1 },
			{ cohort: "closed_won", parked: false, count: 1 },
			{ cohort: "lost", parked: false, count: 1 },
		],
		decisions: [
			{
				cohort: "open",
				parked: false,
				source: "old_system",
				evidence: "space_need",
				disposition: "unresolved",
				count: 1,
			},
			{
				cohort: "outside",
				parked: false,
				source: "old_system",
				evidence: "space_need",
				disposition: "out_of_scope",
				count: 1,
			},
		],
		exceptions: [
			{ issue: "ambiguous_match", owner: "partner", groups: 1, items: 1 },
		],
		unavailable: [
			{
				cohort: "open",
				parked: false,
				source: "old_system",
				reason: "unreadable",
				count: 1,
			},
		],
	};
	assert.deepEqual(report.summary, summary);
	assert.deepEqual(JSON.parse(result.stdout), {
		summary,
		digest: digest(text),
	});
	for (const identifier of [
		...dealIds,
		outside,
		refused.id,
		unknown.id,
		sourceRecord,
		unknown.source.record,
		privateLocator,
		privateName,
		"Sample renamed deal",
	]) {
		assert.ok(
			!result.stdout.includes(identifier),
			`stdout disclosed ${identifier}`,
		);
	}
	assert.deepEqual(
		(await fixture.db.query("select id from space_need")).rows,
		[],
	);
	const repeat = await cliPreview(dir.path, fixture.connectionString, manifest);
	assert.equal(repeat.status, 1, "preview must create the report exclusively");
	assert.equal(await readFile(result.reportPath, "utf8"), text);
});

test("the whole portfolio inserts job-audited rows and preserves state and phase history through partner reads", async (t) => {
	const door = doorTest();
	const { db, fixture, owner, open, expectedScope, action, build } =
		await portfolioFixture(t, door);
	const facts = expectedScope.map(({ deal_id }) =>
		action(deal_id, `Review sample layout for ${deal_id}`),
	);
	const { runner } = await build(facts);
	const phases = async () =>
		(
			await fixture.db.query(
				"select * from deal_phase_change order by deal_id, happened_at",
			)
		).rows;
	const state = async () =>
		(
			await fixture.db.query(
				"select deal_id, cohort, parked, phase from deal_state order by deal_id",
			)
		).rows;
	const phaseBefore = await phases();
	assert.deepEqual(await state(), expectedScope);
	const report = await dryRun(db, runner);
	const cursor = (await fixture.db.query("select max(id) as id from change"))
		.rows[0]?.id;
	assert.ok(cursor);
	const outcomes = await applyReviewed(db, runner, report);
	assert.deepEqual(
		(
			await fixture.db.query(
				"select id, deal_id, what, due_on::text from next_step order by deal_id",
			)
		).rows,
		facts.map(({ id, deal, what, dueOn }) => ({
			id,
			deal_id: deal,
			what,
			due_on: dueOn,
		})),
	);
	assert.deepEqual(
		(
			await fixture.db.query(
				`select table_name, record, action, changed_by_job, changed_by_user_id, changed_for_user_id
		 from change where id > $1 order by new_value->>'deal_id'`,
				[cursor],
			)
		).rows,
		facts.map(({ id }) => ({
			table_name: "next_step",
			record: { id },
			action: "insert",
			changed_by_job: "old_system",
			changed_by_user_id: null,
			changed_for_user_id: null,
		})),
	);
	assert.deepEqual(
		outcomes.map(({ deal, status }) => ({ deal, status })),
		expectedScope.map(({ deal_id }) => ({
			deal: deal_id,
			status: "committed",
		})),
	);
	assert.deepEqual(await state(), expectedScope);
	assert.deepEqual(await phases(), phaseBefore);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2031-05-06T17:00:00Z"),
	});
	await fixture.db.query(await readSchema("partner-auth.sql"));
	await fixture.db.query(
		`insert into doctorcre_auth."user"
		(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ('fixture-partner', $1, 'Sample Partner', 'fixture-partner@example.test', true, now(), now())`,
		[owner],
	);
	await fixture.db.query(`insert into doctorcre_auth.account
		(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ('fixture-partner', 'fixture-partner', 'google', 'fixture-partner', now(), now())`);
	const appOrigin = "https://app.example.test";
	const secret = randomBytes(32).toString("hex");
	const { token } = await withPartnerAuth(
		{ connectionString: door.connectionString, appOrigin, secret },
		async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession("fixture-partner"),
	);
	const signature = createHmac("sha256", secret).update(token).digest("base64");
	const response = await partnerApp.request(
		`${appOrigin}/api/engine/deals/${open}`,
		{
			headers: {
				cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
			},
		},
		{
			DATABASE: { connectionString: door.readerUrl },
			PARTNER_AUTH_DATABASE: { connectionString: door.connectionString },
			PARTNER_APP_ORIGIN: appOrigin,
			PARTNER_AUTH_SECRET: secret,
			DEALS_READ_SCHEMA: "next",
		},
	);
	assert.equal(response.status, 200);
	const detail = z
		.object({
			next_actions: z.array(
				z.object({
					id: z.string(),
					due_on: z.string().nullable(),
				}),
			),
		})
		.parse(await response.json());
	const visible = facts.find(({ deal }) => deal === open);
	assert.ok(visible);
	assert.deepEqual(
		detail.next_actions.find(({ id }) => id === visible.id),
		{ id: visible.id, due_on: visible.dueOn },
	);
	assert.deepEqual(
		(await dryRun(db, runner)).candidates.map(({ state }) => state),
		Array(4).fill("already_present"),
	);
});
