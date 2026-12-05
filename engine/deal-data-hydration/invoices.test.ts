import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempDisposable, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { invoiceCandidate } from "../../scripts/deal-data-hydration/invoices.ts";
import {
	compareCandidate,
	digest,
} from "../../scripts/deal-data-hydration/reconcile.ts";
import { hydrationFixture, portfolioFixture } from "./reconcile.test.ts";

test("an exact expected commission can be saved while a cohort-changing day waits for a partner", async (t) => {
	const { db, deal } = await hydrationFixture(t);
	const source = { kind: "commission", record: deal, revision: "snapshot" };
	const reason = "reviewed amount";
	await db.transaction().execute(async (tx) => {
		const commission = await invoiceCandidate(tx, {
			kind: "commission",
			deal,
			source,
			vacancy: reason,
			expected: 1245.2,
			gross: null,
		});
		assert.equal(
			(await compareCandidate(tx, commission, true)).state,
			"insert",
		);
		const gross = await invoiceCandidate(tx, {
			kind: "commission",
			deal,
			source,
			vacancy: reason,
			expected: null,
			gross: 1245.2,
		});
		assert.match(
			(await compareCandidate(tx, gross, true)).reason,
			/existing ladder/,
		);

		const row = {
			kind: "payment",
			deal,
			source,
			vacancy: reason,
			id: randomUUID(),
			amount: 100.25,
			installment: "contract",
			invoicedOn: null,
			dueOn: null,
			receivedOn: null,
		};
		const exact = await invoiceCandidate(tx, row);
		assert.equal((await compareCandidate(tx, exact, true)).state, "insert");
		const dated = await invoiceCandidate(tx, {
			...row,
			invoicedOn: "2031-05-05",
		});
		assert.match(
			(await compareCandidate(tx, dated, true)).reason,
			/requires the existing partner invoice action/,
		);
		const uncertain = await invoiceCandidate(tx, { ...row, installment: null });
		assert.match(
			(await compareCandidate(tx, uncertain, true)).reason,
			/installment identity/,
		);
	});
});

function runHydration(connectionString: string, ...args: string[]) {
	const buildMetadata = `
		import cp from "node:child_process";
		import { syncBuiltinESMExports } from "node:module";
		const exec = cp.execFileSync;
		cp.execFileSync = (command, args, ...options) => {
			if (command === "git" && args[0] === "diff") return Buffer.alloc(0);
			if (command === "git" && args[0] === "rev-parse") return "synthetic_run_revision";
			return exec(command, args, ...options);
		};
		syncBuiltinESMExports();
	`;
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			`data:text/javascript,${encodeURIComponent(buildMetadata)}`,
			"scripts/deal-data-hydration.ts",
			...args,
		],
		{
			encoding: "utf8",
			timeout: 15_000,
			env: {
				...process.env,
				DEAL_HYDRATION_DATABASE_URL: connectionString,
				R2_ACCOUNT_ID: "",
			},
		},
	);
	assert.ifError(result.error);
	return result;
}

test("CLI preview matches calendar dates on invoice evidence and paid installments", async (t) => {
	const { fixture, closed, build } = await portfolioFixture(t);
	const installment = randomUUID();
	const emailDay = "2031-05-04";
	const receivedOn = "2031-05-05";
	await fixture.db.query(`begin; set local engine.job = 'old_system';
		insert into invoice_email (evidence_ref, sender, deal_name, occurred_at, email_date) values
			('sample-invoice-capture', 'sample@example.test', 'Sample Won Deal', '${emailDay}T12:00:00Z', '${emailDay}');
		insert into commission (deal_id, expected) values ('${closed}', 400);
		insert into commission_payment (id, deal_id, amount, invoiced_on, received_on)
			values ('${installment}', '${closed}', 400, '${emailDay}', '${receivedOn}');
		commit`);
	const source = { kind: "old_system", revision: "sample_revision" };
	const { manifest } = await build([
		{
			kind: "invoice_evidence",
			deal: closed,
			vacancy: "sample independent evidence",
			source: { ...source, record: "sample-invoice-item" },
			ref: "sample-invoice-capture",
			payment: installment,
			emailDay,
		},
		{
			kind: "payment",
			id: installment,
			deal: closed,
			vacancy: "sample independent evidence",
			source: { ...source, record: "sample-paid-installment" },
			installment: "contract",
			amount: 400,
			invoicedOn: emailDay,
			dueOn: null,
			receivedOn,
		},
	]);
	await using dir = await mkdtempDisposable(join(tmpdir(), "hydration-date-"));
	const manifestPath = join(dir.path, "manifest.json");
	const reportPath = join(dir.path, "report.json");
	await writeFile(manifestPath, JSON.stringify(manifest), { mode: 0o600 });

	const result = runHydration(
		fixture.connectionString,
		"preview",
		manifestPath,
		reportPath,
	);

	assert.equal(result.status, 0, result.stderr);
	const report = JSON.parse(await readFile(reportPath, "utf8"));
	assert.partialDeepStrictEqual(
		report.candidates.find(
			({ table }: { table: string }) => table === "invoice_email",
		),
		{
			state: "unresolved",
			issue: "needs_partner_save",
			reason: "captured invoice awaits the existing partner invoice action",
		},
	);
	assert.partialDeepStrictEqual(
		report.candidates.find(
			({ table }: { table: string }) => table === "commission_payment",
		),
		{ state: "already_present", issue: null },
	);
});

