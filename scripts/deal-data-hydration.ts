import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { AwsClient } from "aws4fetch";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import {
	countsAsOpenDeal,
	selectNextDeals,
} from "../engine/deals/next-board.ts";
import { lockDeal } from "../engine/deals/next-change.ts";
import type { DB } from "../engine/next-database.d.ts";
import {
	evidenceCandidate,
	type VerifyObject,
} from "./deal-data-hydration/evidence.ts";
import { invoiceCandidate } from "./deal-data-hydration/invoices.ts";
import { linkCandidate } from "./deal-data-hydration/links.ts";
import { legacyStepCandidate } from "./deal-data-hydration/next-steps.ts";
import { planCandidates } from "./deal-data-hydration/plans.ts";
import {
	applyConstraint,
	type Candidate,
	type Cohort,
	candidateIdentity,
	committedAfter,
	compareCandidate,
	type Decision,
	day,
	digest,
	insertCandidate,
	sourceKey,
	targetExists,
	targetIdentity,
	uuid,
} from "./deal-data-hydration/reconcile.ts";
import {
	preflight,
	workflowCandidate,
} from "./deal-data-hydration/workflow.ts";

const factKind = z.object({ kind: sourceKey });
const manifestSchema = z.strictObject({
	sourceSnapshot: sourceKey,
	destination: sourceKey,
	businessDate: day,
	deals: z.array(uuid),
	facts: z.array(z.unknown()),
});
type Manifest = z.infer<typeof manifestSchema>;
type CohortEntry = {
	cohort: Cohort;
	client: string | null;
	account: string | null;
	phase: string | null;
	stepId: string | null;
	stepDay: string | null;
};
type Scope = Record<string, CohortEntry>;
type Prepare = (tx: Transaction<DB>, facts: unknown[]) => Promise<Candidate[]>;
export type Build = {
	manifest: Manifest;
	sourceDigest: string;
	revision: string;
	prepare: Prepare;
	preflight: (tx: Transaction<DB>) => Promise<void>;
};
type Report = Awaited<ReturnType<typeof preview>>;
type ApplyResult = {
	deal: string;
	status: "committed" | "already_committed" | "stale" | "constraint_refusal";
	keys: string[];
	constraint?: string;
};

function cohortOf(scope: Scope, deal: string) {
	return scope[deal]?.cohort ?? null;
}

async function scopeOf(
	tx: Transaction<DB>,
	manifest: Manifest,
): Promise<Scope> {
	if (!manifest.deals.length) return {};
	const board = selectNextDeals(tx, manifest.businessDate)
		.where("d.id", "in", manifest.deals)
		.as("board");
	const rows = await tx
		.selectFrom(board)
		.leftJoinLateral(
			(eb) =>
				eb
					.selectFrom("next_step as step")
					.select([
						"step.id as step_id",
						sql<string | null>`step.due_on::text`.as("step_day"),
					])
					.whereRef("step.deal_id", "=", "board.id")
					.where("step.status", "=", "open")
					.where("step.item_title", "is", null)
					.where("step.call_activity_id", "is", null)
					.orderBy("step.created_at", "desc")
					.orderBy("step.id", "desc")
					.limit(1)
					.as("ordinary"),
			(join) => join.onTrue(),
		)
		.select([
			"board.id",
			"client_id",
			"account_client_id",
			"phase",
			"step_id",
			"step_day",
		])
		.where(countsAsOpenDeal)
		.orderBy("board.id")
		.execute();
	const scope: Scope = {};
	for (const row of rows) {
		scope[row.id] = {
			cohort: row.account_client_id ? "national" : "local",
			client: row.client_id,
			account: row.account_client_id,
			phase: row.phase,
			stepId: row.step_id,
			stepDay: row.step_day,
		};
	}
	return scope;
}

