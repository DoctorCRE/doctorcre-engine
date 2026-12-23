import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { docLinkPromptBoundary } from "../engine/doc-prompt.ts";
import {
	type AttributionCandidate,
	chunkTimedText,
	parseTextTranscript,
	type TimedParagraph,
	verifyAttributionSpans,
	weeklyAttributionInput,
	weeklyAttributionPrompt,
} from "../engine/weekly-call/attribution.ts";
import type { DocWorkClaimPayload } from "../shared/doc-work.ts";
import type { weeklyCallFinish } from "../shared/weekly-call.ts";
import {
	isMissingFile,
	type LinkOutcome,
	type ModelTask,
} from "./doc-link-backends.ts";
import {
	transcribeWeeklyMedia,
	type WeeklyTranscriptionFailure,
	type WeeklyTranscriptionOptions,
} from "./weekly-transcription.ts";

type LinkEndpoint = { engine: string; credential: string };
type WeeklyCallRuntime = {
	fetch: typeof globalThis.fetch;
	weeklyTranscription?: WeeklyTranscriptionOptions;
};
type WeeklyCallDriver = {
	verifyPlan: (kind: "background") => Promise<boolean>;
	canIsolate: () => Promise<boolean>;
	run: (timeout: number, task: ModelTask) => Promise<LinkOutcome>;
};
type Lease = { signal: AbortSignal; remainingTime: () => number };

const weeklyCandidatesResponse = z.object({
	call_id: z.uuid(),
	candidates: z.array(
		z.object({
			deal_id: z.uuid(),
			name: z.string(),
		}),
	),
});

async function streamClaimSourceToFile(
	response: Response,
	destination: string,
	expectedBytes: number,
	expectedSha256: string,
	signal: AbortSignal,
): Promise<boolean> {
	if (!response.body) return false;
	const hash = createHash("sha256");
	const out = createWriteStream(destination, { mode: 0o600 });
	const reader = response.body.getReader();
	let total = 0;
	try {
		for (;;) {
			if (signal.aborted) return false;
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > expectedBytes) return false;
			hash.update(value);
			if (!out.write(value)) {
				await new Promise<void>((resolve, reject) => {
					out.once("drain", resolve);
					out.once("error", reject);
				});
			}
		}
		await new Promise<void>((resolve, reject) => {
			out.end(() => resolve());
			out.once("error", reject);
		});
		return total === expectedBytes && hash.digest("hex") === expectedSha256;
	} catch {
		out.destroy();
		return false;
	} finally {
		reader.releaseLock();
	}
}

async function fetchWeeklyJson(
	fetchFn: typeof globalThis.fetch,
	url: URL,
	{ signal, ...init }: RequestInit & { signal: AbortSignal },
): Promise<Response | undefined> {
	try {
		return await fetchFn(url, { ...init, signal });
	} catch {
		console.warn("Weekly Doc link request failed", url.pathname);
		return undefined;
	}
}

async function fetchWeeklyCandidates(
	config: LinkEndpoint,
	runtime: WeeklyCallRuntime,
	claimId: string,
	authHeaders: Record<string, string>,
	signal: AbortSignal,
): Promise<AttributionCandidate[] | "lost" | "failed"> {
	const res = await fetchWeeklyJson(
		runtime.fetch,
		new URL(`/api/engine/doc/link/work/${claimId}/candidates`, config.engine),
		{
			method: "GET",
			headers: authHeaders,
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
		},
	);
	if (!res || res.status === 404 || res.status === 401) return "lost";
	if (!res.ok) return "failed";
	const parsed = weeklyCandidatesResponse.safeParse(
		await res.json().catch(() => null),
	);
	return parsed.success ? parsed.data.candidates : "failed";
}

async function loadWeeklyParagraphs(
	config: LinkEndpoint,
	runtime: WeeklyCallRuntime,
	claim: DocWorkClaimPayload,
	source: NonNullable<DocWorkClaimPayload["weekly_source"]>,
	authHeaders: Record<string, string>,
	lease: Lease,
): Promise<
	| { ok: true; paragraphs: TimedParagraph[] }
	| { ok: false; lost: true }
	| { ok: false; lost: false; failure: WeeklyTranscriptionFailure }
