import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { type Unstable_Config, unstable_readConfig } from "wrangler";
import { z } from "zod";
import { audience, type ClaudeBindings } from "./own-claude/oauth.ts";

const config = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url));
const claudeVarSchema = z.object({
	PARTNER_APP_ORIGIN: z.string().optional(),
	OWN_CLAUDE_RESOURCE: z.string().optional(),
});

function readRelease(env: "" | "staging"): Unstable_Config {
	return env
		? unstable_readConfig({ config, env }, { hideWarnings: true })
		: unstable_readConfig({ config, env });
}

function claudeBindings(vars: Unstable_Config["vars"]): ClaudeBindings {
	const parsed = claudeVarSchema.parse(vars);
	return {
		...(parsed.PARTNER_APP_ORIGIN !== undefined && {
			PARTNER_APP_ORIGIN: parsed.PARTNER_APP_ORIGIN,
		}),
		...(parsed.OWN_CLAUDE_RESOURCE !== undefined && {
			OWN_CLAUDE_RESOURCE: parsed.OWN_CLAUDE_RESOURCE,
		}),
	};
}

test("partner sign-in resolves a separate app origin and auth database per release", () => {
	const production = readRelease("");
	const staging = readRelease("staging");

	assert.equal(production.vars.PARTNER_APP_ORIGIN, "https://app.doctorcre.com");
	assert.equal(
		staging.vars.PARTNER_APP_ORIGIN,
		"https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev",
	);

	const databases = [...production.hyperdrive, ...staging.hyperdrive];
	for (const release of [production, staging]) {
		const auth = release.hyperdrive.find(
			({ binding }) => binding === "PARTNER_AUTH_DATABASE",
		);
		assert.ok(auth, `${release.name} needs a partner auth database`);
		assert.match(auth.id, /^[0-9a-f]{32}$/);
		assert.notEqual(
			auth.id,
			"0".repeat(32),
			`${release.name} needs a provisioned partner auth Hyperdrive ID`,
		);
		assert.equal(databases.filter(({ id }) => id === auth.id).length, 1);
	}
});

test("Own Claude resolves a distinct HTTPS /mcp audience per release", () => {
	const production = audience(claudeBindings(readRelease("").vars));
	const staging = audience(claudeBindings(readRelease("staging").vars));

	assert.ok(production, "production vars must resolve an Own Claude audience");
	assert.ok(staging, "staging vars must resolve an Own Claude audience");
	assert.deepEqual(production, {
		issuer: "https://app.doctorcre.com",
		resource: "https://doctorcre-engine.joe-bookout-carr-us.workers.dev/mcp",
	});
	assert.deepEqual(staging, {
		issuer: "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev",
		resource:
			"https://doctorcre-engine-staging.joe-bookout-carr-us.workers.dev/mcp",
	});
	assert.notEqual(staging.issuer, production.issuer);
	assert.notEqual(staging.resource, production.resource);
});
