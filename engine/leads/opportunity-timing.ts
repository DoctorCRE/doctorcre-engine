import type {
	LeadOpportunityEvent,
	LeadOpportunityTiming,
} from "../../shared/leads.ts";
import { isCalendarDate } from "../calendar-date.ts";

const INSTANT =
	/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2}):(\d{2}))$/;
const BASES = new Map([
	["nppes", new Set(["enumeration", "registry_update"])],
	["pecos", new Set(["publication"])],
]);

function isInstant(value: string) {
	const match = INSTANT.exec(value);
	return (
		!!match &&
		isCalendarDate(match[1]) &&
		Number(match[2]) < 24 &&
		Number(match[3]) < 60 &&
		Number(match[4]) < 60 &&
		Number(match[5] ?? 0) < 24 &&
		Number(match[6] ?? 0) < 60 &&
		Number.isFinite(Date.parse(value))
	);
}

const isFilled = (value: string) => value.trim().length > 0;

const isEvent = (event: LeadOpportunityEvent) =>
	isCalendarDate(event.date) &&
	isCalendarDate(event.published_on) &&
	isInstant(event.observed_at) &&
	!!BASES.get(event.source)?.has(event.date_basis) &&
	isFilled(event.record_key) &&
	isFilled(event.source_url);

// The SQL fixes every other field, so only stored values can fail the old
// check, and one failure refused the whole board.
export const isServable = (timing: LeadOpportunityTiming) =>
	isInstant(timing.record_added_at) && timing.events.every(isEvent);