async function compare(
	tx: Transaction<DB>,
	candidates: Candidate[],
	scope: Scope,
) {
	const byTarget = Map.groupBy(candidates, targetIdentity);
	const picked = new Map(
		[...byTarget].flatMap(([key, group]) => {
			const candidate =
				group.find((item) => cohortOf(scope, item.deal)) ?? group[0];
			return candidate ? [[key, candidate]] : [];
		}),
	);
	const dependencyKey = (target: Parameters<typeof targetIdentity>[0]) => {
		const exact = targetIdentity(target);
		if (byTarget.has(exact)) return exact;
		const children = candidates.filter(
			(candidate) =>
				candidate.table === target.table &&
				Object.entries(target.key).every(([field, value]) =>
					isDeepStrictEqual(candidate.after[field], value),
				),
		);
		const match = children[0];
		return children.length === 1 && match ? targetIdentity(match) : exact;
	};
	const bySource = Map.groupBy(candidates, ({ table, source }) =>
		candidateIdentity(table, source),
	);
	const decisions = new Map<string, Decision>();
	const pending = new Set(byTarget.keys());
	const collisions = new Set<string>();
	const currentSlots = new Map<string, string>();
	for (const [key, group] of byTarget) {
		const candidate = picked.get(key);
		if (!candidate || !cohortOf(scope, candidate.deal)) continue;
		if (
			group.length > 1 ||
			(bySource.get(candidateIdentity(candidate.table, candidate.source))
				?.length ?? 0) > 1
		) {
			collisions.add(key);
		}
		for (const slot of candidate.slots ?? []) {
			const id = targetIdentity({ table: candidate.table, key: slot });
			const other = currentSlots.get(id);
			if (other && other !== key) {
				collisions.add(key);
				collisions.add(other);
			}
			currentSlots.set(id, key);
		}
	}
	while (pending.size) {
		let moved = false;
		for (const key of pending) {
			const candidate = picked.get(key);
			if (!candidate) continue;
			const dependencies = candidate.dependencies ?? [];
			if (dependencies.some((parent) => pending.has(dependencyKey(parent))))
				continue;
			const decision = await compareCandidate(
				tx,
				candidate,
				cohortOf(scope, candidate.deal),
				collisions.has(key),
			);
			if (decision.state === "insert") {
				for (const parent of dependencies) {
					const dependency = decisions.get(dependencyKey(parent));
					if (
						dependency?.state === "already_present" ||
						(dependency?.state === "insert" &&
							dependency.deal === candidate.deal) ||
						(!dependency && (await targetExists(tx, parent)))
					)
						continue;
					decision.state = "unresolved";
					decision.reason = `missing prerequisite ${targetIdentity(parent)}`;
					decision.owner = "operator";
					break;
				}
			}
			decisions.set(key, decision);
			pending.delete(key);
			moved = true;
		}
		if (!moved) {
			for (const key of pending) {
				const candidate = picked.get(key);
				if (!candidate) continue;
				const decision = await compareCandidate(
					tx,
					candidate,
					cohortOf(scope, candidate.deal),
					true,
				);
				decisions.set(key, {
					...decision,
					reason: "cyclic or blocked dependency",
				});
			}
			break;
		}
	}
	const atomic = Map.groupBy(
		[...decisions.values()].filter((row) => row.atomic),
		(row) => `${row.deal}/${row.atomic}`,
	);
	let changed = true;
	while (changed) {
		changed = false;
		for (const row of decisions.values()) {
			if (row.state !== "insert") continue;
			const blocked =
				atomic
					.get(`${row.deal}/${row.atomic}`)
					?.find(
						(sibling) =>
							sibling.state !== "insert" && sibling.state !== "already_present",
					) ??
				row.dependencies
					?.map((parent) => decisions.get(dependencyKey(parent)))
					.find(
						(parent) =>
							parent &&
							parent.state !== "insert" &&
							parent.state !== "already_present",
					);
			if (blocked) {
				row.state = "unresolved";
				row.reason = `missing prerequisite ${targetIdentity(blocked)}`;
				row.owner = "operator";
				changed = true;
			}
		}
	}
	return [...decisions.values()];
}

async function databaseIdentity(tx: Transaction<DB>) {
	const result = await sql<{
		name: string;
	}>`select current_database() as name`.execute(tx);
	return result.rows[0]?.name;
}

