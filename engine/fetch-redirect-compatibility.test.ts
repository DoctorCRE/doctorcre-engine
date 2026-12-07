import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { parseSync, Visitor } from "oxc-parser";
import { unstable_readConfig } from "wrangler";

test("Engine fetch options use a redirect mode supported by the Workers config", () => {
	const config = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url));
	const supportsRedirectError = ["", "staging"].every((env) => {
		const { compatibility_date, compatibility_flags } = unstable_readConfig(
			{ config, env },
			{ hideWarnings: true },
		);
		return (
			!compatibility_flags.includes("no_fetch_redirect_error") &&
			(compatibility_flags.includes("fetch_redirect_error") ||
				(compatibility_date ?? "") >= "2026-12-22")
		);
	});
	if (supportsRedirectError) return;

	const engine = new URL("./", import.meta.url);
	const files = globSync("**/*.ts", { cwd: engine, exclude: ["**/*.test.ts"] });
	const unsupported = files.filter((file) => {
		const source = readFileSync(new URL(file, engine), "utf8");
		const { program } = parseSync(file, source);
		let found = false;
		new Visitor({
			Property({ key, value, computed }) {
				const isRedirect =
					(key.type === "Identifier" && !computed && key.name === "redirect") ||
					(key.type === "Literal" && key.value === "redirect");
				if (isRedirect && value.type === "Literal" && value.value === "error")
					found = true;
			},
		}).visit(program);
		return found;
	});
	assert.deepEqual(
		unsupported.sort(),
		[],
		'Use redirect: "manual" in the Engine',
	);
});
