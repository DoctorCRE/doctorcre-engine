import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { copyTest } from "./test-copy.ts";
import worker from "./worker.ts";

const AUDIENCE = "made-up-jobs-audience";

export type Caller = { user: string } | { job: string; for_user?: string };
type Body = Record<string, unknown>;

// A copy of the new section behind both door entrances: a partner's session or a Studio job's token.
export function doorTest() {
	const copy = copyTest();
	const writer = `door_${randomUUID().replaceAll("-", "")}`;
	const reader = `${writer}_reader`;
	const team = `https://${randomUUID()}.example.cloudflareaccess.com`;
	const access = generateKeyPair("RS256", { extractable: true });

	const setup = async () => {
		const { publicKey } = await access;
		const key = { ...(await exportJWK(publicKey)), kid: "made-up-kid" };
		mock.method(globalThis, "fetch", async () =>
			Response.json({ keys: [key] }),
		);
		await copy.setup();
		await copy.db.query(
			`create role ${writer} login; grant engine to ${writer}`,
		);
		await copy.db.query(
			`create role ${reader} login; grant engine_reader to ${reader}`,
		);
	};
	const cleanup = async () => {
		mock.restoreAll();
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
				Cookie: "__Host-dealroom_session=example",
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
				CARR: {
					fetch: async () =>
						Response.json({
							actor: { slug: user, display: user },
							csrf_token: "example",
						}),
				},
			},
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