async function preview(tx: Transaction<DB>, build: Build) {
	if (
		(await databaseIdentity(tx)) !==
		build.manifest.destination.split("/").at(-1)
	)
		throw new Error("Destination identity mismatch");
	await build.preflight(tx);
	const scope = await scopeOf(tx, build.manifest);
	const candidates = await build.prepare(tx, build.manifest.facts);
	const decisions = await compare(tx, candidates, scope);
	const groups: Record<string, number> = {};
	for (const row of decisions) {
		const group = [row.cohort ?? "outside", row.table, row.state].join("/");
		groups[group] = (groups[group] ?? 0) + 1;
	}
	const coverage = (["local", "national"] satisfies Cohort[]).map((cohort) => {
		const eligible = Object.values(scope).filter(
			(entry) => entry.cohort === cohort,
		);
		const covered = eligible.filter(
			(entry) => entry.stepId && entry.stepDay,
		).length;
		return {
			cohort,
			eligible: eligible.length,
			covered,
			missing: eligible.length - covered,
		};
	});
	return {
		sourceSnapshot: build.manifest.sourceSnapshot,
		sourceDigest: build.sourceDigest,
		revision: build.revision,
		destination: build.manifest.destination,
		businessDate: build.manifest.businessDate,
		scope,
		candidates: decisions,
		groups,
		coverage,
		rawFacts: build.manifest.facts.length,
		rawCandidates: candidates.reduce(
			(count, candidate) => count + 1 + (candidate.aliases?.length ?? 0),
			0,
		),
	};
}

export function dryRun(db: Kysely<DB>, build: Build) {
	return db
		.transaction()
		.setAccessMode("read only")
		.setIsolationLevel("repeatable read")
		.execute((tx) => preview(tx, build));
}

function sameEligibility(
	before: CohortEntry | undefined,
	after: CohortEntry | undefined,
) {
	return (
		before &&
		after &&
		before.cohort === after.cohort &&
		before.client === after.client &&
		before.account === after.account &&
		before.phase === after.phase
	);
}

async function lockShared(tx: Transaction<DB>, candidates: Candidate[]) {
	const keys = new Set<string>();
	for (const candidate of candidates) {
		if (candidate.table === "deal_party") {
			keys.add(
				`deal_party ${candidate.deal} ${candidate.key.party_id} ${candidate.key.role}`,
			);
		}
		if (candidate.table === "party_link")
			for (const party of [
				candidate.after.party_id,
				candidate.after.other_party_id,
			]) {
				keys.add(`party_link ${party}`);
			}
	}
	for (const key of [...keys].sort()) {
		await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
			tx,
		);
	}
}

class StaleDeal extends Error {}

