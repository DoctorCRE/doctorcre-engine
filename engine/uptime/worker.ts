import { failureKind } from "../failure.ts";
import { runMinute, type StateStore, status } from "./monitor.ts";
import type { ProbeConfig } from "./probes.ts";

type Env = ProbeConfig & {
	UPTIME_LEDGER: {
		getByName(name: string): { fetch: (request: Request) => Promise<Response> };
	};
};

export class UptimeLedger {
	private tail = Promise.resolve();
	private readonly storage: StateStore;
	private readonly config: ProbeConfig;
	private readonly fetcher: typeof fetch;
	private readonly now: () => number;

	constructor(
		ctx: { storage: StateStore },
		config: ProbeConfig,
		{ fetcher = fetch, now = Date.now } = {},
	) {
		this.storage = ctx.storage;
		this.config = config;
		this.fetcher = fetcher;
		this.now = now;
	}

	fetch = async (request: Request): Promise<Response> => {
		if (
			request.method === "POST" &&
			new URL(request.url).pathname === "/tick"
		) {
			const time = Number(await request.text());
			if (!Number.isSafeInteger(time) || time <= 0)
				return new Response(null, { status: 400 });
			const task = this.tail.then(() =>
				runMinute(this.storage, this.config, this.fetcher, time, this.now),
			);
			this.tail = task.catch((error) => {
				console.error("Uptime ledger tick failed", {
					kind: failureKind(error),
				});
			});
			await task;
			return new Response(null, { status: 204 });
		}
		await this.tail;
		const body = status(
			await this.storage.get("uptime"),
			this.config,
			this.now(),
		);
		return Response.json(body, {
			status: body.ok ? 200 : 503,
			headers: { "Cache-Control": "no-store" },
		});
	};
}

export default {
	async scheduled(
		controller: Pick<ScheduledController, "scheduledTime">,
		env: Env,
	) {
		const reply = await env.UPTIME_LEDGER.getByName("production").fetch(
			new Request("https://ledger/tick", {
				method: "POST",
				body: String(controller.scheduledTime),
				signal: AbortSignal.timeout(30_000),
			}),
		);
		if (!reply.ok) throw new Error("Uptime ledger refused the scheduled tick");
	},
	fetch(request: Request, env: Env) {
		if (
			request.method !== "GET" ||
			new URL(request.url).pathname !== "/healthz"
		)
			return new Response(null, { status: 404 });
		return env.UPTIME_LEDGER.getByName("production").fetch(
			new Request("https://ledger/healthz", {
				signal: AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]),
			}),
		);
	},
} satisfies ExportedHandler<Env>;
