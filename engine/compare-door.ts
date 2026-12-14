import { createMiddleware } from "hono/factory";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { PARTNERS } from "./clients/read.ts";
import { failureKind } from "./failure.ts";
import { isOneOf } from "./request-shape.ts";
import type { SessionEnv } from "./session.ts";

export type AccessEnv = {
	// A service token's client ID, as Access signed it into the token.
	Variables: { accessPrincipal?: string };
	Bindings: {
		// The Access team's issuer, such as https://example.cloudflareaccess.com.
		ACCESS_TEAM_DOMAIN?: string;
		// Each door is its own Access application, with its own audience.
		ACCESS_AUD?: string;
		INTAKE_ACCESS_AUD?: string;
		JOBS_ACCESS_AUD?: string;
	};
};

export type CompareEnv = SessionEnv & AccessEnv;

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
function keysOf(team: string) {
	let keys = keySets.get(team);
	if (!keys) {
		keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", team));
		keySets.set(team, keys);
	}
	return keys;
}

// A request that skips Access, such as one to a workers.dev or preview URL,
// still reaches a door, so each door checks the token itself.
export const accessDoor = (
	door: "compare" | "intake" | "jobs",
	audienceOf: (env: AccessEnv["Bindings"]) => string | undefined,
) =>
	createMiddleware<AccessEnv>(async (c, next) => {
		c.header("Cache-Control", "no-store");
		const team = c.env.ACCESS_TEAM_DOMAIN;
		const audience = audienceOf(c.env);
		if (!team || URL.parse(team)?.protocol !== "https:" || !audience)
			return c.json({ error: `${door}_unconfigured` }, 503);
		let principal: unknown;
		try {
			const { payload } = await jwtVerify(
				c.req.header("Cf-Access-Jwt-Assertion") ?? "",
				keysOf(team),
				{
					issuer: team,
					audience,
					algorithms: ["RS256"],
					requiredClaims: ["exp"],
				},
			);
			principal = payload.common_name;
		} catch (error) {
			console.warn(`${door} door refused a token:`, failureKind(error));
			return c.json({ error: "unauthorized" }, 401);
		}
		if (typeof principal === "string" && principal)
			c.set("accessPrincipal", principal);
		await next();
		// The live channel already sets no-store on the WebSocket response.
		if (c.res.status !== 101) c.header("Cache-Control", "no-store");
	});

export const compareDoor = createMiddleware<CompareEnv>(async (c, next) => {
	if (c.req.method !== "GET")
		return c.json({ error: "method_not_allowed" }, 405);
	const slug = new URL(c.req.url).pathname.split("/")[2] ?? "";
	if (!isOneOf(PARTNERS, slug))
		return c.json({ error: "unknown_partner" }, 400);
	c.set("partner", { slug, display: slug });
	await next();
});
