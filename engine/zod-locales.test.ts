import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { JSONRPCRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { unstable_readConfig } from "wrangler";
import { z } from "zod";
import * as zodLocales from "./zod-locales.ts";

const EXPECTED_ALIAS_TARGET = "./engine/zod-locales.ts";
const REQUIRED_ALIAS_KEYS = [
	"../locales/index.js",
	"zod/v4/locales",
	"zod/locales",
] as const;

test("wrangler configures the English-only Zod locales alias for production and staging", () => {
	for (const env of [undefined, "staging"] as const) {
		const config = unstable_readConfig(
			env ? { config: "wrangler.jsonc", env } : { config: "wrangler.jsonc" },
		);
		for (const key of REQUIRED_ALIAS_KEYS) {
			assert.equal(
				config.alias?.[key],
				EXPECTED_ALIAS_TARGET,
				`Expected wrangler alias["${key}"] for ${env ?? "production"}`,
			);
		}
	}

	// Guard against Zod changing the relative barrel specifier intercepted by the alias.
	for (const barrel of [
		"node_modules/zod/v4/classic/external.js",
		"node_modules/zod/v4/core/index.js",
		"node_modules/zod/v4/mini/external.js",
	]) {
		const source = readFileSync(resolve(barrel), "utf8");
		assert.match(
			source,
			/from "\.\.\/locales\/index\.js"/,
			`Expected ${barrel} to import ../locales/index.js`,
		);
	}
});

test("alias target exports only English and preserves Zod v4 English error messages", () => {
	assert.deepEqual(Object.keys(zodLocales), ["en"]);
	assert.equal(typeof zodLocales.en, "function");

	const defaultResult = z.string().safeParse(123);
	assert.equal(defaultResult.success, false);
	const defaultMessage = defaultResult.error.issues[0]?.message;
	assert.equal(
		defaultMessage,
		"Invalid input: expected string, received number",
	);

	const englishLocale = zodLocales.en();
	const upstreamLocale = z.locales.en();
	const issue = {
		code: "invalid_type" as const,
		expected: "string" as const,
		input: 123,
		path: [],
	};
	assert.equal(
		englishLocale.localeError(issue),
		upstreamLocale.localeError(issue),
	);
	assert.equal(englishLocale.localeError(issue), defaultMessage);
});

test("@modelcontextprotocol/sdk imports and validates cleanly alongside Zod v4", () => {
	const server = new McpServer({ name: "zod-locales-check", version: "1.0.0" });
	assert.ok(server);

	const valid = JSONRPCRequestSchema.safeParse({
		jsonrpc: "2.0",
		id: 1,
		method: "ping",
	});
	assert.equal(valid.success, true);

	const invalid = JSONRPCRequestSchema.safeParse({
		jsonrpc: "1.0",
		id: 1,
		method: 42,
	});
	assert.equal(invalid.success, false);
	assert.match(
		invalid.error.issues.map((item) => item.message).join(" | "),
		/Invalid input/,
	);
});