test("CLI apply binds manifest bytes and reports committed and stale deals", async (t) => {
	const { fixture, owner, open, closed, build } = await portfolioFixture(t);
	const { manifest } = await build(
		[open, closed].map((deal) => ({
			kind: "commission",
			deal,
			source: { kind: "old_system", record: deal, revision: "sample_revision" },
			vacancy: "sample independent evidence",
			expected: 400,
			gross: null,
		})),
	);
	await using dir = await mkdtempDisposable(join(tmpdir(), "hydration-apply-"));
	const manifestPath = join(dir.path, "manifest.json");
	const reportPath = join(dir.path, "report.json");
	const outcomePath = join(dir.path, "outcome.json");
	const authorizationPath = join(dir.path, "authorization.json");
	const manifestText = JSON.stringify(manifest);
	await writeFile(manifestPath, manifestText, { mode: 0o600 });

	const preview = runHydration(
		fixture.connectionString,
		"preview",
		manifestPath,
		reportPath,
	);
	assert.equal(preview.status, 0, preview.stderr);
	const reportText = await readFile(reportPath, "utf8");
	await writeFile(
		authorizationPath,
		JSON.stringify({
			reportDigest: digest(reportText),
			approval: "sample_approval",
			environment: "rehearsal",
		}),
		{ mode: 0o600 },
	);

	const apply = () =>
		runHydration(
			fixture.connectionString,
			"apply",
			manifestPath,
			reportPath,
			outcomePath,
			authorizationPath,
		);
	await writeFile(manifestPath, `${manifestText}\n`);
	const changedManifest = apply();
	assert.equal(changedManifest.status, 1);
	assert.equal(changedManifest.stdout, "");
	assert.equal(
		changedManifest.stderr,
		"Deal hydration failed. No raw evidence or database error was printed.\n",
	);
	await assert.rejects(stat(outcomePath), { code: "ENOENT" });
	assert.deepEqual(
		(await fixture.db.query("select deal_id from commission")).rows,
		[],
	);

	await writeFile(manifestPath, manifestText);
	await fixture.db.query(`begin; set local engine.user_id = '${owner}';
		insert into commission (deal_id, expected) values ('${closed}', 500);
		commit`);
	const applied = apply();
	assert.equal(applied.status, 1);
	assert.equal(applied.stderr, "");
	assert.deepEqual(JSON.parse(applied.stdout), {
		outcomes: { committed: 1, stale: 1 },
	});
	assert.equal((await stat(outcomePath)).mode & 0o777, 0o600);
	assert.partialDeepStrictEqual(
		JSON.parse(await readFile(outcomePath, "utf8")),
		[
			{ deal: open, status: "committed" },
			{ deal: closed, status: "stale", keys: [] },
		],
	);
	assert.deepEqual(
		(
			await fixture.db.query(
				"select deal_id, expected from commission order by deal_id",
			)
		).rows,
		[
			{ deal_id: open, expected: "400.00" },
			{ deal_id: closed, expected: "500.00" },
		],
	);
});
