import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceStatusOf } from "./invoice-occurrence.ts";

test("Cedar's paid installment leaves the fee and split pending", () => {
	const cedarMoney = {
		gross: null,
		split_ready: false,
		occurrences: [
			{
				invoiced_on: "2026-11-02",
				source_kind: "imported",
				payment_id: null,
			},
			{
				invoiced_on: "2026-11-09",
				source_kind: "installment",
				payment_id: "00000000-0000-4000-8000-0000000000p1",
			},
		],
		installments: [
			{
				id: "00000000-0000-4000-8000-0000000000p1",
				amount: "12500.00",
				invoiced_on: "2026-11-09",
				received_on: "2026-11-30",
			},
		],
	};
	const input = structuredClone(cedarMoney);
	assert.deepEqual(invoiceStatusOf(input), {
		invoiced_on: "2026-11-02",
		schedule: "unknown",
		received: "partial",
		allocation: "pending",
	});
	assert.deepEqual(input, cedarMoney);
});

test("fee receipt needs a complete schedule and every receipt", () => {
	const installments = [
		{
			id: "first",
			amount: "0.10",
			invoiced_on: "2026-11-09",
			received_on: "2026-11-30",
		},
		{
			id: "second",
			amount: "0.21",
			invoiced_on: "2026-11-10",
			received_on: "2026-12-01",
		},
	] as const;
	const facts = {
		gross: "0.31",
		split_ready: true,
		installments,
		occurrences: [],
	};
	assert.deepEqual(invoiceStatusOf(facts), {
		invoiced_on: null,
		schedule: "complete",
		received: "all",
		allocation: "ready",
	});
	assert.equal(
		invoiceStatusOf({ ...facts, gross: "0.40" }).received,
		"partial",
	);
	assert.equal(
		invoiceStatusOf({
			...facts,
			installments: installments.map((p) => ({ ...p, received_on: null })),
		}).received,
		"none",
	);
	assert.equal(
		invoiceStatusOf({
			...facts,
			installments: [
				installments[0],
				{ ...installments[1], received_on: null },
			],
		}).received,
		"partial",
	);
});