export async function applyReviewed(
	db: Kysely<DB>,
	build: Build,
	report: Report,
) {
	if (
		report.sourceDigest !== build.sourceDigest ||
		report.revision !== build.revision ||
		report.destination !== build.manifest.destination ||
		report.sourceSnapshot !== build.manifest.sourceSnapshot ||
		report.businessDate !== build.manifest.businessDate
	)
		throw new Error("Reviewed manifest or build differs");
	return db.connection().execute(async (conn) => {
		await sql`select pg_advisory_lock(hashtextextended('doctorcre deal hydration', 0))`.execute(
			conn,
		);
		try {
			await conn
				.transaction()
				.setAccessMode("read only")
				.execute(async (tx) => {
					if (
						(await databaseIdentity(tx)) !==
						report.destination.split("/").at(-1)
					)
						throw new Error("Destination identity mismatch");
					await build.preflight(tx);
				});
			const outcomes: ApplyResult[] = [];
			const deals = Map.groupBy(
				report.candidates.filter((candidate) => candidate.state === "insert"),
				(row) => row.deal,
			);
			for (const [deal, planned] of [...deals].sort(([a], [b]) =>
				a.localeCompare(b),
			)) {
				try {
					const outcome = await conn
						.transaction()
						.execute(async (tx): Promise<ApplyResult> => {
							if (
								!(await tx
									.selectFrom("deal")
									.select("id")
									.where("id", "=", deal)
									.executeTakeFirst())
							)
								throw new StaleDeal();
							await lockDeal(tx, deal);
							await build.preflight(tx);
							const scope = await scopeOf(tx, {
								...build.manifest,
								deals: [deal],
							});
							if (!sameEligibility(report.scope[deal], scope[deal]))
								throw new StaleDeal();
							const candidates = await build.prepare(tx, build.manifest.facts);
							await lockShared(
								tx,
								candidates.filter((row) => row.deal === deal),
							);
							const lockedCandidates = await build.prepare(
								tx,
								build.manifest.facts,
							);
							const current = await compare(tx, lockedCandidates, {
								...report.scope,
								...scope,
							});
							const byTarget = new Map(
								lockedCandidates.map((candidate) => [
									targetIdentity(candidate),
									candidate,
								]),
							);
							const plannedKeys = new Set(planned.map(targetIdentity));
							const writes: Candidate[] = [];
							const recovered: string[] = [];
							for (const review of planned) {
								const key = targetIdentity(review);
								const candidate = byTarget.get(key);
								const next = current.find((row) => targetIdentity(row) === key);
								if (
									!candidate ||
									!next ||
									next.id !== review.id ||
									(next.state !== "insert" &&
										next.state !== "already_present") ||
									!isDeepStrictEqual(next.after, review.after) ||
									!isDeepStrictEqual(next.source, review.source) ||
									!isDeepStrictEqual(next.dependencies, review.dependencies)
								)
									throw new StaleDeal();
								if (
									next.state === "already_present" &&
									(await committedAfter(tx, candidate, review))
								)
									recovered.push(key);
								else if (!isDeepStrictEqual(next, review))
									throw new StaleDeal();
							}
							if (recovered.length) {
								if (recovered.length !== planned.length) throw new StaleDeal();
								return { deal, status: "already_committed", keys: recovered };
							}
							for (const candidate of current) {
								if (!plannedKeys.has(targetIdentity(candidate))) continue;
								const write = byTarget.get(targetIdentity(candidate));
								if (write) writes.push(write);
							}
							await sql`select set_config('engine.user_id', '', true), set_config('engine.job', 'old_system', true)`.execute(
								tx,
							);
							for (const write of writes) await insertCandidate(tx, write);
							if (
								!sameEligibility(
									scope[deal],
									(await scopeOf(tx, { ...build.manifest, deals: [deal] }))[
										deal
									],
								)
							)
								throw new StaleDeal();
							return {
								deal,
								status: "committed",
								keys: writes.map(targetIdentity),
							};
						});
					outcomes.push(outcome);
				} catch (error) {
					if (error instanceof StaleDeal)
						outcomes.push({ deal, status: "stale", keys: [] });
					else {
						const constraint = applyConstraint(error);
						if (!constraint) throw error;
						outcomes.push({
							deal,
							status: "constraint_refusal",
							keys: [],
							constraint,
						});
					}
				}
			}
			return outcomes;
		} finally {
			await sql`select pg_advisory_unlock(hashtextextended('doctorcre deal hydration', 0))`.execute(
				conn,
			);
		}
	});
}

export function prepareHydration(verifyObject: VerifyObject): Prepare {
	return async (tx, facts) => {
		const candidates: Candidate[] = [];
		const properties = new Map<string, Candidate>();
		for (const fact of facts) {
			const { kind } = factKind.parse(fact);
			switch (kind) {
				case "plan_target":
				case "workflow_confirmation":
				case "workflow_settlement":
					candidates.push(workflowCandidate(fact));
					break;
				case "legacy_action":
				case "legacy_note":
				case "mail_action":
					candidates.push(await legacyStepCandidate(tx, fact));
					break;
				case "property_link": {
					const candidate = await linkCandidate(tx, fact);
					const id = targetIdentity(candidate);
					const prior = properties.get(id);
					if (prior && prior.vacancy === candidate.vacancy) {
						prior.aliases = [...(prior.aliases ?? []), candidate.source];
					} else {
						properties.set(id, candidate);
						candidates.push(candidate);
					}
					break;
				}
				case "participant":
				case "relationship":
					candidates.push(await linkCandidate(tx, fact));
					break;
				case "file":
				case "lease":
				case "lease_version":
				case "lease_suite":
				case "lease_option":
				case "critical_date":
					candidates.push(evidenceCandidate(fact, verifyObject, facts));
					break;
				case "commission":
				case "payment":
				case "invoice_evidence":
					candidates.push(await invoiceCandidate(tx, fact));
					break;
				case "space_need":
				case "tour":
					candidates.push(...planCandidates(fact));
					break;
				default:
					throw new Error("Unknown hydration evidence kind");
			}
		}
		return candidates;
	};
}

