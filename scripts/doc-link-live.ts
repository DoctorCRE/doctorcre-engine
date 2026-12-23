import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { DocLinkReadiness } from "../engine/doc-link.ts";
import type { DocLiveReady } from "../engine/doc-models.ts";
import { MAX_REPLAY_NOTICES } from "../engine/live/core.ts";
import { readJson } from "./doc-link-backends.ts";

type LinkEndpoint = { engine: string; credential: string };

const pingEvery = 30_000;

type DocSocket = Pick<
	WebSocket,
	"addEventListener" | "close" | "readyState" | "send"
>;
type MacNotification = { title: string; subtitle: string; message: string };

export type LiveRuntime = {
	notify?: (notification: MacNotification) => Promise<void>;
	connect: (url: string, headers: Record<string, string>) => DocSocket;
	signal: AbortSignal;
};

// Node accepts handshake headers, which the Worker's global declaration omits.
declare const WebSocket: typeof globalThis.WebSocket & {
	new (url: string, options: { headers: Record<string, string> }): DocSocket;
};

export const connectDocSocket: LiveRuntime["connect"] = (url, headers) =>
	new WebSocket(url, { headers });

export type ClaimResult =
	| "more"
	| "empty"
	| "retry"
	| "unauthorized"
	| { retryAfter: number };
const docWorkNotice = z.object({ topic: z.literal("doc_work") });
const wakeFrame = z.union([
	z.object({ type: z.enum(["hello", "reset"]) }),
	docWorkNotice.extend({ type: z.literal("notice") }),
	z.object({ type: z.literal("batch"), notices: z.array(z.unknown()) }),
]);

const noticeSequence = z.object({
	type: z.literal("notice"),
	seq: z.int().nonnegative(),
});
const cursorFrame = noticeSequence.omit({ type: true }).extend({
	type: z.enum(["hello", "reset"]),
	epoch: z.string().min(1),
});
const partnerPingFrame = noticeSequence.extend({
	topic: z.literal("partner_ping"),
	id: z.uuid(),
});
const partnerPingDetails = z.object({
	kind: z.enum(["note", "assignment", "proposal"]),
	author: z.string(),
	message: z.string(),
	subtitle: z.string(),
});
const pingLabels = {
	note: "Note",
	assignment: "Next step",
	proposal: "Proposal",
};
const retryPing = Symbol("retry partner ping");

async function readPartnerPing(
	config: LinkEndpoint,
	id: string,
	fetch: typeof globalThis.fetch,
	signal: AbortSignal,
): Promise<MacNotification | "gone" | "retry" | "invalid"> {
	const response = await fetch(
		new URL(`/api/engine/doc/link/partner-pings/${id}`, config.engine),
		{
			headers: { Authorization: `Bearer ${config.credential}` },
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
		},
	).catch((): typeof retryPing => retryPing);
	if (
		response === retryPing ||
		response.status >= 500 ||
		response.status === 408 ||
		response.status === 429
	)
		return "retry";
	if (response.status === 404 || response.status === 401) return "gone";
	if (!response.ok) return "invalid";
	const body = await response.text().catch((): typeof retryPing => retryPing);
	if (body === retryPing) return "retry";
	const details = partnerPingDetails.safeParse(readJson(body)).data;
	if (!details) return "invalid";
	const { kind, author, message, subtitle } = details;
	const fyi = kind === "assignment" || /^fyi\b/i.test(message.trimStart());
	return {
		title: `${fyi ? "ℹ️" : "❓"} ${pingLabels[kind]} from ${author} — ${fyi ? "FYI" : "needs your answer"}`,
		message,
		subtitle,
	};
}

export async function displayMacNotification({
	message,
	title,
	subtitle,
}: MacNotification) {
	await promisify(execFile)(
		"/usr/bin/osascript",
		[
			"-e",
			"on run argv",
			"-e",
			"display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)",
			"-e",
			"end run",
			"--",
			...[message, title, subtitle].map((text) => text.slice(0, 220)),
		],
		{ timeout: 10_000 },
	);
}

