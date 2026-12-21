import { createPrivateKey, createPublicKey, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { mock } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { copyTest } from "./test-copy.ts";
import { closeTestPools } from "./test-pool.ts";
import worker, { type TestExecutionContext } from "./test-worker.ts";

const AUDIENCE = "made-up-jobs-audience";
let sharedAccess: ReturnType<typeof loadAccessKeys> | undefined;
async function loadAccessKeys() {
	const keyFile = process.env.TEST_ACCESS_KEY_FILE;
	const { privateKey, publicKey } = keyFile
		? await readFile(keyFile).then((contents) => {
				const privateKey = createPrivateKey(contents);
				return { privateKey, publicKey: createPublicKey(privateKey) };
			})
		: await generateKeyPair("RS256", { extractable: true });
	return {
		privateKey,
		jwk: { ...(await exportJWK(publicKey)), kid: "made-up-kid" },
	};
}

export type Caller = { user: string } | { job: string; for_user?: string };
type Body = Record<string, unknown>;

// A copy of the new section behind both door entrances: a partner's session or a Studio job's token.
export function doorTest({
	created,
	template,
}: {
	created?: (resource: "database" | "writer" | "reader") => void;
	template?: string;
} = {}) {
	const copy = copyTest({
		databaseCreated: () => created?.("database"),
		...(template && { template }),
	});
	const writer = `door_${randomUUID().replaceAll("-", "")}`;
	const reader = `${writer}_reader`;
	const team = `https://${randomUUID()}.example.cloudflareaccess.com`;
	sharedAccess ??= loadAccessKeys();
	const access = sharedAccess;

	const setup = async () => {
		const { jwk } = await access;
		mock.method(globalThis, "fetch", async () =>
			Response.json({ keys: [jwk] }),
		);
		await copy.setup();
		await copy.db.query(`create role ${writer} login in role engine`);
		created?.("writer");
		await copy.db.query(`create role ${reader} login in role engine_reader`);
		created?.("reader");
	};
	const cleanup = async () => {
		mock.restoreAll();
		await closeTestPools(copy.database);
		await copy.db.query(
			`drop owned by ${writer}, ${reader}; drop role ${writer}, ${reader}`,
		);
		await copy.cleanup();
	};

	const login = (role = writer) => {
		const url = new URL(copy.connectionString);
		url.username = role;
		return url.href;
	};

	const headers = async (caller: Caller): Promise<Record<string, string>> => {
		if ("user" in caller)
			return {
				Cookie: "__Host-example_session=example",
				Origin: "https://engine.example.test",
				"Sec-Fetch-Site": "same-origin",
				"x-carr-csrf": "example",
			};
		const token = await new SignJWT({})
			.setProtectedHeader({ alg: "RS256", kid: "made-up-kid" })
			.setIssuer(team)
			.setAudience(AUDIENCE)
			.setExpirationTime("5 minutes")
			.sign((await access).privateKey);
		return {
			"Cf-Access-Jwt-Assertion": token,
			"Engine-Job": caller.job,
			...(caller.for_user && { "Engine-For-User": caller.for_user }),
		};
	};

	const request = async (
		caller: Caller,
		path: string,
		init: RequestInit,
		bindings: object = {},
		executionCtx?: TestExecutionContext,
	): Promise<Response> => {
		const user = "user" in caller ? caller.user : undefined;
		const response = await worker.request(
			new URL(
				path.startsWith("/")
					? path
					: `/${user ? "api/engine" : "jobs"}/${path}`,
				"https://engine.example.test",
			).href,
			{
				...init,
				headers: { ...(await headers(caller)), ...init.headers },
			},
			{
				...bindings,
				DATABASE_WRITER: { connectionString: login() },
				DATABASE: { connectionString: login(reader) },
				ACCESS_TEAM_DOMAIN: team,
				JOBS_ACCESS_AUD: AUDIENCE,
				TEST_SESSION: {
					fetch: async () =>
						Response.json({
							actor: { slug: user, display: user },
							csrf_token: "example",
						}),
				},
			},
			executionCtx,
		);
		return response;
	};

	const save = async (
		caller: Caller,
		path: string,
		args: object,
		method = "POST",
	): Promise<[number, Body]> => {
		const response = await request(caller, path, {
			method,
			...(method !== "GET" && { body: JSON.stringify(args) }),
		});
		return [response.status, await response.json()];
	};
	return {
		db: copy.db,
		connectionString: copy.connectionString,
		readerUrl: login(reader),
		writerUrl: login(),
		setup,
		cleanup,
		save,
		request,
	};
}
