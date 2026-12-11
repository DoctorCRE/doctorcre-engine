import { z } from "zod";
import {
	type ActionChannel,
	type LeadPlayCategory,
	type LeadVertical,
	type LeaseBucket,
	leadPlayCategorySchema,
	leadVerticalSchema,
} from "../../shared/lead-management.ts";

type CandidateFacts = {
	source_row: unknown;
	estimated_lease_on: string | null;
};

const object = z.record(z.string(), z.unknown());
const emailAddress = z.email();
const normalized = (value: string) =>
	value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();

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

const verticals: [LeadVertical, RegExp][] = [
	["dental", /\b(dent\w*|orthodont\w*|dds|dmd)\b/],
	[
		"aprn",
		/\b(aprn|arnp|np|fnp|nurse practitioner|advanced practice registered nurse)\b/,
	],
	[
		"behavioral",
		/\b(behavioral|mental health|psycholog\w*|social work\w*|lcsw|csw|lpc|lmhc|lmft|counsel\w*)\b/,
	],
	[
		"therapy",
		/\b(pt|ot|dpt|physical therap\w*|occupational therap\w*|speech therap\w*|rehab\w*)\b/,
	],
	["optometry", /\b(optometr\w*|opto|od)\b/],
	["chiropractic", /\b(chiro\w*|dc)\b/],
	["podiatry", /\b(podiatr\w*|dpm)\b/],
	["veterinary", /\b(vet\w*|dvm)\b/],
	["medical", /\b(medical|physician|osteopath\w*|md|do|medicine)\b/],
];

function classifyVertical(value: string | null): LeadVertical {
	const canonical = leadVerticalSchema.safeParse(value);
	if (canonical.success) return canonical.data;
	const words = normalized(value ?? "");
	return verticals.find(([, pattern]) => pattern.test(words))?.[0] ?? "other";
}

const plays: [LeadPlayCategory, RegExp][] = [
	["relocating", /\b(relocat\w*|out of state|inbound move\w*)\b/],
	[
		"lease_renewal",
		/\b(lease renew\w*|lease expir\w*|lease event\w*|t[123])\b/,
	],
	["associate", /\bassociate\w*\b/],
	[
		"transition",
		/\b(transition\w*|exit\w*|post sale|retir\w*|winding down|practice sale)\b/,
	],
	[
		"startup",
		/\b(start ?ups?|new entit\w*|new formation\w*|pre entity|new practice)\b/,
	],
	[
		"expansion",
		/\b(expansion|practice owners?|owner occup\w*|institutional|national accounts?|second location|2nd location|additional location)\b/,
	],
];

const stateCode = (value: string | null) => {
	const code = value?.toUpperCase();
	if (code === "FLORIDA") return "FL";
	if (code === "ALABAMA") return "AL";
	return code ?? null;
};

function leaseBucket(estimate: string | null, now: Date): LeaseBucket | null {
	if (!estimate) return null;
	const today = now.toISOString().slice(0, 10);
	if (estimate < today) return "past_due";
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
	if (estimate < anniversary(1)) return "0_12m";
	if (estimate < anniversary(2)) return "12_24m";
	if (estimate < anniversary(3)) return "24_36m";
	return null;
}

export function classifyCandidate(row: CandidateFacts, now: Date) {
	const field = candidateFields(row.source_row);
	const segment = normalized(
		[
			field("segment"),
			field("segment_play"),
			field("occupancy"),
			field("play_category", "play"),
		]
			.filter(Boolean)
			.join(" "),
	);
	const state = stateCode(field("state", "practice_state"));
	const origin = stateCode(
		field("previous_state", "from_state", "origin_state"),
	);
	const relocating = state !== null && origin !== null && state !== origin;
	const explicitPlay = leadPlayCategorySchema.safeParse(
		field("play_category", "play"),
	);
	const play_category: LeadPlayCategory = relocating
		? "relocating"
		: (explicitPlay.data ??
			plays.find(([, pattern]) => pattern.test(segment))?.[0] ??
			(row.estimated_lease_on ? "lease_renewal" : "unclassified"));
	const email =
		emailAddress.safeParse(
			field("email", "email_address", "address")?.toLowerCase(),
		).data ?? null;
	const inPerson =
		play_category === "lease_renewal" ||
		/\b(owner occup\w*|institutional)\b/.test(segment);
	const action_channel: ActionChannel = email
		? "email"
		: inPerson
			? "walk_in"
			: "research";
	return {
		play_category,
		vertical: classifyVertical(
			field("vertical", "specialty", "taxonomy_label"),
		),
		action_channel,
		county: field("county")?.replace(/ county$/i, "") ?? null,
		state,
		city: field("city"),
		email,
		phone: field("phone", "telephone"),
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