export function liveDocLink(
	config: LinkEndpoint,
	{ connect, signal, notify }: LiveRuntime,
	work: {
		fetch: typeof globalThis.fetch;
		refresh: () => Promise<boolean>;
		claim: () => Promise<ClaimResult>;
		readiness: () => {
			readiness: DocLinkReadiness | null;
			ready: DocLiveReady;
		};
		wait: () => Promise<void>;
	},
) {
	const url = new URL("/api/engine/doc/link/live", config.engine);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	let socket: DocSocket | undefined;
	let ping: ReturnType<typeof setInterval> | undefined;
	let reconnect: ReturnType<typeof setTimeout> | undefined;
	let leaseWake: ReturnType<typeof setTimeout> | undefined;
	let backoff = 1_000;
	let sentReadiness: string | undefined;
	let pending: "refresh" | "drain" | undefined;
	let wake = Promise.withResolvers<void>();
	let cursor: { epoch: string; seq: number } | undefined;
	let handling = Promise.resolve();
	const pingHistory = new Map<string, "retry" | "handled">();

	function rememberPing(id: string, outcome: "retry" | "handled") {
		pingHistory.set(id, outcome);
		if (pingHistory.size > MAX_REPLAY_NOTICES) {
			const oldest = pingHistory.keys().next();
			if (!oldest.done) pingHistory.delete(oldest.value);
		}
	}

	function request(next: "refresh" | "drain") {
		if (pending !== "drain") pending = next;
		wake.resolve();
	}

	function publishReadiness() {
		if (socket?.readyState !== WebSocket.OPEN) return;
		const { readiness, ready } = work.readiness();
		if (sentReadiness === undefined && !readiness && !ready.length) return;
		const message = JSON.stringify({ type: "readiness", readiness, ready });
		if (message === sentReadiness) return;
		socket.send(message);
		sentReadiness = message;
	}

	function disconnect() {
		clearInterval(ping);
		clearTimeout(leaseWake);
		ping = undefined;
		sentReadiness = undefined;
		const previous = socket;
		socket = undefined;
		if (previous && previous.readyState < WebSocket.CLOSING) previous.close();
	}

	function retry() {
		reconnect = setTimeout(open, backoff);
		backoff = Math.min(backoff * 2, 60_000);
	}

	function open() {
		let current: DocSocket;
		try {
			if (cursor)
				url.searchParams.set("after", `${cursor.epoch}:${cursor.seq}`);
			current = connect(url.href, {
				Authorization: `Bearer ${config.credential}`,
			});
		} catch {
			retry();
			return;
		}
		socket = current;
		let awaitingPong = false;
		function opened() {
			if (socket !== current || ping !== undefined) return;
			publishReadiness();
			request("drain");
			ping = setInterval(() => {
				if (awaitingPong || current.readyState !== WebSocket.OPEN) {
					closed();
					return;
				}
				awaitingPong = true;
				current.send("ping");
				request("refresh");
			}, pingEvery);
		}
		function closed() {
			if (socket !== current) return;
			disconnect();
			retry();
		}
		current.addEventListener("open", opened);
		current.addEventListener("close", closed);
		current.addEventListener("error", closed);
		current.addEventListener("message", (event) => {
			if (
				socket !== current ||
				!("data" in event) ||
				typeof event.data !== "string"
			)
				return;
			if (event.data === "pong") {
				if (awaitingPong) {
					awaitingPong = false;
					backoff = 1_000;
				}
				return;
			}
			const message = readJson(event.data);
			const frame = wakeFrame.safeParse(message).data;
			if (frame?.type === "hello") opened();
			else if (
				frame &&
				(frame.type !== "batch" ||
					frame.notices.some(
						(notice) => docWorkNotice.safeParse(notice).success,
					))
			)
				request("drain");

			const checkpoint = cursorFrame.safeParse(message).data;
			const notice = noticeSequence.safeParse(message).data;
			if (!checkpoint && !notice) return;
			handling = handling.then(async () => {
				if (socket !== current) return;
				if (checkpoint) {
					cursor = checkpoint;
					return;
				}
				if (!notice || !cursor || notice.seq <= cursor.seq) return;
				const ping = partnerPingFrame.safeParse(message).data;
				if (ping && notify && pingHistory.get(ping.id) !== "handled") {
					const details = await readPartnerPing(
						config,
						ping.id,
						work.fetch,
						signal,
					);
					if (socket !== current) return;
					if (details === "retry" && !pingHistory.has(ping.id)) {
						rememberPing(ping.id, "retry");
						closed();
						return;
					}
					if (typeof details === "object") {
						try {
							await notify(details);
						} catch {
							console.warn("Partner ping display failed", ping.id);
						}
					} else if (details !== "gone") {
						console.warn("Partner ping details unavailable", ping.id);
					}
					rememberPing(ping.id, "handled");
				}
				cursor.seq = notice.seq;
			});
		});
	}

	function stop() {
		clearTimeout(reconnect);
		disconnect();
		wake.resolve();
	}

	function scheduleLeaseWake(retryAfter: number) {
		if (!signal.aborted && socket?.readyState === WebSocket.OPEN)
			leaseWake = setTimeout(() => request("drain"), retryAfter * 1_000);
	}

	async function run() {
		if (signal.aborted) return;
		signal.addEventListener("abort", stop, { once: true });
		try {
			open();
			while (!signal.aborted) {
				await wake.promise;
				wake = Promise.withResolvers();
				const next = pending;
				pending = undefined;
				if (signal.aborted || socket?.readyState !== WebSocket.OPEN) continue;
				const shouldDrain = await work.refresh();
				if (next !== "drain" && !shouldDrain) continue;
				clearTimeout(leaseWake);
				while (!signal.aborted && socket?.readyState === WebSocket.OPEN) {
					const result = await work.claim();
					switch (result) {
						case "more":
							continue;
						case "unauthorized":
							return;
						case "empty":
							break;
						case "retry":
							await work.wait();
							request("drain");
							break;
						default:
							scheduleLeaseWake(result.retryAfter);
					}
					break;
				}
			}
		} finally {
			stop();
			signal.removeEventListener("abort", stop);
		}
	}

	return { run, publishReadiness, requestDrain: () => request("drain") };
}