function objectReader(): VerifyObject {
	const { R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } =
		process.env;
	if (
		!R2_ACCOUNT_ID ||
		!R2_BUCKET ||
		!R2_ACCESS_KEY_ID ||
		!R2_SECRET_ACCESS_KEY
	)
		return async () => null;
	const r2 = new AwsClient({
		accessKeyId: R2_ACCESS_KEY_ID,
		secretAccessKey: R2_SECRET_ACCESS_KEY,
		service: "s3",
		region: "auto",
	});
	return async (key) => {
		const path = [R2_BUCKET, ...key.split("/")]
			.map(encodeURIComponent)
			.join("/");
		const response = await r2.fetch(
			`https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${path}`,
		);
		if (!response.ok || !response.body) {
			await response.body?.cancel();
			return null;
		}
		const reader = response.body.getReader();
		const hash = createHash("sha256");
		let bytes = 0;
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			hash.update(chunk.value);
			bytes += chunk.value.byteLength;
		}
		return {
			sha256: hash.digest("hex"),
			bytes,
			contentType: response.headers.get("content-type"),
		};
	};
}

const authorizationSchema = z.strictObject({
	reportDigest: z.hash("sha256"),
	approval: sourceKey,
	environment: z.enum(["rehearsal", "production"]),
	restorePoint: sourceKey.optional(),
	quietWindow: sourceKey.optional(),
});

// Invoked with explicit paths in restricted storage. stdout carries evidence-free counts only.
async function main() {
	const [
		mode,
		manifestPath,
		reviewedPath,
		outputPath,
		authorizationPath,
		extra,
	] = process.argv.slice(2);
	const url = process.env.DEAL_HYDRATION_DATABASE_URL;
	if (
		!url ||
		extra ||
		!manifestPath ||
		!reviewedPath ||
		(mode === "apply"
			? !outputPath || !authorizationPath
			: mode !== "preview" || outputPath || authorizationPath)
	) {
		throw new Error(
			"Use preview MANIFEST REPORT or apply MANIFEST REPORT OUTCOME AUTHORIZATION",
		);
	}
	const source = await readFile(manifestPath);
	const manifest = manifestSchema.parse(JSON.parse(source.toString()));
	const endpoint = new URL(url);
	const name = decodeURIComponent(endpoint.pathname.slice(1));
	if (
		`${endpoint.hostname}:${endpoint.port || "5432"}/${name}` !==
		manifest.destination
	) {
		throw new Error("Connection does not identify the reviewed destination");
	}
	execFileSync("git", ["diff", "--quiet", "HEAD"]);
	const build: Build = {
		manifest,
		sourceDigest: digest(source),
		revision: execFileSync("git", ["rev-parse", "HEAD"], {
			encoding: "utf8",
		}).trim(),
		prepare: prepareHydration(objectReader()),
		preflight,
	};
	const db = new Kysely<DB>({
		dialect: new PostgresDialect({
			pool: new pg.Pool({
				connectionString: url,
				options: "-c search_path=next,pg_temp -c timezone=UTC",
			}),
		}),
	});
	try {
		if (mode === "preview") {
			const report = await dryRun(db, build);
			const text = JSON.stringify(report);
			await writeFile(reviewedPath, text, { mode: 0o600, flag: "wx" });
			process.stdout.write(
				JSON.stringify({
					groups: report.groups,
					coverage: report.coverage,
					digest: digest(text),
				}) + "\n",
			);
		} else if (outputPath && authorizationPath) {
			const text = await readFile(reviewedPath, "utf8");
			const authorization = authorizationSchema.parse(
				JSON.parse(await readFile(authorizationPath, "utf8")),
			);
			if (
				digest(text) !== authorization.reportDigest ||
				(authorization.environment === "production" &&
					(!authorization.restorePoint || !authorization.quietWindow))
			) {
				throw new Error("Approved report or release prerequisites differ");
			}
			// The private authorization pins the exact bytes written by preview.
			const report: Report = JSON.parse(text);
			const results = await applyReviewed(db, build, report);
			await writeFile(outputPath, JSON.stringify(results), {
				mode: 0o600,
				flag: "wx",
			});
			const counts = Object.fromEntries(
				[...Map.groupBy(results, (row) => row.status)].map(([status, rows]) => [
					status,
					rows.length,
				]),
			);
			process.stdout.write(JSON.stringify({ outcomes: counts }) + "\n");
			if (
				results.some(
					(row) =>
						row.status === "stale" || row.status === "constraint_refusal",
				)
			)
				process.exitCode = 1;
		}
	} finally {
		await db.destroy();
	}
}

if (import.meta.main)
	await main().catch(() => {
		process.stderr.write(
			"Deal hydration failed. No raw evidence or database error was printed.\n",
		);
		process.exitCode = 1;
	});