> {
	const sourceDir = await mkdtemp(
		join(
			runtime.weeklyTranscription?.scratchRoot ?? tmpdir(),
			"weekly-source-",
		),
	);
	await chmod(sourceDir, 0o700);
	const sourcePath = join(sourceDir, "input");
	try {
		const sourceRes = await fetchWeeklyJson(
			runtime.fetch,
			new URL(
				`/api/engine/doc/link/work/${claim.claim_id}/source`,
				config.engine,
			),
			{
				method: "GET",
				headers: authHeaders,
				redirect: "error",
				signal: lease.signal,
			},
		);
		if (!sourceRes || sourceRes.status === 404 || sourceRes.status === 401) {
			return { ok: false, lost: true };
		}
		if (!sourceRes.ok) {
			return { ok: false, lost: false, failure: "unsupported_codec" };
		}
		const streamed = await streamClaimSourceToFile(
			sourceRes,
			sourcePath,
			source.byte_count,
			source.sha256,
			lease.signal,
		);
		if (lease.signal.aborted) return { ok: false, lost: true };
		if (!streamed) {
			return { ok: false, lost: false, failure: "unsupported_codec" };
		}
		if (source.source_kind === "text") {
			let paragraphs: TimedParagraph[];
			try {
				paragraphs = parseTextTranscript(await readFile(sourcePath, "utf8"));
			} catch {
				return { ok: false, lost: false, failure: "unsupported_codec" };
			}
			return paragraphs.length > 0
				? { ok: true, paragraphs }
				: { ok: false, lost: false, failure: "no_speech" };
		}
		const transcribed = await transcribeWeeklyMedia(sourcePath, {
			...runtime.weeklyTranscription,
			signal: lease.signal,
			timeoutMs: lease.remainingTime(),
		});
		if (lease.signal.aborted) return { ok: false, lost: true };
		return transcribed.ok
			? { ok: true, paragraphs: transcribed.paragraphs }
			: { ok: false, lost: false, failure: transcribed.failure };
	} finally {
		try {
			await unlink(sourcePath);
		} catch (error) {
			if (!isMissingFile(error))
				console.warn("Weekly source cleanup failed", sourcePath);
		}
		try {
			await rmdir(sourceDir);
		} catch (error) {
			if (!isMissingFile(error))
				console.warn("Weekly source dir cleanup failed", sourceDir);
		}
	}
}

async function uploadWeeklySegments(
	config: LinkEndpoint,
	runtime: WeeklyCallRuntime,
	driver: WeeklyCallDriver,
	claimId: string,
	segments: ReturnType<typeof chunkTimedText>,
	candidates: readonly AttributionCandidate[],
	authHeaders: Record<string, string>,
	lease: Lease,
): Promise<"ok" | "lost" | WeeklyTranscriptionFailure> {
	for (const segment of segments) {
		if (lease.signal.aborted || lease.remainingTime() <= 0) return "lost";
		const answer = await driver.run(lease.remainingTime(), {
			allowTools: false,
			input: weeklyAttributionInput(segment, candidates),
			prompt: weeklyAttributionPrompt,
			signal: lease.signal,
			remainingTime: lease.remainingTime,
		});
		if (lease.signal.aborted) return "lost";
		if (answer.kind !== "answered") return "model_unavailable";
		const verified = verifyAttributionSpans(segment, answer.answer, candidates);
		if (!verified.ok) return "model_unavailable";
		const uploaded = await fetchWeeklyJson(
			runtime.fetch,
			new URL(
				`/api/engine/doc/link/work/${claimId}/segments/${segment.number}`,
				config.engine,
			),
			{
				method: "POST",
				headers: { ...authHeaders, "Content-Type": "application/json" },
				body: JSON.stringify({
					start_offset: segment.start_offset,
					text: segment.text,
					time: segment.time,
					spans: verified.spans,
				}),
				redirect: "error",
				signal: AbortSignal.any([lease.signal, AbortSignal.timeout(15_000)]),
			},
		);
		if (!uploaded || uploaded.status === 404 || uploaded.status === 401) {
			return "lost";
		}
		if (!uploaded.ok) return "unsupported_codec";
	}
	return "ok";
}

export async function weeklyCallResult(
	config: LinkEndpoint,
	runtime: WeeklyCallRuntime,
	driver: WeeklyCallDriver,
	claim: DocWorkClaimPayload,
	lease: Lease,
): Promise<z.infer<typeof weeklyCallFinish> | undefined> {
	const source = claim.weekly_source;
	if (!source) return undefined;
	const source_version = claim.event.source_version;
	const failed = (
		failure: WeeklyTranscriptionFailure,
	): z.infer<typeof weeklyCallFinish> => ({
		outcome: "failed",
		source_version,
		failure,
	});
	const authHeaders = {
		Authorization: `Bearer ${config.credential}`,
		"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
	};

	const candidates = await fetchWeeklyCandidates(
		config,
		runtime,
		claim.claim_id,
		authHeaders,
		lease.signal,
	);
	if (candidates === "lost") return undefined;
	if (candidates === "failed") return failed("model_unavailable");

	const loaded = await loadWeeklyParagraphs(
		config,
		runtime,
		claim,
		source,
		authHeaders,
		lease,
	);
	if (!loaded.ok) return loaded.lost ? undefined : failed(loaded.failure);

	const segments = chunkTimedText(loaded.paragraphs);
	if (segments.length === 0) return failed("no_speech");
	if (
		!(await driver.verifyPlan("background")) ||
		!(await driver.canIsolate())
	) {
		return failed("model_unavailable");
	}
	const uploaded = await uploadWeeklySegments(
		config,
		runtime,
		driver,
		claim.claim_id,
		segments,
		candidates,
		authHeaders,
		lease,
	);
	if (uploaded === "lost") return undefined;
	if (uploaded !== "ok") return failed(uploaded);
	return {
		outcome: "extracted",
		source_version,
		segment_count: segments.length,
	};
}
