import { type Context, Hono } from "hono";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import {
	type PartnerSessionEnv,
	requirePartnerSession,
} from "../partner-session.ts";
import {
	PushDeviceConflict,
	pushDevices,
	registerInput,
	revokeInput,
	writePushDevice,
} from "./devices.ts";
import {
	isSubscriptionKey,
	type PushConfigBindings,
	phonePushConfig,
} from "./web-push.ts";

export type PhonePushBindings = PushConfigBindings & {
	DATABASE_WRITER?: { connectionString: string };
};
type PhonePushEnv = PartnerSessionEnv & { Bindings: PhonePushBindings };
const registry = { ok: true, schema_version: "web-push-registry.v1" } as const;

function principal(c: Context<PhonePushEnv>) {
	const { id, appUserId } = c.get("partnerSession");
	return { id, appUserId, origin: new URL(c.req.url).origin };
}

async function write(c: Context<PhonePushEnv>, kind: "register" | "revoke") {
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "push_unavailable" }, 503);
	const body: unknown = await c.req.json().catch(() => undefined);
	const session = principal(c);
	try {
		const request =
			kind === "register"
				? ({ kind, input: registerInput.safeParse(body) } as const)
				: ({ kind, input: revokeInput.safeParse(body) } as const);
		if (!request.input.success)
			return c.json({ error: "invalid_request" }, 400);
		const input =
			request.kind === "register"
				? { kind: request.kind, input: request.input.data }
				: { kind: request.kind, input: request.input.data };
		if (input.kind === "register") {
			const config = await phonePushConfig(c.env);
			if (!config) return c.json({ error: "push_not_configured" }, 503);
			if (
				input.input.vapid_key_version !== config.keyVersion ||
				!isSubscriptionKey(input.input.p256dh)
			)
				return c.json({ error: "invalid_subscription" }, 400);
		}
		const receipt = await nextTransaction(writer, "save", (tx) =>
			writePushDevice(tx, session, input, new Date()),
		);
		return c.json({ ...registry, ...receipt });
	} catch (error) {
		if (error instanceof PushDeviceConflict)
			return c.json({ error: error.message }, 409);
		console.warn("Phone push command failed:", failureKind(error));
		return c.json({ error: "push_unavailable" }, 503);
	}
}

export const phonePushRoutes = new Hono<PhonePushEnv>()
	.use("/phone-push/*", requirePartnerSession)
	.get("/phone-push/config", async (c) => {
		try {
			const config = await phonePushConfig(c.env);
			if (!config || !c.env.DATABASE_WRITER)
				return c.json({ error: "push_not_configured" }, 503);
			return c.json({
				ok: true,
				schema_version: "web-push-config.v1",
				public_key: config.publicKey,
				vapid_key_version: config.keyVersion,
			});
		} catch {
			return c.json({ error: "push_config_invalid" }, 503);
		}
	})
	.get("/phone-push/devices", async (c) => {
		const writer = c.env.DATABASE_WRITER?.connectionString;
		if (!writer) return c.json({ error: "push_unavailable" }, 503);
		try {
			const subscriptions = await nextTransaction(writer, "save", (tx) =>
				pushDevices(tx, principal(c), new Date()),
			);
			return c.json({ ...registry, subscriptions });
		} catch (error) {
			console.warn("Phone push list failed:", failureKind(error));
			return c.json({ error: "push_unavailable" }, 503);
		}
	})
	.post("/phone-push/register", (c) => write(c, "register"))
	.post("/phone-push/revoke", (c) => write(c, "revoke"));
