import type { Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../../engine/next-database.d.ts";
import {
	type Candidate,
	day,
	hydrationUuid,
	reviewedFact,
	sourceKey,
	uuid,
} from "./reconcile.ts";

const text = z.string().trim().min(1);
const optionNumber = z.int().min(1).max(32767);
const facts = z.discriminatedUnion("kind", [
	z.strictObject({
		...reviewedFact,
		kind: z.literal("file"),
		id: uuid,
		fileKind: sourceKey,
		name: text,
		key: text,
		contentType: text,
		sha256: z.hash("sha256"),
		bytes: z.int().positive(),
		version: z.int().positive(),
		supersedes: uuid.nullable(),
		note: text.nullable(),
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("lease"),
		id: uuid,
		tenant: uuid,
		property: uuid,
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("lease_version"),
		id: uuid,
		lease: uuid,
		version: z.int().positive(),
		file: uuid,
		executionProof: text.nullable(),
		executedOn: day,
		commencementOn: day.nullable(),
		expirationOn: day,
		terms: z.strictObject({
			rent_per_sf_yr: z.number().nonnegative().optional(),
			nnn_per_sf_yr: z.number().nonnegative().optional(),
			term_months: z.int().positive().optional(),
			ti_per_sf: z.number().nonnegative().optional(),
			free_rent_months: z.number().nonnegative().optional(),
			escalation_pct: z.number().nonnegative().optional(),
			rent_starts_on: day.optional(),
			rent_days_after_delivery: z.int().nonnegative().optional(),
			expense_structure: text.optional(),
			other_terms: text.optional(),
		}),
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("lease_suite"),
		lease: uuid,
		leaseVersion: uuid,
		property: uuid,
		suite: uuid,
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("lease_option"),
		leaseVersion: uuid,
		number: optionNumber,
		optionKind: z.enum(["renewal", "expansion", "early_termination"]),
		noticeOn: day.nullable(),
		terms: text,
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("critical_date"),
		id: uuid.nullable(),
		dateKind: z.enum([
			"loi_expiry",
			"option_notice",
			"lease_commencement",
			"rent_start",
			"lease_end",
			"due_diligence",
			"phase_effective_date",
			"other",
		]),
		dueOn: day,
		label: text,
		offer: uuid.nullable(),
		leaseVersion: uuid.nullable(),
		option: optionNumber.nullable(),
		file: uuid.nullable(),
		note: text.nullable(),
	}),
]);

export type VerifyObject = (key: string) => Promise<{
	sha256: string;
	bytes: number;
	contentType: string | null;
} | null>;
type Evidence = z.infer<typeof facts>;

async function versionOnDeal(
	tx: Transaction<DB>,
	version: string,
	deal: string,
) {
	return tx
		.selectFrom("lease_version as v")
		.innerJoin("lease as l", "l.id", "v.lease_id")
		.select(["l.deal_id", "l.property_id", "l.id as lease", "v.expiration_on"])
		.where("v.id", "=", version)
		.where("l.deal_id", "=", deal)
		.executeTakeFirst();
}

export function evidenceCandidate(
	value: unknown,
	verify: VerifyObject,
	bundle: readonly unknown[],
): Candidate {
	const row = facts.parse(value);
	const { deal, source, vacancy } = row;
	const matching = (pred: (fact: Evidence) => boolean) =>
		bundle.some((raw) => {
			const input = facts.safeParse(raw);
			return input.success && input.data.deal === deal && pred(input.data);
		});
	if (row.kind === "file") {
		const key = { id: row.id };
		const object = { r2_bucket: "deal_documents", r2_key: row.key };
		const sameHash = {
			deal_id: deal,
			r2_bucket: "deal_documents",
			sha256: row.sha256,
		};
		return {
			table: "document",
			deal,
			source,
			key,
			vacancy,
			slots: [object, sameHash],
			after: {
				...key,
				...object,
				deal_id: deal,
				kind: row.fileKind,
				content_type: row.contentType,
				sha256: row.sha256,
				bytes: row.bytes,
				version: row.version,
				supersedes_id: row.supersedes,
				name: row.name,
				note: row.note,
			},
			dependencies: row.supersedes
				? [{ table: "document", key: { id: row.supersedes } }]
				: [],
			check: async (tx) => {
				if ((row.version === 1) !== (row.supersedes === null))
					return {
						state: "unresolved",
						issue: "contradictory_fact",
						reason: "file version and predecessor disagree",
					};
				const earlier =
					row.supersedes &&
					(await tx
						.selectFrom("document")
						.select(["deal_id", "kind", "version"])
						.where("id", "=", row.supersedes)
						.executeTakeFirst());
				if (
					earlier &&
					(earlier.deal_id !== deal ||
						earlier.kind !== row.fileKind ||
						earlier.version !== row.version - 1)
				) {
					return {
						state: "unresolved",
						issue: "contradictory_fact",
						reason: "document predecessor belongs to another file chain",
					};
				}
				const actual = await verify(row.key);
				if (
					actual?.sha256 !== row.sha256 ||
					actual.bytes !== row.bytes ||
					actual.contentType !== row.contentType
				) {
					return {
						state: "unresolved",
						issue: "unverified_source",
						reason: "file bytes, size or content type could not be verified",
					};
				}
			},
		};
	}
	if (row.kind === "lease") {
		const key = { id: row.id };
		return {
			table: "lease",
			deal,
			source,
			key,
			vacancy,
			atomic: `lease:${row.id}`,
			slots: [{ deal_id: deal }],
			after: {
				...key,
				deal_id: deal,
				property_id: row.property,
				party_id: row.tenant,
			},
			dependencies: [
				{
					table: "deal_party",
					key: { deal_id: deal, party_id: row.tenant, role: "client" },
				},
				{
					table: "deal_property",
					key: { deal_id: deal, property_id: row.property },
				},
			],
			check: async (tx) => {
				if (
					await tx
						.selectFrom("lease_version")
						.select("id")
						.where("lease_id", "=", row.id)
						.executeTakeFirst()
				)
					return;
				if (
					!matching(
						(item) =>
							item.kind === "lease_version" &&
							item.lease === row.id &&
							item.version === 1 &&
							item.executionProof !== null,
					)
				)
					return {
						state: "unresolved",
						issue: "missing_prerequisite",
						reason: "lease has no executed first version",
					};
			},
		};
	}
	if (row.kind === "lease_version") {
		const key = { id: row.id };
		const slot = { lease_id: row.lease, version: row.version };
		return {
			table: "lease_version",
			deal,
			source,
			key,
			vacancy,
			...(row.version === 1 ? { atomic: `lease:${row.lease}` } : {}),
			slots: [slot],
			after: {
				...key,
				...slot,
				document_id: row.file,
				executed_on: row.executedOn,
				commencement_on: row.commencementOn,
				expiration_on: row.expirationOn,
				...Object.fromEntries(
					Object.entries(row.terms).filter(([, value]) => value !== undefined),
				),
			},
			dependencies: [
				{ table: "lease", key: { id: row.lease } },
				{ table: "document", key: { id: row.file } },
				...(row.version === 1
					? []
					: [
							{
								table: "lease_version" as const,
								key: { lease_id: row.lease, version: row.version - 1 },
							},
						]),
			],
			check: async (tx) => {
				if (
					!row.executionProof ||
					row.expirationOn < row.executedOn ||
					(row.commencementOn && row.expirationOn <= row.commencementOn)
				)
					return {
						state: "unresolved",
						issue: "unverified_source",
						reason: "lease signature or dates are unresolved",
					};
				const lease = await tx
					.selectFrom("lease")
					.select("deal_id")
					.where("id", "=", row.lease)
					.executeTakeFirst();
				const file = await tx
					.selectFrom("document")
					.select(["deal_id", "kind"])
					.where("id", "=", row.file)
					.executeTakeFirst();
				if (
					(lease && lease.deal_id !== deal) ||
					(file && (file.deal_id !== deal || file.kind !== "lease")) ||
					(!file &&
						!matching(
							(item) =>
								item.kind === "file" &&
								item.id === row.file &&
								item.fileKind === "lease",
						))
				) {
					return {
						state: "unresolved",
						issue: "contradictory_fact",
						reason: "lease and signed document require the same deal",
					};
				}
			},
		};
	}
	if (row.kind === "lease_suite") {
		const key = { lease_version_id: row.leaseVersion, suite_id: row.suite };
		return {
			table: "lease_suite",
			deal,
			source,
			key,
			vacancy,
			after: { ...key, lease_id: row.lease, property_id: row.property },
			dependencies: [{ table: "lease_version", key: { id: row.leaseVersion } }],
			check: async (tx) => {
				const version = await versionOnDeal(tx, row.leaseVersion, deal);
				const pendingVersion = matching(
					(item) =>
						item.kind === "lease_version" &&
						item.id === row.leaseVersion &&
						item.lease === row.lease,
				);
				const suite = await tx
					.selectFrom("suite")
					.select("id")
					.where("id", "=", row.suite)
					.where("property_id", "=", row.property)
					.executeTakeFirst();
				if (
					!suite ||
					(version
						? version.lease !== row.lease ||
							version.property_id !== row.property
						: !pendingVersion)
				) {
					return {
						state: "unresolved",
						issue: "missing_identity",
						reason: "suite has no exact signed lease and property",
					};
				}
			},
		};
	}
	if (row.kind === "lease_option") {
		const key = { lease_version_id: row.leaseVersion, number: row.number };
		return {
			table: "lease_option",
			deal,
			source,
			key,
			vacancy,
			after: {
				...key,
				kind: row.optionKind,
				notice_on: row.noticeOn,
				terms: row.terms,
			},
			dependencies: [{ table: "lease_version", key: { id: row.leaseVersion } }],
			check: async (tx) => {
				if (!row.noticeOn)
					return {
						state: "unresolved",
						issue: "unverified_source",
						reason: "signed option has no unambiguous notice day",
					};
				const version = await versionOnDeal(tx, row.leaseVersion, deal);
				const pendingVersion = matching(
					(item) =>
						item.kind === "lease_version" &&
						item.id === row.leaseVersion &&
						item.expirationOn >= (row.noticeOn ?? ""),
				);
				if (version ? version.expiration_on < row.noticeOn : !pendingVersion) {
					return {
						state: "unresolved",
						issue: "contradictory_fact",
						reason:
							"option needs an exact version and notice no later than expiry",
					};
				}
			},
		};
	}
	const key = { id: row.id ?? hydrationUuid("critical_date", source) };
	const slot = {
		deal_id: deal,
		kind: row.dateKind,
		offer_id: row.offer,
		lease_version_id: row.leaseVersion,
		option_number: row.option,
	};
	return {
		table: "critical_date",
		deal,
		source,
		key,
		vacancy,
		slots:
			row.offer || row.leaseVersion
				? [slot]
				: [{ ...slot, document_id: row.file, due_on: row.dueOn }],
		after: {
			...key,
			...slot,
			due_on: row.dueOn,
			source: row.label,
			document_id: row.file,
			note: row.note,
			status: "proposed",
		},
		dependencies: [
			...(row.file
				? [{ table: "document" as const, key: { id: row.file } }]
				: []),
			...(row.leaseVersion
				? [{ table: "lease_version" as const, key: { id: row.leaseVersion } }]
				: []),
			...(row.leaseVersion && row.option
				? [
						{
							table: "lease_option" as const,
							key: { lease_version_id: row.leaseVersion, number: row.option },
						},
					]
				: []),
		],
		check: async (tx) => {
			if (
				[row.offer, row.leaseVersion, row.file].filter(Boolean).length > 1 ||
				(row.option && !row.leaseVersion)
			) {
				return {
					state: "unresolved",
					issue: "contradictory_fact",
					reason: "date has incompatible evidence anchors",
				};
			}
			if (
				row.offer &&
				!(await tx
					.selectFrom("offer")
					.select("id")
					.where("id", "=", row.offer)
					.where("deal_id", "=", deal)
					.where("status", "=", "open")
					.executeTakeFirst())
			)
				return {
					state: "unresolved",
					issue: "contradictory_fact",
					reason: "offer is not open on this deal",
				};
			if (
				row.file &&
				!(await tx
					.selectFrom("document")
					.select("id")
					.where("id", "=", row.file)
					.where("deal_id", "=", deal)
					.executeTakeFirst()) &&
				!matching((item) => item.kind === "file" && item.id === row.file)
			)
				return {
					state: "unresolved",
					issue: "contradictory_fact",
					reason: "document is outside this deal",
				};
			const existing = await tx
				.selectFrom("critical_date")
				.select("status")
				.where("id", "=", key.id)
				.where("deal_id", "=", deal)
				.executeTakeFirst();
			if (existing && existing.status !== "proposed")
				return {
					state: "protected",
					reason: "an existing milestone already has a decision",
				};
		},
	};
}
