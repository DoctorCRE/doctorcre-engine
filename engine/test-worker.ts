import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { livePublishContext } from "./live/publish.ts";
import { hasWriteProof, type SessionEnv, sessionRefusals } from "./session.ts";
import worker, { partnerApi, type WorkerEnv } from "./worker.ts";

export type TestSessionEnv = SessionEnv & {
	Bindings: { TEST_SESSION?: { fetch(request: Request): Promise<Response> } };
};
const fixtureSession = z.object({
	actor: z.object({ slug: z.string().min(1), display: z.string().min(1) }),
	csrf_token: z.string().min(1),
});

export const requireTestPartner = createMiddleware<TestSessionEnv>(
	async (c, next) => {
		c.header("Cache-Control", "no-store");
		if (!c.req.header("Cookie")?.includes("__Host-example_session="))
			return c.json(sessionRefusals[401](), 401);
		const reply = await c.env.TEST_SESSION?.fetch(c.req.raw);
		if (!reply || reply.status === 401)
			return c.json(sessionRefusals[401](), 401);
		const session = fixtureSession.safeParse(
			await reply.json().catch(() => undefined),
		);
		if (!reply.ok || !session.success)
			return c.json(sessionRefusals[503](), 503);
		if (
			!(await hasWriteProof(
				c.req.raw,
				new URL(c.req.url).origin,
				session.data.csrf_token,
			))
		)
			return c.json(sessionRefusals[403](), 403);
		c.set("partner", session.data.actor);
		await next();
	},
);

const fixture = new Hono<WorkerEnv & TestSessionEnv>({
	getPath: (request) => new URL(request.url).pathname,
});
fixture.use(
	"/api/engine/*",
	(c, next) => livePublishContext.run(c.env, next),
	requireTestPartner,
);
fixture.route("/", partnerApi);
fixture.notFound((c) => c.json({ error: "not_found" }, 404));

export const exampleReplySender = {
	async profiles(mailbox_user_id: string) {
		return [
			{
				mailbox_user_id,
				sender: "reply@example.test",
				saved_item_verified: true,
				sent_copy_verified: true,
				checked_at: new Date().toISOString(),
				valid_until: new Date(Date.now() + 60_000).toISOString(),
			},
		];
	},
};

export type TestExecutionContext = Parameters<typeof fixture.request>[3];

export default {
	request(
		path: string,
		init?: RequestInit,
		env?: object,
		executionCtx?: TestExecutionContext,
	) {
		const pathname = new URL(path, "https://engine.example.test").pathname;
		return (pathname.startsWith("/api/engine/") ? fixture : worker).request(
			path,
			init,
			{ OUTLOOK_REPLY_SENDER: exampleReplySender, ...env },
			executionCtx,
		);
	},
};
