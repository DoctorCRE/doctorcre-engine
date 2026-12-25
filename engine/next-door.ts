import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import { Refusal, refuse } from "./answer.ts";
import type { AccessEnv } from "./compare-door.ts";
import type { JsonObject } from "./database.d.ts";
import { failureKind, sqlState } from "./failure.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import {
	type NextSave,
	runNextSave,
	type Stamp,
	stampNextSave,
} from "./next-save.ts";
import { SaveRefusal, type WriterEnv } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { equalTokens, sessionRefusals } from "./session.ts";
import { UUID } from "./uuid.ts";

export type NextSaveEnv = WriterEnv & { Variables: { stamp: Stamp } };
export type JobAccessEnv = NextSaveEnv &
	AccessEnv & { Bindings: { JOBS_PRINCIPAL_ALLOWLIST?: string } };

const constraintRefusals = new Map([
	["deal_open_name_unique", new Refusal(409, "deal_name_exists")],
	[
		"email_lead_sender_known",
		new Refusal(409, "version_conflict", { rule: "email_lead_sender_known" }),
	],
	[
		"deal_origin_introduction_matches_referral",
		new Refusal(422, "invalid_introduction_citation"),
	],
	["name_permission_ends_for_good", new Refusal(409, "permission_ended")],
	[
		"knowledge_shared_evidence",
		new Refusal(422, "knowledge_source_unavailable"),
	],
]);

export const userStamp = createMiddleware<
	NextSaveEnv & { Variables: { partner: { slug: string } } }
>(async (c, next) => {
	c.set("stamp", { user: c.get("partner").slug });
	await next();
});

const jobPermission = z.strictObject({
	jobs: z.array(z.string().min(1)),
	for_users: z.array(z.string().min(1)).optional(),
});
const jobPermissions = z.map(z.string().min(1), jobPermission);

function parseJobPermissions(config: string) {
	let decoded: unknown;
	try {
		decoded = JSON.parse(config);
	} catch {
		return null;
	}
	if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded))
		return null;
	const parsed = jobPermissions.safeParse(new Map(Object.entries(decoded)));
	return parsed.success ? parsed.data : null;
}

export const jobStamp = createMiddleware<JobAccessEnv>(async (c, next) => {
	const config = c.env?.JOBS_PRINCIPAL_ALLOWLIST;
	const permissions = config ? parseJobPermissions(config) : undefined;
	if (permissions === null) return c.json({ error: "jobs_unconfigured" }, 503);
	const job = c.req.header("Engine-Job")?.trim();
	if (!job) return refuse(c, new Refusal(403, "unknown_job"));
	const for_user = c.req.header("Engine-For-User")?.trim();
	if (permissions) {
		const principal = c.get("accessPrincipal");
		if (!principal) return c.json(sessionRefusals[403](), 403);
		let access: z.infer<typeof jobPermission> | undefined;
		for (const [client, entry] of permissions) {
			if (await equalTokens(client, principal)) access = entry;
		}
		if (!access) return c.json(sessionRefusals[403](), 403);
		if (!access.jobs.includes(job))
			return refuse(c, new Refusal(403, "unknown_job"));
		if (access.for_users && (!for_user || !access.for_users.includes(for_user)))
			return c.json(sessionRefusals[403](), 403);
	}
	c.set("stamp", for_user ? { job, for_user } : { job });
	await next();
});

// A stamped read answers its own refusal; any other failure reads as a database outage.
export async function answerStampedRead(
	c: Context<NextSaveEnv>,
	read: (tx: Transaction<DB>) => Promise<unknown>,
	{
		mode = "job",
		headers,
	}: {
		mode?: "job" | "read";
		headers?: Record<string, string> | undefined;
	} = {},
) {
	const connection = (mode === "job" ? c.env.DATABASE_WRITER : c.env.DATABASE)
		?.connectionString;
	if (!connection) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const result = await nextTransaction(connection, mode, async (tx) => {
			await stampNextSave(tx, c.get("stamp"));
			return read(tx);
		});
		return c.json(result, 200, headers);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("Stamped read failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

// A save parses its request once and can leave credentials out of its receipt.
export async function answerNextSave<Request extends JsonObject>(
	c: Context<NextSaveEnv>,
	verb: string,
	parse: (body: JsonObject) => Refusal | Request,
	change: (tx: Transaction<DB>, request: Request) => Promise<JsonObject>,
	status:
		| 200
		| 201
		| 202
		| ((result: JsonObject) => 200 | 201 | 422 | Refusal) = 200,
	receiptArgs: (request: Request) => JsonObject = (request) => request,
	receiptScope?: Pick<NextSave, "knowledgeItemId" | "partnerReceipt">,
	project?: (
		tx: Transaction<DB>,
		request: Request,
		result: JsonObject,
	) => Promise<JsonObject>,
): Promise<Response> {
	const given = c.req.header("x-correlation-id");
	const correlation_id =
		given && UUID.test(given) ? given.toLowerCase() : crypto.randomUUID();
	c.header("x-correlation-id", correlation_id);
	const refused = (refusal: Refusal) => refuse(c, refusal, correlation_id);
	const failed = (kind = failureKind(undefined)) =>
		refuse(
			c,
			new Refusal(503, "database_unavailable", { verb }),
			correlation_id,
			{ kind },
		);
	const body: unknown = await c.req.json().catch(() => undefined);
	if (!isArguments(body)) return refused(new Refusal(400, "invalid_json"));
	const request = parse(body);
	if (request instanceof Refusal) return refused(request);
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return failed();
	try {
		const save = {
			stamp: c.get("stamp"),
			verb,
			args: receiptArgs(request),
			...receiptScope,
		};
		const run = () =>
			runNextSave(
				writer.connectionString,
				save,
				(tx) => change(tx, request),
				project && ((tx, result) => project(tx, request, result)),
			);
		const result = await run().catch(async (error: unknown) => {
			const state = sqlState(error);
			if (
				verb !== "doc-confirmation" ||
				(state !== "40P01" && state !== "40001")
			)
				throw error;
			const { user } = save.stamp;
			if (state === "40P01" && user !== undefined) {
				// Let a merge release the step owner's row before the retry locks the target again.
				await nextTransaction(writer.connectionString, "save", async (tx) => {
					await sql`select from party p join app_user u on u.id = p.id
						where u.slug = ${user} for key share of p`.execute(tx);
				});
			}
			return run();
		});
		const outcome = typeof status === "function" ? status(result) : status;
		if (outcome instanceof Refusal) return refused(outcome);
		return c.json(result, outcome);
	} catch (error) {
		if (error instanceof SaveRefusal) return refused(error.refusal);
		const named =
			error instanceof pg.DatabaseError &&
			error.constraint &&
			constraintRefusals.get(error.constraint);
		if (named) return refused(named);
		const kind = failureKind(error);
		if (
			error instanceof pg.DatabaseError &&
			sqlState(error)?.startsWith("23")
		) {
			console.warn("save failed:", correlation_id, kind);
			return refused(
				new Refusal(422, "database_refused_the_statement", {
					rule: error.constraint ?? null,
				}),
			);
		}
		return failed(kind);
	}
}
