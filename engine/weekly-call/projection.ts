import { createHash } from "node:crypto";
import type { z } from "zod";
import { weeklyPacket } from "../../shared/weekly-update.ts";
import type { Detail, Evidence, SourceRef } from "./evidence.ts";
import type { Membership, Reader, VendorRole } from "./readers.ts";

export type WeeklyPacket = z.infer<typeof weeklyPacket>;
export type VerifiedPacket = Extract<WeeklyPacket, { state: "verified" }>;
export const weeklyFact = weeklyPacket.options[1].shape.facts.element;
export type Fact = z.infer<typeof weeklyFact>;

// Bump when the disclosure rules change, so every prepared basis goes stale.
const WEEKLY_POLICY = "weekly-disclosure.v1";

// What a client may learn about progress. Phase and document classes outside
// these lists, such as a lost deal or an invoice, stay internal.
const CLIENT_PHASES = [
	"pending",
	"research",
	"site_selection",
	"negotiation",
	"legal",
	"due_diligence",
	"closing",
	"closed",
] as const;
const CLIENT_DOCUMENTS = ["loi", "counter", "lease", "amendment"] as const;
// Each verified date reaches only the vendor whose work depends on it.
const SCHEDULE_READERS = {
	financing_deadline: ["lender"],
	site_access: ["contractor"],
	plan_due: ["architect"],
	document_review: ["attorney"],
} as const satisfies Record<string, readonly VendorRole[]>;
export type ClientPhase = (typeof CLIENT_PHASES)[number];
export type ClientDocument = (typeof CLIENT_DOCUMENTS)[number];
export type ScheduleKind = keyof typeof SCHEDULE_READERS;

const listed = <T extends string>(list: readonly T[], value: string) =>
	list.some((item) => item === value);
const isScheduleKind = (value: string): value is ScheduleKind =>
	Object.hasOwn(SCHEDULE_READERS, value);

function disclose(fact: Fact, reader: Reader): boolean {
	if (fact.kind === "request")
		return fact.party_id === reader.party_id && fact.role === reader.role;
	if (fact.kind === "schedule")
		return (
			isScheduleKind(fact.date_kind) &&
			(reader.audience === "client" ||
				listed<VendorRole>(SCHEDULE_READERS[fact.date_kind], reader.role))
		);
	if (reader.audience === "vendor") return false;
	if (fact.kind === "phase") return listed(CLIENT_PHASES, fact.phase);
	if (fact.kind === "document")
		return listed(CLIENT_DOCUMENTS, fact.document_kind);
	return true;
}

const fresh = ({ state }: Evidence) =>
	state === "added" || state === "changed" || state === "current";

// A request belongs to one relationship on the deal, never a guess between two.
function onlyRole(memberships: readonly Membership[], party: string) {
	const roles = memberships.filter(({ party_id }) => party_id === party);
	return roles.length === 1 ? roles[0]?.role : undefined;
}

// Current, unambiguous structured statuses project directly.
function structuredFact(
	source: SourceRef,
	detail: Detail,
	memberships: readonly Membership[],
): Fact | undefined {
	switch (detail.kind) {
		case "tour_plan":
			return detail.status === "unknown"
				? undefined
				: { kind: "tour", source, status: detail.status, on: detail.on };
		case "offer":
			return detail.latest &&
				detail.status !== "unknown" &&
				detail.status !== "superseded"
				? { kind: "offer", source, status: detail.status }
				: undefined;
		case "deal_phase_change":
			return detail.latest
				? { kind: "phase", source, phase: detail.phase }
				: undefined;
		case "document":
			return detail.superseded
				? undefined
				: {
						kind: "document",
						source,
						document_kind: detail.document_kind,
						status: detail.version > 1 ? "replaced" : "added",
					};
		case "next_step": {
			const party = detail.owner_party_id;
			const role = party ? onlyRole(memberships, party) : undefined;
			const parsed =
				party && role && detail.status === "open"
					? weeklyFact.safeParse({
							kind: "request",
							source,
							role,
							party_id: party,
							due_on: detail.due_on,
						})
					: undefined;
			return parsed?.success ? parsed.data : undefined;
		}
		default:
			return undefined;
	}
}

export function structuredFacts(
	evidence: readonly Evidence[],
	memberships: readonly Membership[],
): Fact[] {
	return evidence.flatMap((item) => {
		const fact =
			item.detail && fresh(item)
				? structuredFact(item.source, item.detail, memberships)
				: undefined;
		return fact ? [fact] : [];
	});
}

const sameSource = (a: SourceRef, b: SourceRef) =>
	a.kind === b.kind && a.id === b.id && a.revision === b.revision;

// A partner's typed assertion stands only on unstructured words from this
// week's evidence, and multi-deal text only through its confirmed span.
export function confirmable(fact: Fact, evidence: readonly Evidence[]) {
	if (fact.kind !== "schedule" && fact.kind !== "request") return false;
	if (fact.kind === "schedule" && !isScheduleKind(fact.date_kind)) return false;
	const item = evidence.find(({ source }) => sameSource(source, fact.source));
	if (!item?.detail || !fresh(item)) return false;
	const { detail } = item;
	return (
		detail.kind === "weekly_call_excerpt" ||
		((detail.kind === "activity" || detail.kind === "email") &&
			detail.deals === 1)
	);
}

export type Basis = {
	call_id: string;
	cutoff: string;
	deal_id: string;
	owner: string;
	evidence: readonly Evidence[];
};

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sourceKey = ({ kind, id, revision }: SourceRef) =>
	`${kind}:${id}:${revision}`;

// Binds the copy to everything that decided it; any change makes it stale.
export function basisDigest(basis: Basis, reader: Reader, facts: Fact[]) {
	const canonical = JSON.stringify([
		WEEKLY_POLICY,
		basis.call_id,
		basis.cutoff,
		basis.deal_id,
		basis.owner,
		[
			reader.audience,
			reader.role,
			reader.party_id,
			reader.contact_id,
			reader.address,
			reader.cc,
		],
		basis.evidence
			.map((item) => `${item.state}:${sourceKey(item.source)}`)
			.sort(order),
		facts.map((fact) => JSON.stringify(fact)).sort(order),
	]);
	return createHash("sha256").update(canonical).digest("hex");
}

// Each reader gets an independent packet built from verified facts, never a
// redacted copy of another reader's.
export function project(
	basis: Basis & { complete: boolean },
	reader: Reader,
	facts: readonly Fact[],
): WeeklyPacket {
	if (!basis.complete)
		return { state: "blocked", reason: "incomplete_evidence" };
	const allowed = facts.filter((fact) => disclose(fact, reader));
	if (allowed.length === 0)
		return { state: "blocked", reason: "no_eligible_fact" };
	const { audience, role, party_id, contact_id } = reader;
	return weeklyPacket.parse({
		state: "verified",
		audience,
		role,
		party_id,
		contact_id,
		basis: basisDigest(basis, reader, allowed),
		facts: allowed,
	});
}
