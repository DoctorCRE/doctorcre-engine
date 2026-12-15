import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { isCalendarDate, isInstant } from "../calendar-date.ts";
import { invoiceOf, trackerInvoiceStatus } from "./invoice.ts";
import { invoiceStatusOf } from "./invoice-occurrence.ts";
import { forecastChain } from "./plan.ts";

const options = { seed: 20261205 };
const isoDay = (days: number) =>
	new Date(days * 86_400_000).toISOString().slice(0, 10);
const dayNumber = fc.integer({ min: 1, max: 100_000 });
const date = dayNumber.map(isoDay);
const offset = fc.constantFrom("Z", "+00:00", "+05:45", "-03:30", "+14:00");

test("calendar dates and instants accept real dates with explicit time zones", () => {
	fc.assert(
		fc.property(date, offset, (day, zone) => {
			assert.equal(isCalendarDate(day), true);
			assert.equal(isInstant(`${day}T12:34:56.789${zone}`), true);
			assert.equal(isInstant(`${day}T12:34:56.789`), false);
			assert.equal(isInstant(`${day}T12:34:56+05`), false);
		}),
		options,
	);
});

test("calendar dates and instants reject invalid months, days and February 29 outside leap years", () => {
	const year = fc.oneof(
		fc.integer({ min: 1, max: 9_999 }),
		fc.integer({ min: 1, max: 99 }).map((century) => century * 100),
		fc.integer({ min: 1, max: 24 }).map((cycle) => cycle * 400),
	);
	fc.assert(
		fc.property(
			year,
			fc.integer({ min: 13, max: 99 }),
			offset,
			(value, month, zone) => {
				const prefix = String(value).padStart(4, "0");
				const leap =
					value % 4 === 0 && (value % 100 !== 0 || value % 400 === 0);
				const feb29 = `${prefix}-02-29`;
				assert.equal(isCalendarDate(feb29), leap);
				assert.equal(isInstant(`${feb29}T23:59:59${zone}`), leap);
				for (const invalid of [
					`${prefix}-00-01`,
					`${prefix}-${month}-01`,
					`${prefix}-01-00`,
					`${prefix}-04-31`,
					`${prefix}-02-30`,
				]) {
					assert.equal(isCalendarDate(invalid), false);
					assert.equal(isInstant(`${invalid}T00:00:00${zone}`), false);
				}
			},
		),
		options,
	);
});

const cents = fc.integer({ min: 1, max: 999_999_999_999 });
const money = (amount: number) =>
	`${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, "0")}`;

function permutations<T>(items: fc.Arbitrary<T[]>) {
	return items.chain((original) =>
		fc.tuple(
			fc.constant(original),
			fc.shuffledSubarray(original, { minLength: original.length }),
		),
	);
}

test("invoice schedules and allocation use exact cents across installment permutations", () => {
	const installments = fc
		.tuple(
			fc.array(cents, { minLength: 2, maxLength: 12 }),
			fc.constantFrom("none", "some", "all"),
		)
		.map(([amounts, paid]) =>
			amounts.map((amount, index) => ({
				cents: amount,
				received_on:
					paid === "all" || (paid === "some" && index === 0)
						? "2026-12-05"
						: null,
			})),
		);
	fc.assert(
		fc.property(
			permutations(installments),
			fc.constantFrom("complete", "partial", "unknown"),
			fc.boolean(),
			([original, shuffled], schedule, split_ready) => {
				const total = original.reduce((sum, item) => sum + item.cents, 0);
				const gross =
					schedule === "unknown"
						? null
						: money(total + Number(schedule === "partial"));
				const allocation = split_ready ? "ready" : "pending";
				const status = {
					invoiced_on: null,
					schedule,
					received: original.every((item) => item.received_on === null)
						? "none"
						: schedule === "complete" &&
								original.every((item) => item.received_on !== null)
							? "all"
							: "partial",
					allocation,
				};
				for (const order of [original, shuffled]) {
					const facts = {
						gross,
						split_ready,
						occurrences: [],
						installments: order.map(({ cents: amount, received_on }) => ({
							amount: money(amount),
							received_on,
						})),
					};
					assert.deepEqual(invoiceStatusOf(facts), status);
					assert.deepEqual(trackerInvoiceStatus(facts), {
						...status,
						allocation_label: allocation === "pending" ? "split pending" : null,
					});
				}
			},
		),
		options,
	);
});

test("the earliest invoice date survives reordering and can only move earlier as invoices are added", () => {
	fc.assert(
		fc.property(
			permutations(fc.array(dayNumber, { minLength: 1, maxLength: 12 })),
			([days, shuffled]) => {
				const earliest = Math.min(...days);
				const status = (order: number[]) =>
					invoiceStatusOf({
						gross: null,
						split_ready: false,
						installments: [],
						occurrences: order.map((day) => ({ invoiced_on: isoDay(day) })),
					});
				assert.equal(status(days).invoiced_on, isoDay(earliest));
				assert.equal(status(shuffled).invoiced_on, isoDay(earliest));
				assert.equal(
					status([...shuffled, earliest - 1]).invoiced_on,
					isoDay(earliest - 1),
				);
			},
		),
		options,
	);
});

test("each invoice trigger reads its deal milestone and preserves payment facts", () => {
	fc.assert(
		fc.property(
			fc.constantFrom("lease", "renewal", "purchase", "land", null),
			fc.option(date),
			fc.option(date),
			fc.array(fc.tuple(fc.option(date), fc.option(date)), { maxLength: 12 }),
			(type, signed, closed, payments) => {
				const rows = payments.map(([invoiced_on, received_on], index) => ({
					id: `installment-${index}`,
					invoiced_on,
					received_on,
				}));
				const lease = type === "lease" || type === "renewal";
				assert.deepEqual(
					invoiceOf({
						type,
						lease_executed_on: signed,
						closed_on: closed,
						payments: rows,
					}),
					{
						trigger:
							type === null ? null : lease ? "lease_signed" : "purchase_closed",
						triggered_on: type === null ? null : lease ? signed : closed,
						payments: payments.map(([sent_on, paid_on], index) => ({
							id: `installment-${index}`,
							sent_on,
							paid_on,
						})),
					},
				);
			},
		),
		options,
	);
});

test("an unanchored forecast accumulates main work in order up to the signing date", () => {
	fc.assert(
		fc.property(
			dayNumber,
			fc.array(fc.integer({ min: 1, max: 60 }), {
				minLength: 1,
				maxLength: 10,
			}),
			(today, lengths) => {
				type Input = Parameters<typeof forecastChain>[0];
				const steps = lengths.map(
					(typical_days, index): Input["steps"][number] => ({
						todo_key:
							index === lengths.length - 1 ? "executed_lease" : `work-${index}`,
						phase: "legal",
						track: "main",
						completion_mode: "evidence",
						state: "open",
						finished_on: null,
						target_on: null,
						typical_days,
					}),
				);
				const forecast = forecastChain({
					today: isoDay(today),
					cohort: "open",
					parked: false,
					phase: "legal",
					phase_entered_on: null,
					phase_entry_basis: null,
					steps,
				});
				let elapsed = 0;
				assert.deepEqual(
					forecast.rows,
					lengths.map((length, index) => {
						elapsed += length;
						return {
							todo_key: steps[index]?.todo_key,
							on: isoDay(today + elapsed),
							basis: "estimated",
						};
					}),
				);
				assert.equal(forecast.expected_signing_on, isoDay(today + elapsed));
				assert.equal(forecast.gap, null);
				assert.equal(forecast.stale, null);
			},
		),
		options,
	);
});
