import { z } from "zod";
import type { LeaseBucket } from "../../shared/lead-management.ts";
import { prospectPhoneFields } from "../prospect-eligibility.ts";

type CandidateFacts = {
	source_row: unknown;
	estimated_lease_on: string | null;
};

const object = z.record(z.string(), z.unknown());
const emailAddress = z.email();
export function candidateFields(source: unknown) {
	const row = object.safeParse(source).data ?? {};
	const pool = object.safeParse(row.pool).data ?? {};
	const original = object.safeParse(row.row).data ?? {};
	return (...keys: string[]) => {
		for (const record of [row, pool, original]) {
			for (const key of keys) {
				const value = record[key];
				if (typeof value === "string" && value.trim()) return value.trim();
			}
		}
		return null;
	};
}

export function leaseDates(now: Date) {
	const start = now.toISOString().slice(0, 10);
	const anniversary = (years: number) =>
		new Date(
			Date.UTC(
				now.getUTCFullYear() + years,
				now.getUTCMonth(),
				now.getUTCDate(),
			),
		)
			.toISOString()
			.slice(0, 10);
	return {
		start,
		endYearOne: anniversary(1),
		endYearTwo: anniversary(2),
		endYearThree: anniversary(3),
	};
}

function leaseBucket(estimate: string | null, now: Date): LeaseBucket | null {
	if (!estimate) return null;
	const { start, endYearOne, endYearTwo, endYearThree } = leaseDates(now);
	if (estimate < start) return "past_due";
	if (estimate < endYearOne) return "0_12m";
	if (estimate < endYearTwo) return "12_24m";
	if (estimate < endYearThree) return "24_36m";
	return null;
}

export function classifyCandidate(row: CandidateFacts, now: Date) {
	const field = candidateFields(row.source_row);
	const email =
		emailAddress.safeParse(
			field("email", "email_address", "address")?.toLowerCase(),
		).data ?? null;
	return {
		email,
		phone: field(...prospectPhoneFields),
		practice_name:
			field("practice_name", "org_name", "organization_name") ??
			(field("occupancy") ? field("name") : null),
		lease_bucket: leaseBucket(row.estimated_lease_on, now),
	};
}

export function contactPhone(phone: string | null) {
	const digits = phone?.replace(/\D/g, "");
	if (!digits) return null;
	if (phone?.startsWith("+")) return `+${digits}`;
	if (digits.length === 10) return `+1${digits}`;
	return digits.length === 11 && digits.startsWith("1") ? `+${digits}` : null;
}
