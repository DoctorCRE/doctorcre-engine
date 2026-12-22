import { Hono } from "hono";
import { z } from "zod";
import {
	browserErrorNames,
	browserFailureKinds,
} from "../shared/browser-failure-wire.ts";
import {
	isBrowserFailureArea,
	isBrowserFailureRoute,
} from "./browser-failure-allowlist.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";

type BrowserFailuresEnv = PartnerSessionEnv & {
	Bindings: PartnerSessionEnv["Bindings"] & {
		CF_VERSION_METADATA?: { id: string; tag?: string };
	};
};

const browserFailure = z.strictObject({
	kind: z.enum(browserFailureKinds),
	name: z.enum(browserErrorNames),
	area: z.string().refine(isBrowserFailureArea).optional(),
	route: z.string().refine(isBrowserFailureRoute),
	status: z.int().min(100).max(599).optional(),
});

export const browserFailures = new Hono<BrowserFailuresEnv>().post(
	"/browser-failures",
	async (c) => {
		const report = browserFailure.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!report.success) return c.json({ error: "invalid_report" }, 400);
		const release =
			c.env?.CF_VERSION_METADATA?.tag?.trim() ||
			c.env?.CF_VERSION_METADATA?.id?.trim();
		console.warn(
			JSON.stringify({
				event: "browser_failure",
				partner: c.get("partner").slug,
				...report.data,
				...(release ? { release } : {}),
			}),
		);
		return c.body(null, 204);
	},
);
