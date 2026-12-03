import { Hono } from "hono";
import type { PartnerSessionEnv } from "../partner-session.ts";

export const dealWatch = new Hono<PartnerSessionEnv>()
	.get("/deals/:deal/watch", (c) => c.json({ error: "not_found" }, 404))
	.post("/deals/:deal/watch", (c) =>
		c.json({ ok: false, error: "deal_watch_settings_retired" }, 410),
	);
