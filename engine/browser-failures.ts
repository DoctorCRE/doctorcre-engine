import { Hono } from "hono";
import { z } from "zod";
import {
	browserErrorNames,
	browserFailureKinds,
	isBrowserFailureArea,
	isBrowserFailureRelease,
	isBrowserFailureRoute,
} from "../shared/browser-failure-wire.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";

const browserFailure = z.strictObject({
	kind: z.enum(browserFailureKinds),
	name: z.enum(browserErrorNames),
	area: z.string().refine(isBrowserFailureArea).optional(),
	route: z.string().refine(isBrowserFailureRoute),
	status: z.int().min(100).max(599).optional(),
	release: z.string().refine(isBrowserFailureRelease).optional(),
});

export const browserFailures = new Hono<PartnerSessionEnv>().post(
	"/browser-failures",
	async (c) => {
		const report = browserFailure.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!report.success) return c.json({ error: "invalid_report" }, 400);
		console.warn(
			JSON.stringify({
				event: "browser_failure",
				partner: c.get("partner").slug,
				...report.data,
			}),
		);
		return c.body(null, 204);
	},
);
