import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { invoiceCandidate } from "../../scripts/deal-data-hydration/invoices.ts";
import { compareCandidate } from "../../scripts/deal-data-hydration/reconcile.ts";
import { hydrationFixture } from "./reconcile.test.ts";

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
			(await compareCandidate(tx, commission, "local")).state,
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
			(await compareCandidate(tx, gross, "local")).reason,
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
		assert.equal((await compareCandidate(tx, exact, "local")).state, "insert");
		const dated = await invoiceCandidate(tx, {
			...row,
			invoicedOn: "2031-05-05",
		});
		assert.match(
			(await compareCandidate(tx, dated, "local")).reason,
			/requires the existing partner invoice action/,
		);
		const uncertain = await invoiceCandidate(tx, { ...row, installment: null });
		assert.match(
			(await compareCandidate(tx, uncertain, "local")).reason,
			/installment identity/,
		);
	});
});
