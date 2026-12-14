import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { AwsClient } from "aws4fetch";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import { selectNextDeals } from "../engine/deals/next-board.ts";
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
	bundleOutcome,
	exceptionGroups,
	pinDifferences,
	portfolioSummary,
	type RulePins,
	type Scope,
} from "./deal-data-hydration/portfolio.ts";
import {
	applyConstraint,
	type Candidate,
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
const sourceKind = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const sha256 = z.hash("sha256");
const referencedSource = z.object({ source: z.object({ kind: sourceKind }) });
const manifestSchema = z
	.strictObject({
		sourceSnapshot: sourceKey,
		destination: sourceKey,
		businessDate: day,
		cutoff: z.iso.datetime({ offset: true }),
		rules: z.strictObject({
			workflows: z.array(
				z.strictObject({ workflow: uuid, version: z.int().positive() }),
			),
			link: sha256,
			parse: sha256,
		}),
		sources: z.array(z.strictObject({ kind: sourceKind, digest: sha256 })),
		unavailable: z.array(
			z.strictObject({
				deal: uuid,
				source: sourceKind,
				reason: z.enum(["unreadable", "out_of_retention", "unsupported"]),
				locator: z.string().min(1),
			}),
		),
		facts: z.array(z.unknown()),
	})
	.refine(({ sources, facts, unavailable }) => {
		const kinds = new Set(sources.map(({ kind }) => kind));
		return (
			kinds.size === sources.length &&
			unavailable.every(({ source }) => kinds.has(source)) &&
			facts.every((fact) => {
				const source = referencedSource.safeParse(fact);
				return source.success && kinds.has(source.data.source.kind);
			})
		);
	}, "Each fact and gap must name one listed source");
type Manifest = z.infer<typeof manifestSchema>;
type Prepare = (tx: Transaction<DB>, facts: unknown[]) => Promise<Candidate[]>;
export type Build = {
	manifest: Manifest;
	sourceDigest: string;
	revision: string;
	code: Pick<RulePins, "link" | "parse">;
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

const dealCohort = z.enum(["open", "closed_won", "lost"]);

async function scopeOf(
	tx: Transaction<DB>,
	businessDate: string,
	deal?: string,
): Promise<Scope> {
	const board = selectNextDeals(tx, businessDate)
		.clearSelect()
		.select(["d.id", "c.party_id as client_id", "a.account_client_id"])
		.as("board");
	const portfolio = tx
		.selectFrom("deal_state as state")
		.leftJoin(board, "board.id", "state.deal_id")
		.select([
			"state.deal_id",
			"state.phase",
			"state.cohort",
			"state.parked",
			"board.client_id",
			"board.account_client_id",
		])
		.orderBy("state.deal_id");
	const rows = await (deal === undefined
		? portfolio
		: portfolio.where("state.deal_id", "=", deal)
	).execute();
	return Object.fromEntries(
		rows.map((row) => [
			uuid.parse(row.deal_id),
			{
				cohort: dealCohort.parse(row.cohort),
				parked: row.parked ?? false,
				phase: row.phase,
				client: row.client_id,
				account: row.account_client_id,
			},
		]),
	);
}

async function rulesDiffer(tx: Transaction<DB>, build: Build) {
	const { rows: workflows } = await sql<RulePins["workflows"][number]>`
		select w.id as workflow, r.version from workflow w
		cross join lateral current_knowledge_revision(w.id) r order by w.id
	`.execute(tx);
	return (
		pinDifferences({
			pinned: build.manifest.rules,
			current: { ...build.code, workflows },
		}).length > 0
	);
}

async function requirePinnedRules(tx: Transaction<DB>, build: Build) {
	if (await rulesDiffer(tx, build)) throw new Error("Pinned rules differ");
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
				group.find((item) => Object.hasOwn(scope, item.deal)) ?? group[0];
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
	for (const candidate of candidates) {
		if (!Object.hasOwn(scope, candidate.deal)) continue;
		const key = targetIdentity(candidate);
		if (
			(byTarget.get(key)?.length ?? 0) > 1 ||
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
			let decision = await compareCandidate(
				tx,
				candidate,
				Object.hasOwn(scope, candidate.deal),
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
					decision = {
						...decision,
						state: "unresolved",
						issue: "missing_prerequisite",
						reason: `missing prerequisite ${targetIdentity(parent)}`,
					};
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
					Object.hasOwn(scope, candidate.deal),
					true,
				);
				decisions.set(
					key,
					decision.state === "unresolved"
						? {
								...decision,
								issue: "missing_prerequisite",
								reason: "cyclic or blocked dependency",
							}
						: decision,
				);
			}
			break;
		}
	}
	const atomic = Map.groupBy(
		[...decisions].filter(([, row]) => row.atomic),
		([, row]) => `${row.deal}/${row.atomic}`,
	);
	let changed = true;
	while (changed) {
		changed = false;
		for (const [key, row] of decisions) {
			if (row.state !== "insert") continue;
			const blocked =
				atomic
					.get(`${row.deal}/${row.atomic}`)
					?.map(([sibling]) => decisions.get(sibling))
					.find(
						(sibling) =>
							sibling &&
							sibling.state !== "insert" &&
							sibling.state !== "already_present",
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
				decisions.set(key, {
					...row,
					state: "unresolved",
					issue: "missing_prerequisite",
					reason: `missing prerequisite ${targetIdentity(blocked)}`,
				});
				changed = true;
			}
		}
	}
	const results = [...decisions.values()];
	for (const [key, group] of byTarget) {
		for (const candidate of group) {
			if (candidate === picked.get(key)) continue;
			results.push(
				await compareCandidate(
					tx,
					candidate,
					Object.hasOwn(scope, candidate.deal),
					true,
				),
			);
		}
	}
	return results;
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
	await requirePinnedRules(tx, build);
	const scope = await scopeOf(tx, build.manifest.businessDate);
	const prepared = await build.prepare(tx, build.manifest.facts);
	const candidates = await compare(tx, prepared, scope);
	const { cutoff, rules, unavailable } = build.manifest;
	const portfolio = { scope, decisions: candidates, unavailable };
	return {
		sourceSnapshot: build.manifest.sourceSnapshot,
		sourceDigest: build.sourceDigest,
		revision: build.revision,
		destination: build.manifest.destination,
		businessDate: build.manifest.businessDate,
		cutoff,
		rules,
		scope,
		candidates,
		unavailable,
		exceptions: exceptionGroups(portfolio),
		summary: portfolioSummary(portfolio),
		rawFacts: build.manifest.facts.length,
		rawCandidates: prepared.reduce(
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

const MAX_REVIEWED_INSERTS = 100;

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
	const inserts = report.candidates.filter(
		(candidate) => candidate.state === "insert",
	);
	if (inserts.length > MAX_REVIEWED_INSERTS)
		throw new Error(
			`A reviewed batch may authorize at most ${MAX_REVIEWED_INSERTS} inserts`,
		);
	const deals = Map.groupBy(inserts, (row) => row.deal);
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
					await requirePinnedRules(tx, build);
				});
			const outcomes: ApplyResult[] = [];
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
							if (await rulesDiffer(tx, build)) throw new StaleDeal();
							const scope = await scopeOf(
								tx,
								build.manifest.businessDate,
								deal,
							);
							if (
								!scope[deal] ||
								!isDeepStrictEqual(report.scope[deal], scope[deal])
							)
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
							const currentDeal = current.filter((row) => row.deal === deal);
							const byDecision = new Map(
								currentDeal.map((row) => [targetIdentity(row), row]),
							);
							const committed: string[] = [];
							for (const review of planned) {
								const key = targetIdentity(review);
								const candidate = byTarget.get(key);
								if (
									candidate &&
									byDecision.get(key)?.state === "already_present" &&
									(await committedAfter(tx, candidate, review))
								)
									committed.push(key);
							}
							const bundle = bundleOutcome({
								planned,
								current: currentDeal,
								committed,
							});
							if (bundle.status === "stale") throw new StaleDeal();
							if (bundle.status === "already_committed")
								return { deal, ...bundle };
							await sql`select set_config('engine.user_id', '', true), set_config('engine.job', 'old_system', true)`.execute(
								tx,
							);
							for (const key of bundle.keys) {
								const candidate = byTarget.get(key);
								if (!candidate) throw new StaleDeal();
								await insertCandidate(tx, candidate);
							}
							const after = await scopeOf(
								tx,
								build.manifest.businessDate,
								deal,
							);
							if (!isDeepStrictEqual(scope[deal], after[deal]))
								throw new StaleDeal();
							return { deal, status: "committed", keys: bundle.keys };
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
		code: {
			link: digest(
				await readFile(
					new URL("../engine/activity/link-ladder.ts", import.meta.url),
				),
			),
			parse: digest(
				await readFile(
					new URL("../engine/deals/lease-candidate.ts", import.meta.url),
				),
			),
		},
		prepare: prepareHydration(objectReader()),
		preflight,
	};
	const db = new Kysely<DB>({
		dialect: new PostgresDialect({
			pool: new pg.Pool({
				connectionString: url,
				options: "-c search_path=next,pg_temp -c timezone=UTC",
				types: {
					getTypeParser: (oid, format) =>
						oid === pg.types.builtins.DATE && format !== "binary"
							? (value: string) => value
							: pg.types.getTypeParser(oid, format),
				},
			}),
		}),
	});
	try {
		if (mode === "preview") {
			const report = await dryRun(db, build);
			const text = JSON.stringify(report);
			await writeFile(reviewedPath, text, { mode: 0o600, flag: "wx" });
			process.stdout.write(
				`${JSON.stringify({ summary: report.summary, digest: digest(text) })}\n`,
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
			process.stdout.write(`${JSON.stringify({ outcomes: counts })}\n`);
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
