import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { z } from "zod";
import { digest } from "../../scripts/deal-data-hydration/reconcile.ts";
import { preflight } from "../../scripts/deal-data-hydration/workflow.ts";
import {
	applyReviewed,
	type Build,
	dryRun,
	prepareHydration,
} from "../../scripts/deal-data-hydration.ts";
import type { DB } from "../next-database.d.ts";
import { readSchema, useFixturePartners } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import worker from "../test-worker.ts";
import { seedHydration } from "./reconcile.test.ts";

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
	await useFixturePartners(door.db);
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
		insert into app_user (id,slug) values ('${otherPartner}','partner_b');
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
	const path = new URL(door.connectionString).pathname.slice(1);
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
	const build: Build = {
		manifest: {
			deals: [deal, failing, closed],
			businessDate: "2031-05-06",
			destination: path,
			sourceSnapshot: "snapshot",
			facts,
		},
		revision: "checked-head",
		sourceDigest: digest("snapshot"),
		prepare: prepareHydration(async (key) =>
			key === "example/lease"
				? exact
				: key === "example/amendment"
					? { ...exact, bytes: 24, sha256: digest("Example signed amendment") }
					: null,
		),
		preflight,
	};
	const before = await dryRun(db, build);
	assert.deepEqual(
		before.coverage.map((entry) => entry.eligible),
		[1, 1],
	);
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
		after.coverage.map((entry) => entry.covered),
		[1, 1],
	);
	assert.equal(
		after.candidates.filter((entry) => entry.state === "insert").length,
		0,
	);
	assert.deepEqual(
		(await applyReviewed(db, build, before)).map(({ status }) => status),
		["already_committed", "already_committed"],
	);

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
